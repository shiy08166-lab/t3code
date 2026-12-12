import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { ThreadId, TrimmedNonEmptyString, TrimmedString } from "./baseSchemas.ts";

/**
 * How HQ reaches one identity. A seat is a native thread today; the other transports are
 * declared now so one contact model covers any agent that can talk to HQ later.
 */
export const HqAgentTransport = Schema.Literals(["mcp-seat", "acp", "cli-bridge", "http"]);
export type HqAgentTransport = typeof HqAgentTransport.Type;

/**
 * Where a contact edits files on its own. Every current seat edits through the harness
 * that runs it, so HQ adds no file tool of its own: it only records the answer.
 */
export const HqAgentSelfEdit = Schema.Literals(["harness-native", "none"]);
export type HqAgentSelfEdit = typeof HqAgentSelfEdit.Type;

export const HqAgentCapabilities = Schema.Struct({
  nativeSession: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  resume: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  importSession: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  streaming: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  approvals: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  selfEdit: HqAgentSelfEdit.pipe(Schema.withDecodingDefault(Effect.succeed("harness-native"))),
});
export type HqAgentCapabilities = typeof HqAgentCapabilities.Type;

/** Only an admitted contact may post into a room; pending ones stay listed but silent. */
export const HqAgentAdmission = Schema.Literals(["admitted", "pending"]);
export type HqAgentAdmission = typeof HqAgentAdmission.Type;

/**
 * Decode default for a contact whose seat thread has not been provisioned yet. Provider-instance
 * members and the moderator may exist before a seat is created; old rows carrying a real
 * seatThreadId decode unchanged. Seat bootstrap (ensureModeratorSeat) treats this sentinel as
 * "no seat yet" and provisions a real thread, replacing it. It is never a live thread id.
 */
export const HQ_UNPROVISIONED_SEAT_THREAD_ID: ThreadId = ThreadId.make("hq:unprovisioned");

export const HqAgentSetting = Schema.Struct({
  key: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  shortName: TrimmedString,
  /**
   * The contact's seat thread. Optional on the wire so a contact can exist before its seat is
   * provisioned (moderator auto-bootstrap, bring-your-own without a pasted thread); a missing
   * value decodes to HQ_UNPROVISIONED_SEAT_THREAD_ID, and old rows carrying a real id are kept.
   */
  seatThreadId: ThreadId.pipe(
    Schema.withDecodingDefault(Effect.succeed(HQ_UNPROVISIONED_SEAT_THREAD_ID)),
  ),
  model: TrimmedString,
  color: TrimmedString,
  /** Omitted means the built-in default, which is a native T3 seat. */
  transport: Schema.optionalKey(HqAgentTransport),
  capabilities: Schema.optionalKey(HqAgentCapabilities),
  /**
   * Dispatch capability tags (e.g. "code", "review"). Omitted means the built-in per-provider
   * default, which resolveHqRegistry fills; users may edit them (A1). HQ never auto-probes them.
   */
  capabilityTags: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  admission: Schema.optionalKey(HqAgentAdmission),
  /**
   * The machine this contact's seat thread runs on (a linked or SSH environment). Omitted means the
   * primary environment, which is where every seat lived before seats could be bound to a machine.
   */
  environmentId: Schema.optionalKey(TrimmedNonEmptyString),
});
export type HqAgentSetting = typeof HqAgentSetting.Type;

/** The environment a contact's seat runs on; the registry only records the exceptions. */
export function hqAgentEnvironmentId(agent: HqAgentSetting, primaryEnvironmentId: string): string {
  return agent.environmentId || primaryEnvironmentId;
}

const HqRoomBase = {
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  threadId: ThreadId,
  /** Rooms form a tree; omitted means a top-level room. */
  parentRoomId: Schema.optionalKey(TrimmedNonEmptyString),
} as const;

export const HqRoomSetting = Schema.Union([
  Schema.Struct({
    ...HqRoomBase,
    kind: Schema.Literal("group"),
    memberKeys: Schema.Array(TrimmedNonEmptyString),
    /** The room's owner; omitted means user-owned. Decides invitations in a future step. */
    ownerKey: Schema.optionalKey(TrimmedNonEmptyString),
    /** Read-only members: they see the timeline but cannot dispatch. Omitted means none. */
    observerKeys: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  }),
  Schema.Struct({
    ...HqRoomBase,
    kind: Schema.Literal("direct"),
    agentKey: TrimmedNonEmptyString,
  }),
]);
export type HqRoomSetting = typeof HqRoomSetting.Type;

/**
 * An invitation into one group room waits for the user's approval: the request is
 * recorded, but the room's members only change once the user decides it.
 */
export const HqMembershipRequestState = Schema.Literals(["pending", "approved", "rejected"]);
export type HqMembershipRequestState = typeof HqMembershipRequestState.Type;

export const HqMembershipRequestSetting = Schema.Struct({
  id: TrimmedNonEmptyString,
  roomId: TrimmedNonEmptyString,
  /** Contact invited into the room; rooms own their members, requests never imply one. */
  agentKey: TrimmedNonEmptyString,
  /** Who asked for the invitation, e.g. an agent key or "user". */
  requestedBy: TrimmedNonEmptyString,
  state: HqMembershipRequestState,
  /** Requester-stamped epoch milliseconds. */
  ts: Schema.Number,
});
export type HqMembershipRequestSetting = typeof HqMembershipRequestSetting.Type;

/**
 * A task is a branch of work owned by one identity inside one room: the room stays the
 * place where it is discussed, the branch is where it is executed.
 */
export const HqTaskStatus = Schema.Literals([
  "proposed",
  "approved",
  "running",
  "waiting_approval",
  "blocked",
  "done",
  "failed",
  "cancelled",
]);
export type HqTaskStatus = typeof HqTaskStatus.Type;

/** Who originated a task's dispatch; omitted means no recorded origin (a plain user task). */
export const HqTaskDispatchOrigin = Schema.Literals(["moderator", "user", "system"]);
export type HqTaskDispatchOrigin = typeof HqTaskDispatchOrigin.Type;

export const HqTaskSetting = Schema.Struct({
  id: TrimmedNonEmptyString,
  title: TrimmedNonEmptyString,
  roomId: TrimmedNonEmptyString,
  /** Omitted means the room itself owns the task, e.g. a group task. */
  agentKey: Schema.optionalKey(TrimmedNonEmptyString),
  status: HqTaskStatus,
  /** Who created the task; omitted means the user. An agent key means a seat self-assigned it. */
  createdBy: Schema.optionalKey(TrimmedNonEmptyString),
  /** Instance this branch is executed by; omitted means not dispatched yet. */
  parentContextId: Schema.optionalKey(TrimmedNonEmptyString),
  /** Branch name; free-form so HQ never guesses git state. */
  branch: Schema.optionalKey(TrimmedString),
  /** Isolated worktree path; kept separate from the branch name on purpose. */
  worktreePath: Schema.optionalKey(TrimmedString),
  /** Dispatch record (native thread ref) that makes a `running` state real. */
  providerRef: Schema.optionalKey(TrimmedNonEmptyString),
  /** Terminal outcome reference, set together with `done` or `failed`. */
  resultRef: Schema.optionalKey(TrimmedString),
  /** Persisted retry count along the retryOf chain; omitted means the first attempt (1). */
  attempt: Schema.optional(Schema.Number),
  /** Task this one retries: a retry is a NEW task pointing back, never a reopened terminal task. */
  retryOf: Schema.optional(TrimmedNonEmptyString),
  /** Task ids that must reach `done` before this task may dispatch (the AC-04 dependency guard). */
  dependsOn: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  /** Who originated the dispatch: the moderator automation, the user, or the system. */
  dispatchOrigin: Schema.optional(HqTaskDispatchOrigin),
});
export type HqTaskSetting = typeof HqTaskSetting.Type;

/**
 * One execution instance of an identity: a native session, a worktree branch, or a
 * delegated worker. Instances of the same contact may talk to each other internally;
 * that traffic stays out of the room timeline unless an instance is promoted to a member.
 */
export const HqContextStatus = Schema.Literals(["idle", "running", "stopped"]);
export type HqContextStatus = typeof HqContextStatus.Type;

export const HqContextSetting = Schema.Struct({
  id: TrimmedNonEmptyString,
  agentKey: TrimmedNonEmptyString,
  /** Room where this instance is discussed; omitted means private to the contact. */
  roomId: Schema.optionalKey(TrimmedNonEmptyString),
  threadId: ThreadId,
  /** Working directory of the instance, free-form so HQ never probes the filesystem. */
  workdir: Schema.optionalKey(TrimmedString),
  /** Execution branch of the instance, free-form like a task branch. */
  branch: Schema.optionalKey(TrimmedString),
  status: HqContextStatus,
});
export type HqContextSetting = typeof HqContextSetting.Type;

/**
 * One entry of an identity's internal bus: instance-to-instance traffic that never
 * reaches a room timeline. Both endpoints are instances of the same identity; an
 * instance is only seen in a room after being promoted to a member there.
 */
export const HqInternalMessageKind = Schema.Literals(["message", "delegation", "result"]);
export type HqInternalMessageKind = typeof HqInternalMessageKind.Type;

export const HqInternalMessageSetting = Schema.Struct({
  id: TrimmedNonEmptyString,
  /** Owner identity; the internal bus never crosses identities. */
  agentKey: TrimmedNonEmptyString,
  fromContextId: TrimmedNonEmptyString,
  /** Omitted means a broadcast to every other instance of the identity. */
  toContextId: Schema.optionalKey(TrimmedNonEmptyString),
  kind: HqInternalMessageKind,
  body: TrimmedString,
  /** Sender-stamped epoch milliseconds. */
  ts: Schema.Number,
});
export type HqInternalMessageSetting = typeof HqInternalMessageSetting.Type;

/**
 * Registry-side event ledger for one room: dispatches, approvals, completions and
 * disconnects with a monotonic per-room sequence. Room chatter itself stays in the
 * native thread (it is the source of truth); an event only points at it via
 * `payloadRef` and never copies the payload.
 */
export const HqEventKind = Schema.Literals(["dispatch", "approval", "completion", "disconnect"]);
export type HqEventKind = typeof HqEventKind.Type;

export const HqEventSetting = Schema.Struct({
  id: TrimmedNonEmptyString,
  roomId: TrimmedNonEmptyString,
  /** Monotonic per-room sequence assigned by the append helper, starting at 1. */
  seq: Schema.Number,
  kind: HqEventKind,
  /** A contact key, or "user" for human actions. */
  actorId: TrimmedNonEmptyString,
  /** Reference into the native thread or task store; never an inlined payload. */
  payloadRef: Schema.optionalKey(TrimmedNonEmptyString),
  /** Server-stamped epoch milliseconds. */
  at: Schema.Number,
});
export type HqEventSetting = typeof HqEventSetting.Type;

/** One compressed observation of a native thread, written by a seat or the user. */
export const HqObservationSetting = Schema.Struct({
  id: TrimmedNonEmptyString,
  /** The observed T3 thread; existence is checked at read time, not on write. */
  threadId: TrimmedNonEmptyString,
  /** A contact key, or "user" for human actions. */
  authorKey: TrimmedNonEmptyString,
  summary: TrimmedString,
  /** Server-stamped epoch milliseconds. */
  ts: Schema.Number,
});
export type HqObservationSetting = typeof HqObservationSetting.Type;

export const HqMessageKind = Schema.Literals([
  "text",
  "system",
  "task",
  "mention",
  "activity",
  "result",
]);
export type HqMessageKind = typeof HqMessageKind.Type;

export const HqMessageDelivery = Schema.Literals(["pending", "sent", "failed"]);
export type HqMessageDelivery = typeof HqMessageDelivery.Type;

/** Moderator rules that leave a record; every one of them can be undone from the records tab. */
export const HqModeratorAction = Schema.Literals([
  "mute",
  "auto-approve",
  "assign",
  "retry",
  "escalate",
  "fallback",
]);
export type HqModeratorAction = typeof HqModeratorAction.Type;

/**
 * One row of a room's message log. The log is the source of truth for what was said
 * in a room: threads execute, the log remembers. `authorKey` is "user", a contact
 * key, "host" (Binturong's own seat) or "system" for records nobody typed.
 */
export const HqMessageSetting = Schema.Struct({
  id: TrimmedNonEmptyString,
  roomId: TrimmedNonEmptyString,
  authorKey: TrimmedNonEmptyString,
  /** Thread that produced the row, when a seat wrote it. */
  authorThreadId: Schema.optionalKey(TrimmedNonEmptyString),
  kind: HqMessageKind,
  body: TrimmedString,
  replyToId: Schema.optionalKey(TrimmedNonEmptyString),
  /** Contact keys and "user" named in the body. */
  mentions: Schema.Array(TrimmedNonEmptyString).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  /** Writer-stamped epoch milliseconds; rows sort by this, then by append order. */
  createdAt: Schema.Number,
  delivery: HqMessageDelivery.pipe(Schema.withDecodingDefault(Effect.succeed("sent"))),
  /** A moderator record that needs the user: rendered as a real message, not a thin row. */
  attention: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /** Set by the moderator automation; names the rule that produced the row. */
  action: Schema.optionalKey(HqModeratorAction),
  /** Contact a moderator action is about. */
  targetKey: Schema.optionalKey(TrimmedNonEmptyString),
  /** Record this row revokes: the undo of a mute or an auto-approval. */
  retractsId: Schema.optionalKey(TrimmedNonEmptyString),
});
export type HqMessageSetting = typeof HqMessageSetting.Type;

/**
 * Who may join a group without asking the user. "open" admits everyone, "whitelist"
 * admits listed contacts and asks about the rest, "invite" asks about everyone.
 */
export const HqJoinPolicy = Schema.Literals(["invite", "whitelist", "open"]);
export type HqJoinPolicy = typeof HqJoinPolicy.Type;

export const HqRegistry = Schema.Struct({
  agents: Schema.Array(HqAgentSetting),
  rooms: Schema.Array(HqRoomSetting),
  /**
   * Room message log (see HqMessageSetting). Optional so registries written before
   * the log existed still decode; every helper treats a missing log as empty.
   */
  messages: Schema.optionalKey(Schema.Array(HqMessageSetting)),
  /** Last read message id per room, for unread counts. */
  readMarks: Schema.optionalKey(Schema.Record(TrimmedNonEmptyString, TrimmedNonEmptyString)),
  /**
   * Timestamp of the last accepted read mark per room (Step 4 markRead latest-wins). Optional so
   * registries written before the intent path existed still decode; a missing stamp means "no mark
   * yet", so the first markRead always wins. Kept beside readMarks so unread counting is unchanged.
   */
  readMarkAt: Schema.optionalKey(Schema.Record(TrimmedNonEmptyString, Schema.Number)),
  /**
   * Monotonic write revision (Step 4 R11 version-skew guard). Optional so old rows decode as 0;
   * the single locked write path bumps it on every persist, and a stale whole-registry commit
   * carrying a lower revision is rejected once the intent path is live.
   */
  revision: Schema.optionalKey(Schema.Number),
  /** Who moderates rooms without their own owner; omitted means the host seat. */
  moderator: Schema.optionalKey(
    Schema.Struct({
      agentKey: TrimmedNonEmptyString,
      /** Moderator model override; omitted means the contact's own model (A5). */
      model: Schema.optional(TrimmedString),
      /** Moderator prompt profile; omitted means the built-in default profile (A5). */
      promptProfile: Schema.optional(TrimmedString),
    }),
  ),
  joinPolicy: Schema.optionalKey(HqJoinPolicy),
  /** Contacts a "whitelist" join policy admits without asking. */
  whitelist: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  membershipRequests: Schema.Array(HqMembershipRequestSetting).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  tasks: Schema.Array(HqTaskSetting).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  contexts: Schema.Array(HqContextSetting).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  internalMessages: Schema.Array(HqInternalMessageSetting).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  events: Schema.Array(HqEventSetting).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  observations: Schema.Array(HqObservationSetting).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
});

export type HqRegistry = typeof HqRegistry.Type;

export const EMPTY_HQ_REGISTRY: HqRegistry = {
  agents: [],
  rooms: [],
  membershipRequests: [],
  tasks: [],
  contexts: [],
  internalMessages: [],
  events: [],
  observations: [],
  messages: [],
  readMarks: {},
  joinPolicy: "invite",
  whitelist: [],
};

/**
 * Append one event to a room's ledger. The room must exist and the actor must be
 * "user" or a known contact; the incoming `seq` is ignored and reassigned as the
 * room's next monotonic value, so callers cannot create gaps or duplicates.
 */
export function hqRegistryAppendEvent(
  registry: HqRegistry,
  event: Omit<HqEventSetting, "seq"> & { seq?: number },
): HqRegistry {
  const room = registry.rooms.find((candidate) => candidate.id === event.roomId);
  if (!room) return registry;
  if (event.actorId !== "user" && !registry.agents.some((agent) => agent.key === event.actorId)) {
    return registry;
  }
  const nextSeq =
    registry.events.reduce((max, candidate) => {
      if (candidate.roomId !== event.roomId) return max;
      return Math.max(max, candidate.seq);
    }, 0) + 1;
  const { seq: _ignored, ...rest } = event;
  return { ...registry, events: [...registry.events, { ...rest, seq: nextSeq }] };
}

/** All events of one room in ascending sequence order. */
export function hqEventsForRoom(events: ReadonlyArray<HqEventSetting>, roomId: string) {
  return events
    .filter((event) => event.roomId === roomId)
    .sort((left, right) => left.seq - right.seq);
}

/** Highest sequence stamped inside one room, or 0 when the room has no events. */
export function hqRoomLatestSeq(events: ReadonlyArray<HqEventSetting>, roomId: string): number {
  return events.reduce(
    (max, event) => (event.roomId === roomId ? Math.max(max, event.seq) : max),
    0,
  );
}

/**
 * Append one compressed observation. The author must be "user" or a known
 * contact; the observed thread is NOT validated here (it may be created later),
 * so read-side joins decide whether an observation is visible.
 */
export function hqRegistryAppendObservation(
  registry: HqRegistry,
  observation: HqObservationSetting,
): HqRegistry {
  if (
    observation.authorKey !== "user" &&
    !registry.agents.some((agent) => agent.key === observation.authorKey)
  ) {
    return registry;
  }
  return { ...registry, observations: [...registry.observations, observation] };
}

/** All observations of one thread, newest first. */
export function hqObservationsForThread(
  observations: ReadonlyArray<HqObservationSetting>,
  threadId: string,
) {
  return observations
    .filter((observation) => observation.threadId === threadId)
    .sort((left, right) => right.ts - left.ts);
}

/** Drop one observation by id; unknown ids leave the registry unchanged. */
export function hqRegistryRemoveObservation(registry: HqRegistry, id: string): HqRegistry {
  const next = registry.observations.filter((observation) => observation.id !== id);
  if (next.length === registry.observations.length) return registry;
  return { ...registry, observations: next };
}
/**
 * Record a pending invitation into one group room; anything pointless is dropped:
 * non-groups, unknown invitees, existing members, duplicate pending requests.
 * Requester rules: "user" invites anyone; a contact invites others only as a
 * member, and may always ask to join itself (`agentKey === requestedBy`).
 */
export function hqRegistryRequestRoomMembership(
  registry: HqRegistry,
  request: HqMembershipRequestSetting,
): HqRegistry {
  const room = registry.rooms.find((candidate) => candidate.id === request.roomId);
  if (!room || room.kind !== "group") return registry;
  if (!registry.agents.some((agent) => agent.key === request.agentKey)) return registry;
  if (room.memberKeys.includes(request.agentKey)) return registry;
  if (request.requestedBy !== "user") {
    if (!registry.agents.some((agent) => agent.key === request.requestedBy)) return registry;
    const selfJoin = request.requestedBy === request.agentKey;
    if (!selfJoin && !room.memberKeys.includes(request.requestedBy)) return registry;
  }
  const waiting = registry.membershipRequests.some(
    (candidate) =>
      candidate.state === "pending" &&
      candidate.roomId === request.roomId &&
      candidate.agentKey === request.agentKey,
  );
  if (waiting) return registry;
  return { ...registry, membershipRequests: [...registry.membershipRequests, request] };
}

/**
 * Settle one pending invitation. Approving adds the contact to the room's members;
 * rejecting leaves the room untouched. A decided request can never be settled again.
 */
export function hqRegistryDecideRoomMembership(
  registry: HqRegistry,
  requestId: string,
  state: Exclude<HqMembershipRequestState, "pending">,
): HqRegistry {
  const request = registry.membershipRequests.find((candidate) => candidate.id === requestId);
  if (!request || request.state !== "pending") return registry;
  return {
    ...registry,
    membershipRequests: registry.membershipRequests.map((candidate) =>
      candidate.id === requestId ? { ...candidate, state } : candidate,
    ),
    rooms:
      state === "approved"
        ? registry.rooms.map((room) =>
            room.id === request.roomId &&
            room.kind === "group" &&
            !room.memberKeys.includes(request.agentKey)
              ? { ...room, memberKeys: [...room.memberKeys, request.agentKey] }
              : room,
          )
        : registry.rooms,
  };
}

/**
 * Settle one pending invitation and stamp the decision into the room's event
 * ledger (`approval`, pointing at `membership:<requestId>`). The timestamp comes
 * from the caller because contracts stay deterministic; a dangling room simply
 * records no event. Refused decisions return the registry untouched.
 */
export function hqRegistryDecideRoomMembershipWithEvent(
  registry: HqRegistry,
  requestId: string,
  state: Exclude<HqMembershipRequestState, "pending">,
  at: number,
): HqRegistry {
  const decided = hqRegistryDecideRoomMembership(registry, requestId, state);
  if (decided === registry) return registry;
  const request = registry.membershipRequests.find((candidate) => candidate.id === requestId);
  if (!request) return decided;
  return hqRegistryAppendEvent(decided, {
    id: `decision-${requestId}`,
    roomId: request.roomId,
    kind: "approval",
    actorId: "user",
    payloadRef: `membership:${requestId}`,
    at,
  });
}

/** One contact's standing in a group room; direct rooms have no role ladder. */
export type HqRoomRole = "owner" | "member" | "observer";

/**
 * The role of one contact in one room. Owner wins over member, member wins over
 * observer, and a contact listed nowhere is simply not part of the group.
 */
export function hqRoomRole(room: HqRoomSetting, agentKey: string): HqRoomRole | null {
  if (room.kind !== "group") return null;
  if (room.ownerKey === agentKey) return "owner";
  if (room.memberKeys.includes(agentKey)) return "member";
  if (room.observerKeys?.includes(agentKey)) return "observer";
  return null;
}

/**
 * Whether a contact may dispatch into the room. Observers see the conversation
 * but cannot speak; everyone else (owner, member, the user) can.
 */
export function hqRoomCanDispatch(room: HqRoomSetting, agentKey: string): boolean {
  return hqRoomRole(room, agentKey) !== "observer";
}

/**
 * Legal task status transitions. Terminal states (done/failed/cancelled) have no
 * outgoing edges: a cancelled branch cannot be quietly restarted, a new task is
 * created instead, and cancelling one branch never touches other branches.
 */
export const HQ_TASK_TRANSITIONS: Readonly<
  Record<HqTaskSetting["status"], readonly HqTaskSetting["status"][]>
> = {
  proposed: ["approved", "cancelled"],
  approved: ["running", "cancelled"],
  running: ["waiting_approval", "blocked", "done", "failed", "cancelled"],
  waiting_approval: ["running", "blocked", "cancelled"],
  blocked: ["running", "failed", "cancelled"],
  done: [],
  failed: [],
  cancelled: [],
};

/** Tasks discussed in one room, active work first so finished branches sink to the bottom. */
export function hqTasksForRoom(
  tasks: ReadonlyArray<HqTaskSetting>,
  roomId: string,
): ReadonlyArray<HqTaskSetting> {
  const rank: Readonly<Record<HqTaskSetting["status"], number>> = {
    running: 0,
    waiting_approval: 1,
    blocked: 2,
    approved: 3,
    proposed: 4,
    done: 5,
    failed: 6,
    cancelled: 7,
  };
  return tasks
    .filter((task) => task.roomId === roomId)
    .sort((left, right) => rank[left.status] - rank[right.status]);
}

/**
 * Move one task along the state machine; running needs a providerRef (existing or
 * passed), only done/failed take a resultRef. Entering running/done/failed stamps
 * a dispatch/completion event into the room ledger; the caller supplies the clock.
 */
export function hqRegistrySetTaskStatus(
  registry: HqRegistry,
  id: string,
  status: HqTaskSetting["status"],
  refs?: { providerRef?: string; resultRef?: string; at: number },
): HqRegistry {
  const task = registry.tasks.find((current) => current.id === id);
  if (!task) return registry;
  if (!HQ_TASK_TRANSITIONS[task.status].includes(status)) return registry;
  if (status === "running" && !refs?.providerRef && !task.providerRef) return registry;
  const providerRef =
    status === "running" && refs?.providerRef ? refs.providerRef : task.providerRef;
  const resultRef =
    (status === "done" || status === "failed") && refs?.resultRef ? refs.resultRef : task.resultRef;
  const moved = {
    ...registry,
    tasks: registry.tasks.map((current) =>
      current.id === id
        ? {
            ...current,
            status,
            ...(providerRef === undefined ? {} : { providerRef }),
            ...(resultRef === undefined ? {} : { resultRef }),
          }
        : current,
    ),
  };
  const eventKind =
    status === "running"
      ? "dispatch"
      : status === "done" || status === "failed"
        ? "completion"
        : null;
  if (eventKind === null || refs?.at === undefined) return moved;
  return hqRegistryAppendEvent(moved, {
    id: `task-${id}-${status}`,
    roomId: task.roomId,
    kind: eventKind,
    actorId: status === "running" ? "user" : (task.agentKey ?? "user"),
    payloadRef: `task:${id}`,
    at: refs.at,
  });
}

/**
 * Insert or replace one task by id. A pure registry edit: the state machine is enforced by
 * hqRegistrySetTaskStatus, so an upsert carries whatever status the caller already validated.
 * Dependency links (dependsOn) and retry lineage (retryOf/attempt) are preserved verbatim.
 */
export function hqRegistryUpsertTask(registry: HqRegistry, task: HqTaskSetting): HqRegistry {
  const exists = registry.tasks.some((current) => current.id === task.id);
  return {
    ...registry,
    tasks: exists
      ? registry.tasks.map((current) => (current.id === task.id ? task : current))
      : [...registry.tasks, task],
  };
}

/** Rows a room keeps in the registry before the oldest ones move to the archive. */
export const HQ_MESSAGE_CAP_PER_ROOM = 2000;

/** How long a moderator mute lasts; a later retract ends it sooner. */
export const HQ_MUTE_WINDOW_MS = 10 * 60 * 1000;

/** Every row of one room in order: by creation time, then by append order. */
export function hqMessagesForRoom(
  messages: ReadonlyArray<HqMessageSetting> | undefined,
  roomId: string,
): ReadonlyArray<HqMessageSetting> {
  return (messages ?? [])
    .map((row, index) => ({ row, index }))
    .filter((entry) => entry.row.roomId === roomId)
    .sort((left, right) => left.row.createdAt - right.row.createdAt || left.index - right.index)
    .map((entry) => entry.row);
}

/**
 * Append one row to the log. The room must exist; "user", "host" and "system" may
 * write anywhere, a contact only into rooms it belongs to. A repeated id is a
 * no-op, so a retried delivery never shows a row twice.
 */
export function hqRegistryAppendMessage(
  registry: HqRegistry,
  message: HqMessageSetting,
): HqRegistry {
  const room = registry.rooms.find((candidate) => candidate.id === message.roomId);
  if (!room) return registry;
  const builtIn =
    message.authorKey === "user" || message.authorKey === "host" || message.authorKey === "system";
  if (!builtIn) {
    if (!registry.agents.some((agent) => agent.key === message.authorKey)) return registry;
    if (room.kind === "direct" && room.agentKey !== message.authorKey) return registry;
    // A group takes rows from its owner and members only: observers never write.
    const role = hqRoomRole(room, message.authorKey);
    if (room.kind === "group" && role !== "owner" && role !== "member") return registry;
  }
  const messages = registry.messages ?? [];
  if (messages.some((row) => row.id === message.id)) return registry;
  return { ...registry, messages: [...messages, message] };
}

/**
 * Append one internal message; dropped (registry unchanged) unless the sender is an
 * instance of the owning identity and, for a directed message, the recipient is another
 * instance of the same identity. A repeated id is a no-op (same replay guard as appendMessage).
 */
export function hqRegistryAppendInternalMessage(
  registry: HqRegistry,
  message: HqInternalMessageSetting,
): HqRegistry {
  const from = registry.contexts.find((context) => context.id === message.fromContextId);
  if (!from || from.agentKey !== message.agentKey) return registry;
  if (message.toContextId !== undefined) {
    const to = registry.contexts.find((context) => context.id === message.toContextId);
    if (!to || to.agentKey !== message.agentKey) return registry;
  }
  const rows = registry.internalMessages ?? [];
  if (rows.some((row) => row.id === message.id)) return registry;
  return { ...registry, internalMessages: [...rows, message] };
}

/** The rows beyond the per-room cap, oldest first. The caller archives them first. */
export function hqMessagesBeyondCap(
  messages: ReadonlyArray<HqMessageSetting> | undefined,
  roomId: string,
  cap = HQ_MESSAGE_CAP_PER_ROOM,
): ReadonlyArray<HqMessageSetting> {
  const rows = hqMessagesForRoom(messages, roomId);
  return rows.length > cap ? rows.slice(0, rows.length - cap) : [];
}

/** Drop rows by id; unknown ids change nothing. */
export function hqRegistryDropMessages(
  registry: HqRegistry,
  ids: ReadonlyArray<string>,
): HqRegistry {
  if (ids.length === 0 || !registry.messages) return registry;
  const drop = new Set(ids);
  return { ...registry, messages: registry.messages.filter((row) => !drop.has(row.id)) };
}

/** Mark one row delivered or failed; unknown ids change nothing. */
export function hqRegistrySetMessageDelivery(
  registry: HqRegistry,
  id: string,
  delivery: HqMessageDelivery,
): HqRegistry {
  if (!registry.messages?.some((row) => row.id === id && row.delivery !== delivery))
    return registry;
  return {
    ...registry,
    messages: registry.messages.map((row) => (row.id === id ? { ...row, delivery } : row)),
  };
}

/** Move a room's read mark forward; a mark never goes back, so unread counts only fall. */
export function hqRegistryMarkRead(
  registry: HqRegistry,
  roomId: string,
  messageId: string,
): HqRegistry {
  const rows = hqMessagesForRoom(registry.messages, roomId);
  const index = rows.findIndex((row) => row.id === messageId);
  if (index < 0) return registry;
  const mark = registry.readMarks?.[roomId];
  if (mark !== undefined) {
    const currentIndex = rows.findIndex((row) => row.id === mark);
    if (currentIndex >= index) return registry;
  }
  return { ...registry, readMarks: { ...registry.readMarks, [roomId]: messageId } };
}

/** Rows the user has not read yet in one room, newest last. */
function hqUnreadMessages(
  messages: ReadonlyArray<HqMessageSetting> | undefined,
  readMarks: Readonly<Record<string, string>> | undefined,
  roomId: string,
): ReadonlyArray<HqMessageSetting> {
  const rows = hqMessagesForRoom(messages, roomId);
  const mark = readMarks?.[roomId];
  const index = mark === undefined ? -1 : rows.findIndex((row) => row.id === mark);
  return rows.slice(index + 1);
}

/**
 * Unread count of one room: what others said and what needs attention. Plain
 * system records do not count, a moderator record that needs the user does.
 */
export function hqUnreadCount(
  messages: ReadonlyArray<HqMessageSetting> | undefined,
  readMarks: Readonly<Record<string, string>> | undefined,
  roomId: string,
): number {
  return hqUnreadMessages(messages, readMarks, roomId).filter(
    (row) => (row.authorKey !== "user" && row.kind !== "system") || row.attention,
  ).length;
}

/** Unread rows that mention "user"; the room list shows them with an @. */
export function hqUnreadMentions(
  messages: ReadonlyArray<HqMessageSetting> | undefined,
  readMarks: Readonly<Record<string, string>> | undefined,
  roomId: string,
): ReadonlyArray<HqMessageSetting> {
  return hqUnreadMessages(messages, readMarks, roomId).filter((row) =>
    row.mentions.includes("user"),
  );
}

/** Who moderates one room: its own owner, else the registry moderator, else the host. */
export function hqRoomModeratorKey(
  registry: Pick<HqRegistry, "moderator">,
  room: { readonly kind: HqRoomSetting["kind"]; readonly ownerKey?: string },
): string {
  if (room.kind === "group" && room.ownerKey !== undefined) return room.ownerKey;
  return registry.moderator?.agentKey ?? "host";
}

/** Whether the join policy settles a request without the user: "approve" or null. */
export function hqMembershipAutoDecision(
  registry: Pick<HqRegistry, "joinPolicy" | "whitelist">,
  agentKey: string,
): "approve" | null {
  const policy = registry.joinPolicy ?? "invite";
  if (policy === "open") return "approve";
  if (policy === "whitelist" && (registry.whitelist ?? []).includes(agentKey)) return "approve";
  return null;
}

/** Moderator records of one room, newest first: the room's records tab. */
export function hqModeratorRecords(
  messages: ReadonlyArray<HqMessageSetting> | undefined,
  roomId: string,
): ReadonlyArray<HqMessageSetting> {
  return hqMessagesForRoom(messages, roomId)
    .filter((row) => row.action !== undefined)
    .reverse();
}

/**
 * Contacts a moderator mute currently silences in one room: a "mute" record inside
 * the window that no later row retracts.
 */
export function hqRoomMutedAgentKeys(
  messages: ReadonlyArray<HqMessageSetting> | undefined,
  roomId: string,
  now: number,
): ReadonlySet<string> {
  const muted = new Set<string>();
  const rows = hqMessagesForRoom(messages, roomId);
  for (const row of rows) {
    // Rows stamped after "now" have not happened yet for the caller.
    if (row.createdAt > now) continue;
    if (row.retractsId !== undefined) {
      const retracted = rows.find((candidate) => candidate.id === row.retractsId);
      if (retracted?.targetKey !== undefined) muted.delete(retracted.targetKey);
      continue;
    }
    if (row.action !== "mute" || row.targetKey === undefined) continue;
    if (now - row.createdAt > HQ_MUTE_WINDOW_MS) continue;
    muted.add(row.targetKey);
  }
  return muted;
}

/** Undo one moderator record by appending a row that retracts it. */
export function hqRegistryRetractAction(
  registry: HqRegistry,
  recordId: string,
  at: number,
  actorId = "user",
): HqRegistry {
  const record = registry.messages?.find((row) => row.id === recordId);
  if (!record || record.action === undefined || record.retractsId !== undefined) return registry;
  return hqRegistryAppendMessage(registry, {
    id: `undo-${recordId}`,
    roomId: record.roomId,
    authorKey: actorId,
    kind: "system",
    body: "",
    mentions: [],
    createdAt: at,
    delivery: "sent",
    attention: false,
    action: record.action,
    ...(record.targetKey === undefined ? {} : { targetKey: record.targetKey }),
    retractsId: recordId,
  });
}

/**
 * Who a message in one room should reach right now. Work never waits for every
 * contact: mentioned members come first, otherwise the online members that may
 * speak; a direct room reaches its contact only while it is online. Contacts that
 * are offline, pending or observers are left for the log, not for the dispatch.
 */
export function hqRoomDispatchTargets(
  room: HqRoomSetting,
  agents: ReadonlyArray<Pick<HqAgentSetting, "key" | "admission">>,
  onlineKeys: ReadonlySet<string>,
  mentioned: ReadonlyArray<string> = [],
): ReadonlyArray<string> {
  const maySpeak = (agentKey: string) =>
    onlineKeys.has(agentKey) &&
    agents.find((agent) => agent.key === agentKey)?.admission !== "pending";
  if (room.kind === "direct") return maySpeak(room.agentKey) ? [room.agentKey] : [];
  const speakers = room.memberKeys.filter(
    (agentKey) => hqRoomRole(room, agentKey) !== "observer" && maySpeak(agentKey),
  );
  const named = speakers.filter((agentKey) => mentioned.includes(agentKey));
  return named.length > 0 ? named : speakers;
}

/** Members of one room that are offline right now, for the "delivers when back" hint. */
export function hqRoomOfflineMemberKeys(
  room: HqRoomSetting,
  onlineKeys: ReadonlySet<string>,
): ReadonlyArray<string> {
  const members = room.kind === "group" ? room.memberKeys : [room.agentKey];
  return members.filter((agentKey) => !onlineKeys.has(agentKey));
}

/** Upsert one contact by key: replace the existing row or append a new one. */
export function hqRegistryUpsertAgent(registry: HqRegistry, agent: HqAgentSetting): HqRegistry {
  const exists = registry.agents.some((current) => current.key === agent.key);
  return {
    ...registry,
    agents: exists
      ? registry.agents.map((current) => (current.key === agent.key ? agent : current))
      : [...registry.agents, agent],
  };
}

/** Adding a contact also adds it to every group room and gives it a 1:1 room, so it is reachable at once. */
export function hqRegistryAddAgent(registry: HqRegistry, agent: HqAgentSetting): HqRegistry {
  if (registry.agents.some((current) => current.key === agent.key)) return registry;
  const groups = registry.rooms.map((room) =>
    room.kind === "group" && !room.memberKeys.includes(agent.key)
      ? { ...room, memberKeys: [...room.memberKeys, agent.key] }
      : room,
  );
  const hasDirect = registry.rooms.some(
    (room) => room.kind === "direct" && room.agentKey === agent.key,
  );
  const direct: HqRoomSetting = {
    id: agent.key,
    kind: "direct",
    name: agent.name,
    threadId: agent.seatThreadId,
    agentKey: agent.key,
  };
  return {
    ...registry,
    agents: [...registry.agents, agent],
    rooms: hasDirect ? groups : [...groups, direct],
  };
}

/** Removing a contact also drops its direct room, group memberships, instances and owned records. */
export function hqRegistryRemoveAgent(registry: HqRegistry, key: string): HqRegistry {
  return {
    ...registry,
    agents: registry.agents.filter((agent) => agent.key !== key),
    rooms: registry.rooms
      .filter((room) => room.kind !== "direct" || room.agentKey !== key)
      .map((room) => {
        if (room.kind !== "group") return room;
        const { ownerKey, observerKeys, ...rest } = room;
        const observers = (observerKeys ?? []).filter((observerKey) => observerKey !== key);
        const owner = ownerKey === key ? undefined : ownerKey;
        return {
          ...rest,
          memberKeys: rest.memberKeys.filter((memberKey) => memberKey !== key),
          ...(owner === undefined ? {} : { ownerKey: owner }),
          ...(observers.length === 0 ? {} : { observerKeys: observers }),
        };
      }),
    tasks: registry.tasks.map((task) => {
      if (task.agentKey !== key) return task;
      const { agentKey: _dropped, ...rest } = task;
      return rest;
    }),
    contexts: registry.contexts.filter((context) => context.agentKey !== key),
    internalMessages: registry.internalMessages.filter((message) => message.agentKey !== key),
    events: registry.events.filter((event) => event.actorId !== key),
    observations: registry.observations.filter((observation) => observation.authorKey !== key),
    membershipRequests: registry.membershipRequests.filter(
      (request) =>
        request.agentKey !== key && !(request.state === "pending" && request.requestedBy === key),
    ),
  };
}

/** Upsert one room by id: replace the existing row or append a new one. */
export function hqRegistryUpsertRoom(registry: HqRegistry, room: HqRoomSetting): HqRegistry {
  const exists = registry.rooms.some((current) => current.id === room.id);
  return {
    ...registry,
    rooms: exists
      ? registry.rooms.map((current) => (current.id === room.id ? room : current))
      : [...registry.rooms, room],
  };
}

/**
 * Latest-wins read mark for the markRead RPC: an out-of-order older `at` never overwrites a newer
 * mark. The position-based hqRegistryMarkRead stays for the UI; this stamp-based variant is what
 * the server intent merges so concurrent reads cannot regress the mark.
 */
export function hqRegistryMarkReadAt(
  registry: HqRegistry,
  roomId: string,
  messageId: string,
  at: number,
): HqRegistry {
  const previous = registry.readMarkAt?.[roomId];
  if (previous !== undefined && at < previous) return registry;
  return {
    ...registry,
    readMarks: { ...registry.readMarks, [roomId]: messageId },
    readMarkAt: { ...registry.readMarkAt, [roomId]: at },
  };
}

/** WS methods for the HQ registry write funnel (mirrors ORCHESTRATION_V2_WS_METHODS). */
export const HQ_REGISTRY_WS_METHODS = {
  submitIntent: "hq.submitIntent",
  markRead: "hq.markRead",
} as const;

/**
 * One HQ registry mutation. The union covers every web write point that commits the registry;
 * the server applies each variant inside persistRegistryChange under HQ_REGISTRY_LOCK. Ids and
 * timestamps are supplied by the caller so contracts stay deterministic (no clock/random here).
 */
export const HqRegistryIntent = Schema.Union([
  Schema.Struct({ type: Schema.Literal("postUserMessage"), message: HqMessageSetting }),
  Schema.Struct({ type: Schema.Literal("createRoom"), room: HqRoomSetting }),
  Schema.Struct({
    type: Schema.Literal("renameRoom"),
    roomId: TrimmedNonEmptyString,
    name: TrimmedString,
  }),
  Schema.Struct({ type: Schema.Literal("addAgent"), agent: HqAgentSetting }),
  Schema.Struct({ type: Schema.Literal("removeAgent"), agentKey: TrimmedNonEmptyString }),
  Schema.Struct({
    type: Schema.Literal("setRoomMembership"),
    roomId: TrimmedNonEmptyString,
    memberKeys: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
    observerKeys: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
    ownerKey: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  }),
  Schema.Struct({
    type: Schema.Literal("setModerator"),
    agentKey: Schema.NullOr(TrimmedNonEmptyString),
    model: Schema.optional(TrimmedString),
    promptProfile: Schema.optional(TrimmedString),
  }),
  Schema.Struct({
    type: Schema.Literal("setCapabilityTags"),
    agentKey: TrimmedNonEmptyString,
    capabilityTags: Schema.Array(TrimmedNonEmptyString),
  }),
  Schema.Struct({ type: Schema.Literal("upsertTask"), task: HqTaskSetting }),
  Schema.Struct({
    type: Schema.Literal("taskAction"),
    taskId: TrimmedNonEmptyString,
    status: HqTaskStatus,
    providerRef: Schema.optional(TrimmedString),
    resultRef: Schema.optional(TrimmedString),
    at: Schema.Number,
  }),
  Schema.Struct({
    type: Schema.Literal("retractAction"),
    recordId: TrimmedNonEmptyString,
    at: Schema.Number,
  }),
  Schema.Struct({
    type: Schema.Literal("setMessageDelivery"),
    messageId: TrimmedNonEmptyString,
    delivery: HqMessageDelivery,
  }),
  Schema.Struct({
    type: Schema.Literal("appendInternalMessage"),
    message: HqInternalMessageSetting,
  }),
  Schema.Struct({
    type: Schema.Literal("clearInternalMessages"),
    agentKey: TrimmedNonEmptyString,
  }),
  Schema.Struct({ type: Schema.Literal("upsertContext"), context: HqContextSetting }),
  Schema.Struct({
    type: Schema.Literal("setContextStatus"),
    contextId: TrimmedNonEmptyString,
    status: HqContextStatus,
  }),
  Schema.Struct({ type: Schema.Literal("removeContext"), contextId: TrimmedNonEmptyString }),
  Schema.Struct({ type: Schema.Literal("removeRoom"), roomId: TrimmedNonEmptyString }),
  Schema.Struct({
    type: Schema.Literal("setRoomParent"),
    roomId: TrimmedNonEmptyString,
    parentRoomId: Schema.NullOr(TrimmedNonEmptyString),
  }),
  Schema.Struct({ type: Schema.Literal("restartRoomSession"), roomId: TrimmedNonEmptyString }),
  Schema.Struct({ type: Schema.Literal("removeTask"), taskId: TrimmedNonEmptyString }),
  Schema.Struct({
    type: Schema.Literal("requestRoomMembership"),
    request: HqMembershipRequestSetting,
  }),
  Schema.Struct({
    type: Schema.Literal("decideRoomMembership"),
    requestId: TrimmedNonEmptyString,
    state: Schema.Literals(["approved", "rejected"]),
    at: Schema.Number,
  }),
  Schema.Struct({ type: Schema.Literal("setJoinPolicy"), policy: HqJoinPolicy }),
  Schema.Struct({
    type: Schema.Literal("setWhitelist"),
    keys: Schema.Array(TrimmedNonEmptyString),
  }),
  Schema.Struct({ type: Schema.Literal("resetRegistry") }),
]);
export type HqRegistryIntent = typeof HqRegistryIntent.Type;

/** Result of one submitted intent: accepted plus the new write revision for the caller. */
export const HqRegistryIntentResult = Schema.Struct({
  accepted: Schema.Boolean,
  revision: Schema.Number,
});
export type HqRegistryIntentResult = typeof HqRegistryIntentResult.Type;

/** Lightweight read-mark RPC payload; carries no whole-registry data. */
export const HqMarkReadInput = Schema.Struct({
  roomId: TrimmedNonEmptyString,
  messageId: TrimmedNonEmptyString,
  at: Schema.Number,
});
export type HqMarkReadInput = typeof HqMarkReadInput.Type;

/** Result of the markRead RPC: accepted plus the monotonic write revision it landed at.
 *  The revision is optional so responses from servers older than the intent path still
 *  decode; the client then treats the mark as delivered without a revision claim. */
export const HqMarkReadResult = Schema.Struct({
  accepted: Schema.Boolean,
  revision: Schema.optionalKey(Schema.Number),
});
export type HqMarkReadResult = typeof HqMarkReadResult.Type;
