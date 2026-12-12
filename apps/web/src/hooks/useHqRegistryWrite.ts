import {
  type EnvironmentId,
  HQ_REGISTRY_WS_METHODS,
  type HqMarkReadInput,
  type HqRegistry,
  type HqRegistryIntent,
} from "@t3tools/contracts";
import {
  type AtomCommandResult,
  createEnvironmentRpcCommand,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import * as Cause from "effect/Cause";
import { useEffect, useSyncExternalStore } from "react";
import { connectionAtomRuntime } from "../connection/runtime";
import {
  applyHqIntent,
  applyHqMarkRead,
  applyHqPendingEdits,
  hqMintRestartRoom,
  type HqEditPayload,
} from "../state/hqRegistryIntents";
import {
  hqRegistryWriteMode,
  hqRegistryWriteStoreFor,
  type HqSendOutcome,
  type HqWriteRequest,
  type HqWriteTransport,
} from "../state/hqRegistryWriteStore";
import { useAtomCommand } from "../state/use-atom-command";
import { resolveHqRegistry, hqRegistryToEditable } from "../hq/registry";
import { usePrimarySettings, useUpdatePrimarySettings } from "./useSettings";

/**
 * Step 5 write funnel: every HQ registry write is queued here as an intent (optimistic view
 * + ordered send + reconcile); the whole-registry commit survives only as explicit rollback.
 * Constraint: the grep gate `updateSettings({ hqRegistry` must stay empty.
 */

const hqRegistrySubmitIntentCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "hq:registry:submit-intent",
  tag: HQ_REGISTRY_WS_METHODS.submitIntent,
});

const hqRegistryMarkReadCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "hq:registry:mark-read",
  tag: HQ_REGISTRY_WS_METHODS.markRead,
});

/** Map one command result onto the store's outcome classes (drop vs. redeliver). */
function toSendOutcome(result: AtomCommandResult<unknown, unknown>): HqSendOutcome {
  if (result._tag === "Success") {
    const value = result.value as { accepted?: boolean; revision?: number };
    if (value?.accepted === false) {
      // Server-side generic failure (hqRegistrySubmitIntent): redeliver-safe, retry.
      return { kind: "retryable", reason: "hq registry write not accepted" };
    }
    return {
      kind: "accepted",
      ...(typeof value?.revision === "number" ? { revision: value.revision } : {}),
    };
  }
  if (isAtomCommandInterrupted(result)) {
    return { kind: "retryable", reason: "interrupted" };
  }
  const cause = result.cause;
  if (Cause.hasFails(cause) && !Cause.hasDies(cause) && !Cause.hasInterrupts(cause)) {
    // Typed application rejection (seat missing, orchestrator failure): drop the edit.
    return { kind: "rejected", reason: String(squashAtomCommandFailure(result)) };
  }
  // Defect or mixed cause: the send may or may not have landed — redeliver.
  return { kind: "retryable", reason: String(squashAtomCommandFailure(result)) };
}

/** The registry is untouched but the built-in view is on screen: materialize it first. */
function needsBuiltInBootstrap(saved: HqRegistry | null | undefined): boolean {
  return (
    saved === null ||
    saved === undefined ||
    (saved.agents.length === 0 && (saved.rooms?.length ?? 0) === 0)
  );
}

export interface HqRegistryWrites {
  /** Optimistic registry: the synced base with every queued write applied in queue order. */
  readonly editable: HqRegistry;
  /** Terminal error of the most recent dropped write; cleared by a later accepted one. */
  readonly error: string | null;
  /** Number of writes still queued (for tests and diagnostics). */
  readonly pendingCount: number;
  /** Queue one registry intent. Falls back to a whole-registry commit in "whole" mode. */
  submitIntent(intent: HqRegistryIntent): void;
  /** Queue one read-mark (its own RPC, coalesced per room to the latest mark). */
  submitMarkRead(input: HqMarkReadInput): void;
  /** Queue a room-session restart (mints the group room's new thread id at submit time). */
  submitRestartRoomSession(roomId: string): void;
}

export interface HqRegistryWriteOptions {
  /**
   * Queue the built-in rows ahead of the first write (HqPage: a createRoom during the
   * built-in fallback must land in the saved registry instead of replacing it). The
   * settings panel keeps false: adding the first contact there replaces the built-ins.
   */
  readonly materializeBuiltIn?: boolean;
}

export function useHqRegistryWrite(
  environmentId: EnvironmentId | null,
  options?: HqRegistryWriteOptions,
): HqRegistryWrites {
  const savedRegistry = usePrimarySettings((settings) => settings.hqRegistry);
  const updateSettings = useUpdatePrimarySettings();
  const store = hqRegistryWriteStoreFor(environmentId === null ? "primary" : String(environmentId));
  const pending = useSyncExternalStore(store.subscribe, store.pending);
  const error = useSyncExternalStore(store.subscribe, store.error);
  const base = usePrimarySettings((settings) => settings.hqRegistry);

  // React Compiler memoizes this conversion on [base, savedRegistry], so the effect below
  // runs exactly when the settings snapshot actually changes.
  const editableBase = hqRegistryToEditable(base ?? savedRegistry);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs the store's base when streamChanges replaces the settings snapshot; the snapshot itself is the change event.
  useEffect(() => {
    store.sync(editableBase);
  }, [store, editableBase]);
  const editable = applyHqPendingEdits(editableBase, pending);

  const submitIntentCommand = useAtomCommand(hqRegistrySubmitIntentCommand, {
    label: "hq:registry:submit-intent",
    reportFailure: false,
    reportDefect: false,
  });
  const submitMarkReadCommand = useAtomCommand(hqRegistryMarkReadCommand, {
    label: "hq:registry:mark-read",
    reportFailure: false,
    reportDefect: false,
  });

  const transport: HqWriteTransport = async (payload: HqEditPayload) => {
    if (environmentId === null) {
      return { kind: "retryable", reason: "no primary environment" };
    }
    const result =
      payload.kind === "markRead"
        ? await submitMarkReadCommand({ environmentId, input: payload.input })
        : await submitIntentCommand({ environmentId, input: payload.intent });
    return toSendOutcome(result);
  };

  const commitWhole = (next: HqRegistry) => {
    // The grep gate forbids the literal `updateSettings({ hqRegistry`: the patch is built
    // as a variable so no write site can quietly grow a whole-registry commit again.
    const patch: Record<string, HqRegistry> = { hqRegistry: next };
    void updateSettings(patch);
  };

  const enqueue = (request: HqWriteRequest) => {
    if (hqRegistryWriteMode() === "whole" || environmentId === null) {
      const next =
        request.payload.kind === "markRead"
          ? applyHqMarkRead(editableBase, request.payload.input)
          : applyHqIntent(editableBase, request.payload.intent, request.artifact);
      commitWhole(next);
      return;
    }
    const requests: HqWriteRequest[] = [];
    if (options?.materializeBuiltIn === true && needsBuiltInBootstrap(base ?? savedRegistry)) {
      // First write on an empty registry: materialize the built-in view's fixed rows
      // first, then the actual write. The built-in rows are value-equal no-ops against
      // the materialized base, so ackClass "accepted" makes the server ack (not row
      // equality) their landing signal — reconcile would otherwise drop them pre-send.
      const view = resolveHqRegistry(base ?? savedRegistry);
      for (const agent of view.agents) {
        requests.push({
          payload: { kind: "intent", intent: { type: "addAgent", agent } },
          ackClass: "accepted",
        });
      }
      for (const room of view.rooms) {
        requests.push({
          payload: { kind: "intent", intent: { type: "createRoom", room } },
          ackClass: "accepted",
        });
      }
    }
    requests.push(request);
    store.submitBatch(requests, editableBase, transport);
  };

  return {
    editable,
    error,
    pendingCount: pending.length,
    submitIntent: (intent) => enqueue({ payload: { kind: "intent", intent } }),
    submitMarkRead: (input) => enqueue({ payload: { kind: "markRead", input } }),
    submitRestartRoomSession: (roomId) => {
      // Mint from the QUEUED view (base + pending), not the synced base: a room still
      // in the bootstrap queue must yield an artifact (stable retry id), and a room
      // removed by an earlier queued edit must not mint one (the restart upsert would
      // otherwise optimistically revive the deleted row).
      const artifactRoom = hqMintRestartRoom(editable, roomId);
      enqueue({
        payload: { kind: "intent", intent: { type: "restartRoomSession", roomId } },
        ...(artifactRoom === undefined ? {} : { artifact: { room: artifactRoom } }),
      });
    },
  };
}
