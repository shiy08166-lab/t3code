import type {
  HqMarkReadInput,
  HqRegistry,
  HqRegistryIntent,
  HqRoomSetting,
} from "@t3tools/contracts";
import {
  EMPTY_HQ_REGISTRY,
  hqRegistryAddAgent,
  hqRegistryAppendInternalMessage,
  hqRegistryAppendMessage,
  hqRegistryDecideRoomMembershipWithEvent,
  hqRegistryMarkReadAt,
  hqRegistryRemoveAgent,
  hqRegistryRetractAction,
  hqRegistryRequestRoomMembership,
  hqRegistrySetMessageDelivery,
  hqRegistrySetTaskStatus,
  hqRegistryUpsertAgent,
  hqRegistryUpsertRoom,
  hqRegistryUpsertTask,
} from "@t3tools/contracts";
import {
  hqRegistryClearInternalMessages,
  hqRegistryRemoveContext,
  hqRegistryRemoveRoom,
  hqRegistryRemoveTask,
  hqRegistryRestartRoomSession,
  hqRegistrySetContextStatus,
  hqRegistrySetRoomParent,
  hqRegistryUpsertContext,
} from "../hq/registry";

/**
 * Client-side mirror of the HQ registry intent path (Step 5): each write is an HqRegistryIntent
 * (or an HqMarkReadInput), applied optimistically on the synced registry with the anchors the
 * write store reconciles against. Mirrors the server's applyIntent case for case (same contracts
 * helpers, including the appendInternalMessage id-dedupe replay guard).
 */

/** Artifact minted once at submit time for intents whose server effect is nondeterministic. */
export interface HqEditArtifact {
  /** Restart-room-session: the group room row with the submit-time-minted thread id. */
  readonly room?: HqRoomSetting;
}

/** One queued client write: either a registry intent or a read-mark RPC payload. */
export type HqEditPayload =
  | { readonly kind: "intent"; readonly intent: HqRegistryIntent }
  | { readonly kind: "markRead"; readonly input: HqMarkReadInput };

/** One queued write with its reconcile metadata. Stored in the shared write store. */
export interface HqPendingEdit {
  readonly editId: string;
  readonly payload: HqEditPayload;
  readonly artifact?: HqEditArtifact;
  /** Planned facts this edit plants (absent for markRead and ack-class intents). */
  readonly anchors?: readonly HqAnchor[];
  /**
   * Landing rule override: "accepted" = the server ack — not row equality — confirms
   * landing. Carried by bootstrap rows whose anchors are vacuous against an
   * already-materialized base (see hqBuildPendingEdit).
   */
  readonly ackClass?: "accepted";
  readonly submittedAt: number;
  /** Send attempts so far (transport retries). */
  attempts: number;
  /** Server revision from an accepted intent ack; drives the ack landing rule. */
  ackedRevision?: number;
  /** Terminal failure note (drop reasons), kept for the error surface. */
  error?: string;
}

/** One observable fact an edit plants in the registry, used to detect that it landed. */
export interface HqAnchor {
  /** Stable identity of the fact, e.g. "rooms:group-1:row"; later edits supersede by key. */
  readonly key: string;
  readonly matches: (registry: HqRegistry) => boolean;
}

/** Intents whose server effect cannot be matched by row equality; they land on ack only. */
const ACK_CLASS: ReadonlySet<string> = new Set([
  "restartRoomSession",
  "resetRegistry",
  "clearInternalMessages",
]);

/** Key-order-insensitive JSON compare, so server-built and client-built rows compare equal. */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
}

function rowEqual(a: unknown, b: unknown): boolean {
  return stableStringify(a) === stableStringify(b);
}

/**
 * Apply one registry intent on top of `registry`. Mirrors the server's applyIntent switch:
 * the same contracts helpers guard and shape every change, so the optimistic result equals
 * what the server persists (aside from the nondeterministic restartRoomSession thread id,
 * which arrives via `artifact` for replay stability and is corrected by streamChanges).
 */
export function applyHqIntent(
  registry: HqRegistry,
  intent: HqRegistryIntent,
  artifact?: HqEditArtifact,
): HqRegistry {
  switch (intent.type) {
    case "postUserMessage":
      return hqRegistryAppendMessage(registry, intent.message);
    case "createRoom":
      return hqRegistryUpsertRoom(registry, intent.room);
    case "renameRoom": {
      const room = registry.rooms.find((candidate) => candidate.id === intent.roomId);
      if (!room) return registry;
      return hqRegistryUpsertRoom(registry, { ...room, name: intent.name });
    }
    case "addAgent": {
      const exists = registry.agents.some((candidate) => candidate.key === intent.agent.key);
      return exists
        ? hqRegistryUpsertAgent(registry, intent.agent)
        : hqRegistryAddAgent(registry, intent.agent);
    }
    case "removeAgent":
      return hqRegistryRemoveAgent(registry, intent.agentKey);
    case "setRoomMembership": {
      const room = registry.rooms.find((candidate) => candidate.id === intent.roomId);
      if (!room) return registry;
      const next: Record<string, unknown> = { ...room };
      if (intent.memberKeys !== undefined) next.memberKeys = intent.memberKeys;
      if (intent.observerKeys !== undefined) next.observerKeys = intent.observerKeys;
      if (intent.ownerKey !== undefined) {
        if (intent.ownerKey === null) delete next.ownerKey;
        else next.ownerKey = intent.ownerKey;
      }
      return hqRegistryUpsertRoom(registry, next as typeof room);
    }
    case "setModerator": {
      if (intent.agentKey === null) {
        const { moderator: _dropped, ...rest } = registry;
        return rest;
      }
      return {
        ...registry,
        moderator: {
          agentKey: intent.agentKey,
          ...(intent.model !== undefined ? { model: intent.model } : {}),
          ...(intent.promptProfile !== undefined ? { promptProfile: intent.promptProfile } : {}),
        },
      };
    }
    case "setCapabilityTags": {
      const agent = registry.agents.find((candidate) => candidate.key === intent.agentKey);
      if (!agent) return registry;
      return hqRegistryUpsertAgent(registry, { ...agent, capabilityTags: intent.capabilityTags });
    }
    case "upsertTask":
      return hqRegistryUpsertTask(registry, intent.task);
    case "taskAction":
      return hqRegistrySetTaskStatus(registry, intent.taskId, intent.status, {
        ...(intent.providerRef !== undefined ? { providerRef: intent.providerRef } : {}),
        ...(intent.resultRef !== undefined ? { resultRef: intent.resultRef } : {}),
        at: intent.at,
      });
    case "retractAction":
      return hqRegistryRetractAction(registry, intent.recordId, intent.at);
    case "setMessageDelivery":
      return hqRegistrySetMessageDelivery(registry, intent.messageId, intent.delivery);
    case "appendInternalMessage":
      // Replay guard lives in the contracts helper (id dedupe, like hqRegistryAppendMessage):
      // a retry after an ambiguous transport result never duplicates the row here or on the
      // server — one guard, both sides of the mirror.
      return hqRegistryAppendInternalMessage(registry, intent.message);
    case "clearInternalMessages":
      return hqRegistryClearInternalMessages(registry, intent.agentKey);
    case "upsertContext":
      return hqRegistryUpsertContext(registry, intent.context);
    case "setContextStatus":
      return hqRegistrySetContextStatus(registry, intent.contextId, intent.status);
    case "removeContext":
      return hqRegistryRemoveContext(registry, intent.contextId);
    case "removeRoom":
      return hqRegistryRemoveRoom(registry, intent.roomId);
    case "setRoomParent":
      return hqRegistrySetRoomParent(registry, intent.roomId, intent.parentRoomId);
    case "restartRoomSession": {
      if (artifact?.room !== undefined) return hqRegistryUpsertRoom(registry, artifact.room);
      return hqRegistryRestartRoomSession(registry, intent.roomId);
    }
    case "removeTask":
      return hqRegistryRemoveTask(registry, intent.taskId);
    case "requestRoomMembership":
      return hqRegistryRequestRoomMembership(registry, intent.request);
    case "decideRoomMembership":
      return hqRegistryDecideRoomMembershipWithEvent(
        registry,
        intent.requestId,
        intent.state,
        intent.at,
      );
    case "setJoinPolicy":
      return { ...registry, joinPolicy: intent.policy };
    case "setWhitelist":
      return { ...registry, whitelist: intent.keys };
    case "resetRegistry":
      return {
        ...EMPTY_HQ_REGISTRY,
        ...(registry.revision === undefined ? {} : { revision: registry.revision }),
      };
    default: {
      const exhaustive: never = intent;
      return exhaustive;
    }
  }
}

/** Apply one read-mark RPC payload (server semantics: latest-wins on `at`). */
export function applyHqMarkRead(registry: HqRegistry, input: HqMarkReadInput): HqRegistry {
  return hqRegistryMarkReadAt(registry, input.roomId, input.messageId, input.at);
}

type Row = { readonly id?: string; readonly key?: string };

function rowIdentity(row: Row): string | undefined {
  return row.key ?? row.id;
}

function rowsById(rows: ReadonlyArray<Row>): Map<string, Row> {
  const map = new Map<string, Row>();
  for (const row of rows) {
    const id = rowIdentity(row);
    if (id !== undefined) map.set(id, row);
  }
  return map;
}

function pushRowAnchors(
  anchors: HqAnchor[],
  collection: string,
  before: ReadonlyArray<Row>,
  after: ReadonlyArray<Row>,
  select: (registry: HqRegistry) => ReadonlyArray<Row>,
): void {
  const beforeById = rowsById(before);
  const afterById = rowsById(after);
  const ids = new Set([...beforeById.keys(), ...afterById.keys()]);
  for (const id of ids) {
    const planned = afterById.get(id);
    if (rowEqual(beforeById.get(id), planned)) continue;
    anchors.push({
      key: `${collection}:${id}`,
      matches: (registry) => {
        const current = rowsById(select(registry)).get(id);
        return planned === undefined ? current === undefined : rowEqual(current, planned);
      },
    });
  }
}

/**
 * Anchors an edit plants: the observable row-level facts of its planned effect, derived
 * by diffing the registry before and after the apply. A later edit that plants the same
 * key supersedes this one, so a renamed-twice room lands as soon as the latest name is
 * mirrored back — matching the server's replace-by-id semantics.
 */
function hqEditAnchors(before: HqRegistry, after: HqRegistry): HqAnchor[] {
  const anchors: HqAnchor[] = [];
  pushRowAnchors(anchors, "agents", before.agents, after.agents, (r) => r.agents);
  pushRowAnchors(anchors, "rooms", before.rooms, after.rooms, (r) => r.rooms);
  pushRowAnchors(
    anchors,
    "membershipRequests",
    before.membershipRequests ?? [],
    after.membershipRequests ?? [],
    (r) => r.membershipRequests ?? [],
  );
  pushRowAnchors(anchors, "tasks", before.tasks ?? [], after.tasks ?? [], (r) => r.tasks ?? []);
  pushRowAnchors(
    anchors,
    "contexts",
    before.contexts ?? [],
    after.contexts ?? [],
    (r) => r.contexts ?? [],
  );
  pushRowAnchors(
    anchors,
    "internalMessages",
    before.internalMessages ?? [],
    after.internalMessages ?? [],
    (r) => r.internalMessages ?? [],
  );
  pushRowAnchors(anchors, "events", before.events ?? [], after.events ?? [], (r) => r.events ?? []);
  pushRowAnchors(
    anchors,
    "observations",
    before.observations ?? [],
    after.observations ?? [],
    (r) => r.observations ?? [],
  );
  pushRowAnchors(
    anchors,
    "messages",
    before.messages ?? [],
    after.messages ?? [],
    (r) => r.messages ?? [],
  );

  const markKeys = new Set([
    ...Object.keys(before.readMarks ?? {}),
    ...Object.keys(after.readMarks ?? {}),
  ]);
  for (const roomId of markKeys) {
    const planned = after.readMarks?.[roomId];
    if (before.readMarks?.[roomId] === planned) continue;
    anchors.push({
      key: `readMarks:${roomId}`,
      matches: (registry) => (registry.readMarks?.[roomId] ?? null) === (planned ?? null),
    });
  }

  const top: ReadonlyArray<{
    key: string;
    planned: unknown;
    select: (registry: HqRegistry) => unknown;
  }> = [
    { key: "moderator", planned: after.moderator, select: (registry) => registry.moderator },
    { key: "joinPolicy", planned: after.joinPolicy, select: (registry) => registry.joinPolicy },
    { key: "whitelist", planned: after.whitelist, select: (registry) => registry.whitelist },
  ];
  for (const field of top) {
    if (rowEqual(field.select(before), field.planned)) continue;
    anchors.push({
      key: field.key,
      matches: (registry) => rowEqual(field.select(registry), field.planned),
    });
  }
  return anchors;
}

/** Read-mark anchor: landed once the mark id is mirrored, or a mark at-or-after ours is. */
function hqMarkReadAnchor(input: HqMarkReadInput): HqAnchor {
  return {
    key: `readMarks:${input.roomId}`,
    matches: (registry) =>
      registry.readMarks?.[input.roomId] === input.messageId ||
      (registry.readMarkAt?.[input.roomId] ?? 0) >= input.at,
  };
}

/**
 * Build the pending-edit record for one client write, deriving its anchors from the
 * planned apply. Ack-class intents carry no anchors; a caller-declared `ackClass`
 * "accepted" extends that rule to rows whose anchors are vacuous against an
 * already-materialized base (built-in bootstrap): acceptance is their landing signal.
 */
export function hqBuildPendingEdit(
  editId: string,
  base: HqRegistry,
  payload: HqEditPayload,
  artifact?: HqEditArtifact,
  submittedAt: number = Date.now(),
  ackClass?: "accepted",
): HqPendingEdit {
  if (payload.kind === "markRead") {
    return {
      editId,
      payload,
      submittedAt,
      attempts: 0,
    };
  }
  const after = applyHqIntent(base, payload.intent, artifact);
  const anchors =
    ACK_CLASS.has(payload.intent.type) || ackClass === "accepted" ? [] : hqEditAnchors(base, after);
  return {
    editId,
    payload,
    ...(artifact !== undefined ? { artifact } : {}),
    ...(anchors.length > 0 ? { anchors } : {}),
    ...(ackClass === "accepted" ? { ackClass } : {}),
    submittedAt,
    attempts: 0,
  };
}

/** Anchors stored on a pending edit (absent for markRead and ack-class edits). */
function hqPendingEditAnchors(edit: HqPendingEdit): readonly HqAnchor[] {
  return edit.anchors ?? [];
}

/** Apply every pending edit in queue order on top of the synced registry (optimistic view). */
export function applyHqPendingEdits(
  base: HqRegistry,
  pending: readonly HqPendingEdit[],
): HqRegistry {
  let next = base;
  for (const edit of pending) {
    next =
      edit.payload.kind === "markRead"
        ? applyHqMarkRead(next, edit.payload.input)
        : applyHqIntent(next, edit.payload.intent, edit.artifact);
  }
  return next;
}

/**
 * Reconcile predicate: an edit has landed when its facts are already in `base` — its own
 * anchors, or a later queued edit planting the same fact (supersede: never re-sent), or an
 * accepted ack whose revision the base reached. Ack-class edits land on the ack rule only;
 * no-op edits (no anchors, no ack) land at once.
 */
export function hqPendingEditLanded(
  edit: HqPendingEdit,
  index: number,
  pending: readonly HqPendingEdit[],
  base: HqRegistry,
): boolean {
  if (edit.ackedRevision !== undefined && (base.revision ?? 0) >= edit.ackedRevision) return true;
  const anchors = hqPendingEditAnchors(edit);
  if (anchors.length === 0) {
    // markRead carries its anchor inline; intents with no anchors are ack-class or no-ops.
    if (edit.payload.kind === "markRead") return hqMarkReadAnchor(edit.payload.input).matches(base);
    // Caller-declared ack class ("accepted 即落地"): the server ack — not row equality —
    // is the landing signal, so a bootstrap row the materialized base already shows is
    // never dropped before its send (accepted-ack check mirrors the top of the function).
    if (edit.ackClass === "accepted") return edit.ackedRevision !== undefined;
    return !(
      edit.payload.intent.type === "restartRoomSession" ||
      edit.payload.intent.type === "resetRegistry" ||
      edit.payload.intent.type === "clearInternalMessages"
    );
  }
  const later = pending.slice(index + 1);
  return anchors.every(
    (anchor) =>
      anchor.matches(base) ||
      later.some((edit2) =>
        hqPendingEditAnchors(edit2).some(
          (anchor2) => anchor2.key === anchor.key && anchor2.matches(base),
        ),
      ),
  );
}

/** Mint the submit-time room row for restartRoomSession (group rooms only; direct rooms are no-ops). */
export function hqMintRestartRoom(registry: HqRegistry, roomId: string): HqRoomSetting | undefined {
  const restarted = hqRegistryRestartRoomSession(registry, roomId);
  if (restarted === registry) return undefined;
  return restarted.rooms.find((room) => room.id === roomId);
}
