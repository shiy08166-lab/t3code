import type { HqRegistry } from "@t3tools/contracts";
import {
  applyHqPendingEdits,
  hqBuildPendingEdit,
  hqPendingEditLanded,
  type HqEditArtifact,
  type HqEditPayload,
  type HqPendingEdit,
} from "./hqRegistryIntents";

/**
 * The shared pending-queue store behind every HQ registry write (Step 5): one FIFO queue per
 * environment (有序串行 — one in-flight send at a time), transport injected per submit so the
 * ordering / no-loss / failure rules stay pure TypeScript and unit-testable.
 */

/** Result of one send attempt, classified by the transport binding (see useHqRegistryWrite). */
export type HqSendOutcome =
  | { readonly kind: "accepted"; readonly revision?: number }
  /** Definite rejection (permission error, contract violation): drop the edit. */
  | { readonly kind: "rejected"; readonly reason: string }
  /** Unknown result (transport died, ambiguous ack): keep the edit and retry. */
  | { readonly kind: "retryable"; readonly reason: string };

export type HqWriteTransport = (payload: HqEditPayload) => Promise<HqSendOutcome>;

/** Attempts per edit before an eternally-retryable send gives up and surfaces the error. */
export const HQ_MAX_SEND_ATTEMPTS = 5;
/** Backoff before re-sending an edit whose outcome was unknown. */
export const HQ_RETRY_BACKOFF_MS = 2000;

/** One unit of queue work; the hook may batch several (built-in bootstrap + real write). */
export interface HqWriteRequest {
  readonly payload: HqEditPayload;
  readonly artifact?: HqEditArtifact;
  /**
   * Caller-declared ack class ("accepted"): rows whose anchors are vacuous against the
   * materialized base (built-in bootstrap) land on the server ack, never on row equality —
   * without it the reconcile would silently drop them as no-ops before their first send.
   */
  readonly ackClass?: "accepted";
}

export interface HqRegistryWriteStore {
  readonly environmentId: string;
  /** Current FIFO queue (oldest first), for snapshots and the optimistic view. */
  pending(): readonly HqPendingEdit[];
  /** Terminal error from the most recent dropped edit; cleared by a later accepted send. */
  error(): string | null;
  /** Optimistic registry view: synced base with every queued edit applied in order. */
  view(base: HqRegistry): HqRegistry;
  /** Enqueue one write and start pumping the queue. Returns the edit id. */
  submit(request: HqWriteRequest, base: HqRegistry, send: HqWriteTransport): string;
  /** Enqueue several writes in order (e.g. built-in bootstrap rows, then the real write). */
  submitBatch(
    requests: readonly HqWriteRequest[],
    base: HqRegistry,
    send: HqWriteTransport,
  ): string[];
  /** Reconcile against the latest synced registry: drop edits streamChanges already mirrored. */
  sync(base: HqRegistry): void;
  /** Re-run the pump (used by tests and by the retry timer). */
  pump(send?: HqWriteTransport): void;
  subscribe(listener: () => void): () => void;
  /** Test/reset helper: clear queue, error, timer and in-flight state. */
  reset(): void;
}

let editSeq = 0;
function mintEditId(): string {
  editSeq += 1;
  return `hq-edit-${Date.now().toString(36)}-${editSeq}`;
}

/**
 * Persisted form of one queued edit (重启前落盘: an unacked write survives a reload).
 * Row anchors are functions, so they are rebuilt from the fresh base after a restart.
 */
interface HqWriteRecord {
  editId: string;
  payload: HqEditPayload;
  artifact?: HqEditArtifact;
  ackClass?: "accepted";
  submittedAt: number;
  attempts: number;
  ackedRevision?: number;
}

function writeQueueStorageKey(environmentId: string): string {
  return `hq.registryWriteQueue:${environmentId}`;
}

export function createHqRegistryWriteStore(environmentId: string): HqRegistryWriteStore {
  let pending: HqPendingEdit[] = [];
  let error: string | null = null;
  let inFlightId: string | null = null;
  let transport: HqWriteTransport | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let base: HqRegistry | null = null;
  const listeners = new Set<() => void>();
  const persistKey = writeQueueStorageKey(environmentId);

  const persist = () => {
    try {
      const storage = globalThis.localStorage;
      if (storage === undefined) return;
      if (pending.length === 0) {
        storage.removeItem(persistKey);
        return;
      }
      const records: HqWriteRecord[] = pending.map((edit) => ({
        editId: edit.editId,
        payload: edit.payload,
        ...(edit.artifact === undefined ? {} : { artifact: edit.artifact }),
        ...(edit.ackClass === undefined ? {} : { ackClass: edit.ackClass }),
        submittedAt: edit.submittedAt,
        attempts: edit.attempts,
        ...(edit.ackedRevision === undefined ? {} : { ackedRevision: edit.ackedRevision }),
      }));
      storage.setItem(persistKey, JSON.stringify(records));
    } catch {
      // No storage (private mode, quota): the in-memory queue still applies.
    }
  };

  const restore = (): HqPendingEdit[] => {
    try {
      const raw = globalThis.localStorage?.getItem(persistKey);
      if (raw === null || raw === undefined) return [];
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.flatMap((item): HqPendingEdit[] => {
        const record = item as HqWriteRecord;
        if (
          typeof record?.editId !== "string" ||
          record.payload === undefined ||
          typeof record.submittedAt !== "number"
        ) {
          return [];
        }
        return [
          {
            editId: record.editId,
            payload: record.payload,
            ...(record.artifact === undefined ? {} : { artifact: record.artifact }),
            ...(record.ackClass === undefined ? {} : { ackClass: record.ackClass }),
            submittedAt: record.submittedAt,
            attempts: typeof record.attempts === "number" ? record.attempts : 0,
            ...(record.ackedRevision === undefined ? {} : { ackedRevision: record.ackedRevision }),
            // `anchors` stays absent: rebuilt from the fresh base on the first reconcile.
          },
        ];
      });
    } catch {
      return [];
    }
  };
  pending = restore();

  const emit = () => {
    for (const listener of listeners) listener();
  };

  const drop = (editId: string, reason: string) => {
    pending = pending.filter((edit) => edit.editId !== editId);
    error = reason;
    persist();
    emit();
  };

  /** Drop every edit the synced base already mirrors (supersede-safe). */
  const reconcile = () => {
    if (base === null) return;
    const registry = base;
    // Restored edits (anchors not serializable) re-derive their row anchors from the fresh
    // base; a restored edit whose rows already match is then dropped by the landed check.
    let restored = false;
    pending = pending.map((edit) => {
      if (edit.anchors !== undefined || edit.payload.kind === "markRead") return edit;
      restored = true;
      const rebuilt = hqBuildPendingEdit(
        edit.editId,
        registry,
        edit.payload,
        edit.artifact,
        edit.submittedAt,
        edit.ackClass,
      );
      rebuilt.attempts = edit.attempts;
      if (edit.ackedRevision !== undefined) rebuilt.ackedRevision = edit.ackedRevision;
      return rebuilt;
    });
    const current = pending;
    pending = current.filter((edit, index) => !hqPendingEditLanded(edit, index, current, registry));
    if (restored || pending.length !== current.length) {
      persist();
      emit();
    }
  };

  const pump = (send?: HqWriteTransport) => {
    if (send !== undefined) transport = send;
    if (inFlightId !== null) return;
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    reconcile();
    // The head is the first UNACKED edit: an accepted edit stays queued only as a view
    // overlay until the stream echoes it, and must never be redelivered or block FIFO.
    const head = pending.find((edit) => edit.ackedRevision === undefined);
    const active = transport;
    if (head === undefined || active === null || base === null) return;
    inFlightId = head.editId;
    head.attempts += 1;
    // Snapshot for the async send: the synced base can change while the call is in flight.
    const baseAtSend = base;
    void (async () => {
      let outcome: HqSendOutcome;
      try {
        outcome = await active(head.payload);
      } catch (cause) {
        outcome = {
          kind: "retryable",
          reason: cause instanceof Error ? cause.message : String(cause),
        };
      }
      inFlightId = null;
      // The edit may already be gone (a streamChanges sync mirrored it mid-flight).
      const stillQueued = pending.some((edit) => edit.editId === head.editId);
      if (!stillQueued) {
        void pump();
        return;
      }
      switch (outcome.kind) {
        case "accepted":
          // The ack IS delivery: with a revision the overlay lands when the synced base
          // reaches it; without one (older server) treat it as delivered at the base
          // revision now, so the row can never become a resend head (double insurance).
          head.ackedRevision = outcome.revision ?? baseAtSend.revision ?? 0;
          error = null;
          persist();
          emit();
          void pump();
          return;
        case "rejected":
          drop(head.editId, outcome.reason);
          void pump();
          return;
        case "retryable":
        default: {
          if (head.attempts >= HQ_MAX_SEND_ATTEMPTS) {
            drop(head.editId, outcome.reason);
            void pump();
            return;
          }
          // Unknown result: keep the edit (redeliver-safe) and retry after a backoff.
          error = outcome.reason;
          emit();
          retryTimer = setTimeout(() => {
            retryTimer = null;
            void pump();
          }, HQ_RETRY_BACKOFF_MS);
        }
      }
    })();
  };

  const enqueue = (request: HqWriteRequest, registry: HqRegistry): HqPendingEdit => {
    if (request.payload.kind === "markRead") {
      // Coalescing: only the latest read mark per room goes out — earlier unsent marks
      // for the same room are superseded (server is latest-wins on `at` anyway).
      const roomId = request.payload.input.roomId;
      pending = pending.filter(
        (edit) =>
          edit.editId === inFlightId ||
          edit.payload.kind !== "markRead" ||
          edit.payload.input.roomId !== roomId,
      );
    }
    const edit = hqBuildPendingEdit(
      mintEditId(),
      registry,
      request.payload,
      request.artifact,
      undefined,
      request.ackClass,
    );
    pending = [...pending, edit];
    persist();
    return edit;
  };

  return {
    environmentId,
    pending: () => pending,
    error: () => error,
    view: (registry: HqRegistry) => applyHqPendingEdits(registry, pending),
    submit: (request, registry, send) => {
      base = registry;
      transport = send;
      const edit = enqueue(request, registry);
      emit();
      pump();
      return edit.editId;
    },
    submitBatch: (requests, registry, send) => {
      base = registry;
      transport = send;
      const ids = requests.map((request) => enqueue(request, registry).editId);
      emit();
      pump();
      return ids;
    },
    sync: (registry) => {
      base = registry;
      reconcile();
    },
    pump,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    reset: () => {
      if (retryTimer !== null) clearTimeout(retryTimer);
      retryTimer = null;
      pending = [];
      error = null;
      inFlightId = null;
      base = null;
      try {
        globalThis.localStorage?.removeItem(persistKey);
      } catch {
        // No storage: the in-memory reset is enough.
      }
      emit();
    },
  };
}

const stores = new Map<string, HqRegistryWriteStore>();

/** The shared store for one environment: HqPage and settings writes land in one queue. */
export function hqRegistryWriteStoreFor(environmentId: string): HqRegistryWriteStore {
  let store = stores.get(environmentId);
  if (store === undefined) {
    store = createHqRegistryWriteStore(environmentId);
    stores.set(environmentId, store);
  }
  return store;
}

const HQ_WRITE_MODE_KEY = "hq.registryWriteMode";

export type HqRegistryWriteMode = "intent" | "whole";

/**
 * The write-mode switch. "intent" (default) queues per-edit intents; "whole" falls back to
 * the legacy whole-registry commit for one updateSettings round trip. A page reload reads
 * the flag again, so flipping it is the rollback path if the intent pipeline ever wedges.
 */
export function hqRegistryWriteMode(): HqRegistryWriteMode {
  try {
    return globalThis.localStorage?.getItem(HQ_WRITE_MODE_KEY) === "whole" ? "whole" : "intent";
  } catch {
    return "intent";
  }
}
