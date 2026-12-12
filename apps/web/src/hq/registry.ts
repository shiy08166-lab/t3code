import {
  ThreadId,
  type HqAgentAdmission,
  type HqAgentCapabilities,
  type HqAgentTransport,
  type HqContextStatus,
  type HqJoinPolicy,
  type HqMessageSetting,
  type HqRegistry,
  type HqRoomSetting,
  type HqTaskSetting,
} from "@t3tools/contracts";
import { randomUUID } from "../lib/utils";

export interface HqAgent {
  readonly key: string;
  readonly name: string;
  readonly shortName: string;
  readonly seatThreadId: ThreadId;
  readonly model: string;
  readonly color: string;
  readonly transport?: HqAgentTransport;
  readonly capabilities?: HqAgentCapabilities;
  /** Dispatch capability tags; resolveHqRegistry fills the built-in per-provider default when unset. */
  readonly capabilityTags?: readonly string[];
  readonly admission?: HqAgentAdmission;
  /** The machine this seat runs on when it is not the primary one. */
  readonly environmentId?: string;
}

export type HqRoom = HqRoomSetting;
export type HqTask = HqTaskSetting;
export type HqContext = HqRegistry["contexts"][number];
export type HqInternalMessage = HqRegistry["internalMessages"][number];
export type HqMembershipRequest = HqRegistry["membershipRequests"][number];
export type HqEvent = HqRegistry["events"][number];
export type HqObservation = HqRegistry["observations"][number];

export interface HqRegistryView {
  readonly agents: readonly HqAgent[];
  readonly rooms: readonly HqRoom[];
  readonly membershipRequests: readonly HqMembershipRequest[];
  readonly tasks: readonly HqTask[];
  readonly contexts: readonly HqContext[];
  readonly internalMessages: readonly HqInternalMessage[];
  readonly events: readonly HqEvent[];
  readonly observations: readonly HqObservation[];
  /** Room message log (see HqMessageSetting); rows of deleted rooms are not part of the view. */
  readonly messages: readonly HqMessageSetting[];
  /** Last read message id per room. */
  readonly readMarks: Readonly<Record<string, string>>;
  /** Who moderates rooms without their own owner; undefined means the host seat. */
  readonly moderator?: { readonly agentKey: string };
  readonly joinPolicy: HqJoinPolicy;
  /** Contacts a "whitelist" join policy admits without asking. */
  readonly whitelist: readonly string[];
}

/**
 * Built-in registry: today's four contacts and five rooms. A saved registry in host
 * settings wins; this stays as the fallback so a fresh install still opens HQ.
 */
export const HQ_AGENTS: readonly HqAgent[] = [
  {
    key: "dsh",
    name: "DSH",
    shortName: "D",
    seatThreadId: ThreadId.make("mcp:83a0aa90-2d32-47ad-a00d-4d8e5b4a20ef"),
    model: "qwen4-max-preview",
    color: "#2878d0",
  },
  {
    key: "claude",
    name: "Claude Code",
    shortName: "C",
    seatThreadId: ThreadId.make("mcp:0a797df1-03d5-4a1e-8195-3f4abbbcea4b"),
    model: "MiniMax-M3.1-Flash",
    color: "#c06c3e",
  },
  {
    key: "opencode",
    name: "OpenCode",
    shortName: "O",
    seatThreadId: ThreadId.make("mcp:6a67d3a6-2936-49a6-b6ba-eaaa60c58e9d"),
    model: "mimo-v2.6-flash",
    color: "#328264",
  },
  {
    key: "codex",
    name: "Codex",
    shortName: "X",
    seatThreadId: ThreadId.make("mcp:20b7b096-c155-41a0-b30a-39f5211bc7ac"),
    model: "gpt-6-astra",
    color: "#7963b6",
  },
];

/**
 * Built-in per-provider dispatch capability tags (A1). HQ never auto-probes capabilities:
 * these are the defaults a fresh contact starts with, and the user may edit them. Keyed by
 * the built-in contact key; any other (bring-your-own) contact falls back to the generic set.
 */
const HQ_BUILT_IN_CAPABILITY_TAGS: Readonly<Record<string, readonly string[]>> = {
  dsh: ["code", "review", "orchestration"],
  claude: ["code", "review", "reasoning"],
  opencode: ["code", "review"],
  codex: ["code", "review"],
};
const HQ_DEFAULT_CAPABILITY_TAGS: readonly string[] = ["code"];

/** A contact's effective dispatch tags: the user's edit, else the built-in per-provider default (A1). */
export function hqAgentCapabilityTags(agent: HqAgent): readonly string[] {
  return (
    agent.capabilityTags ?? HQ_BUILT_IN_CAPABILITY_TAGS[agent.key] ?? HQ_DEFAULT_CAPABILITY_TAGS
  );
}

/** Fill a contact's capability tags with the built-in per-provider default when the user set none. */
function withDefaultCapabilityTags(agent: HqAgent): HqAgent {
  if (agent.capabilityTags !== undefined) return agent;
  return { ...agent, capabilityTags: hqAgentCapabilityTags(agent) };
}

export const HQ_GROUP_ROOM: HqRoom = {
  id: "group",
  kind: "group",
  name: "HQ · 四家群聊",
  threadId: ThreadId.make("mcp:d8783261-4d49-461d-8002-88728239aeb8"),
  memberKeys: HQ_AGENTS.map((agent) => agent.key),
};

export const HQ_ROOMS: readonly HqRoom[] = [
  HQ_GROUP_ROOM,
  ...HQ_AGENTS.map((agent): HqRoom => ({
    id: agent.key,
    kind: "direct",
    name: agent.name,
    threadId: agent.seatThreadId,
    agentKey: agent.key,
  })),
];

const BUILT_IN: HqRegistryView = {
  agents: HQ_AGENTS,
  rooms: HQ_ROOMS,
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

/** The message-log part of the view: rows and read marks of rooms that still exist, a moderator that is still a contact, and the join policy with its whitelist. */
export interface HqLedgerView {
  readonly messages: readonly HqMessageSetting[];
  readonly readMarks: Readonly<Record<string, string>>;
  readonly moderator?: { readonly agentKey: string };
  readonly joinPolicy: HqJoinPolicy;
  readonly whitelist: readonly string[];
}

function hqLedgerView(
  saved: HqRegistry | null | undefined,
  roomIds: ReadonlySet<string>,
  agentKeys: ReadonlySet<string>,
): HqLedgerView {
  const messages = (saved?.messages ?? []).filter((row) => roomIds.has(row.roomId));
  const readMarks: Record<string, string> = {};
  for (const [roomId, messageId] of Object.entries(saved?.readMarks ?? {})) {
    if (roomIds.has(roomId)) readMarks[roomId] = messageId;
  }
  const moderatorKey = saved?.moderator?.agentKey;
  return {
    messages,
    readMarks,
    ...(moderatorKey !== undefined && agentKeys.has(moderatorKey)
      ? { moderator: { agentKey: moderatorKey } }
      : {}),
    joinPolicy: saved?.joinPolicy ?? "invite",
    whitelist: (saved?.whitelist ?? []).filter((key) => agentKeys.has(key)),
  };
}

/**
 * A saved registry may name a contact that no longer exists (or was never written),
 * so drop direct rooms without a member, group rooms whose members are all gone, and
 * rooms that duplicate an id. Anything that leaves no usable room falls back to the
 * built-in registry instead of an empty HQ.
 */
export function resolveHqRegistry(saved: HqRegistry | null | undefined): HqRegistryView {
  const agents = saved && saved.agents.length > 0 ? saved.agents : null;
  const rooms = saved && saved.rooms.length > 0 ? saved.rooms : null;
  const ledger = (roomIds: ReadonlySet<string>, agentKeys: ReadonlySet<string>) =>
    hqLedgerView(saved, roomIds, agentKeys);
  if (!agents && !rooms) {
    return {
      ...BUILT_IN,
      agents: BUILT_IN.agents.map(withDefaultCapabilityTags),
      ...ledger(
        new Set(BUILT_IN.rooms.map((room) => room.id)),
        new Set(BUILT_IN.agents.map((agent) => agent.key)),
      ),
    };
  }
  const resolvedAgents: readonly HqAgent[] = (agents ?? HQ_AGENTS).map(withDefaultCapabilityTags);
  const agentKeys = new Set(resolvedAgents.map((agent) => agent.key));
  const seenRoomIds = new Set<string>();
  const resolvedRooms = (rooms ?? HQ_ROOMS).filter((room) => {
    if (room.kind === "direct" && !agentKeys.has(room.agentKey)) return false;
    // A group whose members are all gone is a ghost of a deleted roster: nobody can ever
    // post in it again, so it leaves the view instead of haunting the sidebar.
    if (
      room.kind === "group" &&
      room.memberKeys.length > 0 &&
      room.memberKeys.every((key) => !agentKeys.has(key))
    ) {
      return false;
    }
    if (seenRoomIds.has(room.id)) return false;
    seenRoomIds.add(room.id);
    return true;
  });
  if (resolvedRooms.length === 0)
    return {
      ...BUILT_IN,
      agents: BUILT_IN.agents.map(withDefaultCapabilityTags),
      ...ledger(new Set(HQ_ROOMS.map((room) => room.id)), agentKeys),
    };
  const normalizedRooms = normalizeHqRoomParents(resolvedRooms).map((room) =>
    cleanGroupRoles(room, agentKeys),
  );
  const roomIds = new Set(normalizedRooms.map((room) => room.id));
  // A task whose room is gone has nowhere to be discussed, so it is not part of the view.
  const tasks = (saved?.tasks ?? []).filter((task) => roomIds.has(task.roomId));
  // An instance of a deleted contact (or room) has no owner to show it under.
  const contexts = (saved?.contexts ?? []).filter(
    (context) =>
      agentKeys.has(context.agentKey) &&
      (context.roomId === undefined || roomIds.has(context.roomId)),
  );
  // Internal traffic without both endpoints, or without its identity, is orphaned noise.
  const contextIds = new Set(contexts.map((context) => context.id));
  const internalMessages = (saved?.internalMessages ?? []).filter(
    (message) =>
      agentKeys.has(message.agentKey) &&
      contextIds.has(message.fromContextId) &&
      (message.toContextId === undefined || contextIds.has(message.toContextId)),
  );
  // An invitation naming a deleted room or contact has nobody left to decide it;
  // a request raised by a deleted seat (not the user) is orphaned the same way.
  const membershipRequests = (saved?.membershipRequests ?? []).filter(
    (request) =>
      roomIds.has(request.roomId) &&
      agentKeys.has(request.agentKey) &&
      (request.requestedBy === "user" || agentKeys.has(request.requestedBy)),
  );
  // Events pointing at a deleted room, or stamped by a deleted contact, are dropped.
  const events = (saved?.events ?? []).filter(
    (event) =>
      roomIds.has(event.roomId) && (event.actorId === "user" || agentKeys.has(event.actorId)),
  );
  // Observations by a deleted contact are dropped; the observed thread may still
  // exist (existence is checked at read time), so its id is not validated here.
  const observations = (saved?.observations ?? []).filter(
    (observation) => observation.authorKey === "user" || agentKeys.has(observation.authorKey),
  );
  return {
    agents: resolvedAgents,
    rooms: normalizedRooms,
    membershipRequests,
    tasks,
    contexts,
    internalMessages,
    events,
    observations,
    ...ledger(roomIds, agentKeys),
  };
}

export interface HqRoomNode {
  readonly room: HqRoom;
  readonly depth: number;
}

/** A room may point at a deleted room, at itself, or sit in a cycle. Show it at the top
 *  level instead of hiding it, so one bad edit never makes a room unreachable. */
export function normalizeHqRoomParents(rooms: readonly HqRoom[]): readonly HqRoom[] {
  const byId = new Map(rooms.map((room) => [room.id, room]));
  return rooms.map((room) => {
    const parentId = room.parentRoomId;
    if (!parentId || parentId === room.id || !byId.has(parentId)) return withoutParent(room);
    const seen = new Set<string>([room.id]);
    let cursor = byId.get(parentId);
    while (cursor) {
      if (seen.has(cursor.id)) return withoutParent(room);
      seen.add(cursor.id);
      cursor = cursor.parentRoomId ? byId.get(cursor.parentRoomId) : undefined;
    }
    return room;
  });
}

function withoutParent(room: HqRoom): HqRoom {
  if (room.parentRoomId === undefined) return room;
  const { parentRoomId: _dropped, ...rest } = room;
  return rest as HqRoom;
}

/**
 * Drop role references that no longer resolve: observers naming deleted
 * contacts or full members, and an owner naming a deleted contact. Empty
 * role lists are dropped entirely so saved registries stay sparse.
 */
function cleanGroupRoles(room: HqRoom, agentKeys: ReadonlySet<string>): HqRoom {
  if (room.kind !== "group") return room;
  const { ownerKey, observerKeys, ...rest } = room;
  const members = new Set(rest.memberKeys);
  const observers = (observerKeys ?? []).filter((key) => agentKeys.has(key) && !members.has(key));
  const owner = ownerKey !== undefined && agentKeys.has(ownerKey) ? ownerKey : undefined;
  return {
    ...rest,
    ...(owner === undefined ? {} : { ownerKey: owner }),
    ...(observers.length === 0 ? {} : { observerKeys: observers }),
  };
}

/** Depth-first room order (roots first, then their children), with depth for indentation. */
export function hqRoomTree(rooms: readonly HqRoom[]): readonly HqRoomNode[] {
  const normalized = normalizeHqRoomParents(rooms);
  const children = new Map<string, HqRoom[]>();
  const roots: HqRoom[] = [];
  for (const room of normalized) {
    const parentId = room.parentRoomId;
    if (!parentId) {
      roots.push(room);
      continue;
    }
    const bucket = children.get(parentId);
    if (bucket) bucket.push(room);
    else children.set(parentId, [room]);
  }
  const nodes: HqRoomNode[] = [];
  const visited = new Set<string>();
  const walk = (room: HqRoom, depth: number) => {
    if (visited.has(room.id)) return;
    visited.add(room.id);
    nodes.push({ room, depth });
    for (const child of children.get(room.id) ?? []) walk(child, depth + 1);
  };
  for (const root of roots) walk(root, 0);
  for (const room of normalized) if (!visited.has(room.id)) walk(room, 0);
  return nodes;
}

/** Every room below the given room, used to keep a room from being moved under its own child. */
export function hqRoomDescendantIds(rooms: readonly HqRoom[], roomId: string): ReadonlySet<string> {
  const ids = new Set<string>();
  const stack = [roomId];
  while (stack.length > 0) {
    const current = stack.pop()!;
    for (const room of rooms) {
      if (room.parentRoomId === current && !ids.has(room.id)) {
        ids.add(room.id);
        stack.push(room.id);
      }
    }
  }
  return ids;
}

/** Candidate parents for a room: itself and its descendants excluded. */
export function hqRoomParentOptions(rooms: readonly HqRoom[], roomId: string): readonly HqRoom[] {
  const excluded = new Set(hqRoomDescendantIds(rooms, roomId));
  excluded.add(roomId);
  return rooms.filter((room) => !excluded.has(room.id));
}

/** Set or clear a room's parent. Returns the registry unchanged when the move would cycle. */
export function hqRegistrySetRoomParent(
  registry: HqRegistry,
  roomId: string,
  parentRoomId: string | null,
): HqRegistry {
  if (parentRoomId !== null) {
    if (parentRoomId === roomId) return registry;
    if (hqRoomDescendantIds(registry.rooms, roomId).has(parentRoomId)) return registry;
    if (!registry.rooms.some((room) => room.id === parentRoomId)) return registry;
  }
  return {
    ...registry,
    rooms: registry.rooms.map((room) => {
      if (room.id !== roomId) return room;
      if (parentRoomId === null) return withoutParent(room);
      return { ...room, parentRoomId };
    }),
  };
}

/** The effective transport of a contact: native seats are the built-in default. */
export function hqAgentTransport(agent: HqAgent): HqAgentTransport {
  return agent.transport ?? "mcp-seat";
}

export function hqAgentAdmission(agent: HqAgent): HqAgentAdmission {
  return agent.admission ?? "admitted";
}

/** What a contact can actually do, with the conservative default of a plain seat thread. */
export function hqAgentCapabilities(agent: HqAgent): HqAgentCapabilities {
  return (
    agent.capabilities ?? {
      nativeSession: true,
      resume: true,
      importSession: true,
      streaming: true,
      approvals: true,
      selfEdit: "harness-native",
    }
  );
}

/** A contact is usable in this build only when it is admitted and points at a real thread. */
export function hqAgentUsable(agent: HqAgent): boolean {
  return hqAgentAdmission(agent) === "admitted" && agent.seatThreadId.trim().length > 0;
}

/** Adding a contact also adds it to every group room, so the new seat is reachable at once. */
export function hqRegistryAddAgent(
  registry: HqRegistry,
  agent: HqAgent & { readonly seatThreadId: ThreadId },
): HqRegistry {
  if (registry.agents.some((current) => current.key === agent.key)) return registry;
  const groups = registry.rooms.map((room) =>
    room.kind === "group" && !room.memberKeys.includes(agent.key)
      ? { ...room, memberKeys: [...room.memberKeys, agent.key] }
      : room,
  );
  // A new contact also gets its own room, so the group chip and the 1:1 entry both exist.
  const hasDirect = registry.rooms.some(
    (room) => room.kind === "direct" && room.agentKey === agent.key,
  );
  const direct: HqRoom = {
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

export function hqAgentByThread(
  agents: readonly HqAgent[],
  threadId: string | null | undefined,
): HqAgent | undefined {
  if (!threadId) return undefined;
  return agents.find((agent) => agent.seatThreadId === threadId);
}

export function hqDirectAgent(
  agents: readonly HqAgent[],
  room: HqRoom | undefined,
): HqAgent | undefined {
  return room?.kind === "direct" ? agents.find((agent) => agent.key === room.agentKey) : undefined;
}

export function hqDirectRoom(rooms: readonly HqRoom[], agent: HqAgent): HqRoom | undefined {
  return rooms.find((room) => room.kind === "direct" && room.agentKey === agent.key);
}

/** The 1:1 room of a contact, added on first use (same shape hqRegistryAddAgent gives it). */
export function hqRegistryOpenDirectRoom(registry: HqRegistry, agent: HqAgent): HqRegistry {
  if (hqDirectRoom(registry.rooms, agent) !== undefined) return registry;
  const direct: HqRoom = {
    id: agent.key,
    kind: "direct",
    name: agent.name,
    threadId: agent.seatThreadId,
    agentKey: agent.key,
  };
  return { ...registry, rooms: [...registry.rooms, direct] };
}

/**
 * A group room for the selected contacts. Its seat thread starts as a placeholder
 * (the convention settings subgroups use) that the host replaces once the room is used.
 */
export function hqRegistryCreateGroup(
  registry: HqRegistry,
  memberKeys: readonly string[],
  name: string,
): HqRegistry {
  const members = memberKeys.filter((key) => registry.agents.some((agent) => agent.key === key));
  const trimmed = name.trim();
  const room: HqRoom = {
    id: `group-${randomUUID()}`,
    kind: "group",
    name: trimmed.length > 0 ? trimmed : members.join(", "),
    threadId: ThreadId.make(`mcp:${randomUUID()}`),
    memberKeys: members,
  };
  return { ...registry, rooms: [...registry.rooms, room] };
}

/**
 * A room whose session thread was deleted cannot come back on its own: the next message would
 * target a thread the server no longer has. Point the room at a fresh seat so the next message
 * starts a new session; the message log stays with the room.
 */
export function hqRegistryRestartRoomSession(registry: HqRegistry, roomId: string): HqRegistry {
  const target = registry.rooms.find((room) => room.id === roomId);
  // A direct room's thread IS its contact's live seat thread; minting a fresh id would sever the
  // link to the agent. Only group rooms own a disposable session thread that can be restarted.
  if (target === undefined || target.kind === "direct") return registry;
  return {
    ...registry,
    rooms: registry.rooms.map((room) =>
      room.id === roomId ? { ...room, threadId: ThreadId.make(`mcp:${randomUUID()}`) } : room,
    ),
  };
}

/** An editable snapshot of what HQ currently shows (saved registry or the built-in one).
 *  The message log, read marks, moderator, join policy, the write revision and the markRead
 *  `at` stamps travel with it: saving the registry forms never wipes what the rooms remember,
 *  and the write funnel keeps the R11 revision guard and the mark-read landing anchor. */
export function hqRegistryToEditable(saved: HqRegistry | null | undefined): HqRegistry {
  const view = resolveHqRegistry(saved);
  const roomIds = new Set(view.rooms.map((room) => room.id));
  return {
    ...(saved?.revision === undefined ? {} : { revision: saved.revision }),
    agents: view.agents.map((agent) => ({ ...agent })),
    rooms: view.rooms.map((room) => ({ ...room })),
    membershipRequests: view.membershipRequests.map((request) => ({ ...request })),
    tasks: view.tasks.map((task) => ({ ...task })),
    contexts: view.contexts.map((context) => ({ ...context })),
    internalMessages: view.internalMessages.map((message) => ({ ...message })),
    events: view.events.map((event) => ({ ...event })),
    observations: view.observations.map((observation) => ({ ...observation })),
    messages: view.messages.map((row) => ({ ...row, mentions: [...row.mentions] })),
    readMarks: { ...view.readMarks },
    ...(saved?.readMarkAt === undefined
      ? {}
      : {
          readMarkAt: Object.fromEntries(
            Object.entries(saved.readMarkAt).filter(([roomId]) => roomIds.has(roomId)),
          ),
        }),
    ...(view.moderator === undefined ? {} : { moderator: { ...view.moderator } }),
    joinPolicy: view.joinPolicy,
    whitelist: [...view.whitelist],
  };
}

export function hqRegistryUpsertAgent(
  registry: HqRegistry,
  agent: HqRegistry["agents"][number],
): HqRegistry {
  const exists = registry.agents.some((current) => current.key === agent.key);
  return {
    ...registry,
    agents: exists
      ? registry.agents.map((current) => (current.key === agent.key ? agent : current))
      : [...registry.agents, agent],
  };
}

/** Removing a contact also drops its direct room, group memberships, and its instances. */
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
      return rest as HqTask;
    }),
    contexts: registry.contexts.filter((context) => context.agentKey !== key),
    // The internal bus belongs to the identity, so removing the identity drains it.
    internalMessages: registry.internalMessages.filter((message) => message.agentKey !== key),
    events: registry.events.filter((event) => event.actorId !== key),
    // Observations authored by the removed contact have no owner left to trust.
    observations: registry.observations.filter((observation) => observation.authorKey !== key),
    // Invitations naming the removed contact have nobody left to decide them.
    membershipRequests: registry.membershipRequests.filter(
      (request) =>
        request.agentKey !== key && !(request.state === "pending" && request.requestedBy === key),
    ),
  };
}

export function hqRegistryUpsertRoom(
  registry: HqRegistry,
  room: HqRegistry["rooms"][number],
): HqRegistry {
  const exists = registry.rooms.some((current) => current.id === room.id);
  return {
    ...registry,
    rooms: exists
      ? registry.rooms.map((current) => (current.id === room.id ? room : current))
      : [...registry.rooms, room],
  };
}

/** Removing a room also removes the tasks discussed in it and detaches instances from it. */
export function hqRegistryRemoveRoom(registry: HqRegistry, id: string): HqRegistry {
  return {
    ...registry,
    rooms: registry.rooms.filter((room) => room.id !== id),
    tasks: registry.tasks.filter((task) => task.roomId !== id),
    contexts: registry.contexts.map((context) => {
      if (context.roomId !== id) return context;
      const { roomId: _dropped, ...rest } = context;
      return rest as HqContext;
    }),
    membershipRequests: registry.membershipRequests.filter((request) => request.roomId !== id),
    events: registry.events.filter((event) => event.roomId !== id),
  };
}

// The membership mutations live in `@t3tools/contracts` so the server's HQ MCP toolkit and
// this UI share one implementation; re-exported here for the existing call sites.
export {
  HQ_TASK_TRANSITIONS,
  hqEventsForRoom,
  hqObservationsForThread,
  hqRegistryAppendEvent,
  hqRegistryAppendInternalMessage,
  hqRegistryAppendObservation,
  hqRegistryDecideRoomMembership,
  hqRegistryDecideRoomMembershipWithEvent,
  hqRegistryRemoveObservation,
  hqRegistryRequestRoomMembership,
  hqRegistrySetTaskStatus,
  hqRegistryUpsertTask,
  hqRoomLatestSeq,
  hqRoomCanDispatch,
  hqRoomRole,
  hqTasksForRoom,
} from "@t3tools/contracts";
export type { HqRoomRole } from "@t3tools/contracts";
export type { HqEventSetting, HqObservationSetting } from "@t3tools/contracts";

/** Every membership request of one room, pending ones first so approvals stay on top. */
export function hqMembershipRequestsForRoom(
  requests: readonly HqMembershipRequest[],
  roomId: string,
): readonly HqMembershipRequest[] {
  const rank: Readonly<Record<HqMembershipRequest["state"], number>> = {
    pending: 0,
    approved: 1,
    rejected: 2,
  };
  return requests
    .filter((request) => request.roomId === roomId)
    .sort((left, right) => rank[left.state] - rank[right.state] || left.ts - right.ts);
}

export function hqRegistryRemoveTask(registry: HqRegistry, id: string): HqRegistry {
  return { ...registry, tasks: registry.tasks.filter((task) => task.id !== id) };
}

/** Instances of one identity, running work first so idle and stopped ones sink down. */
export function hqContextsForAgent(
  contexts: readonly HqContext[],
  agentKey: string,
): readonly HqContext[] {
  const rank: Readonly<Record<HqContext["status"], number>> = { running: 0, idle: 1, stopped: 2 };
  return contexts
    .filter((context) => context.agentKey === agentKey)
    .sort((left, right) => rank[left.status] - rank[right.status]);
}

export function hqRegistryUpsertContext(registry: HqRegistry, context: HqContext): HqRegistry {
  const exists = registry.contexts.some((current) => current.id === context.id);
  return {
    ...registry,
    contexts: exists
      ? registry.contexts.map((current) => (current.id === context.id ? context : current))
      : [...registry.contexts, context],
  };
}

export function hqRegistryRemoveContext(registry: HqRegistry, id: string): HqRegistry {
  return {
    ...registry,
    contexts: registry.contexts.filter((context) => context.id !== id),
    // Traffic to or from a removed instance has no living endpoint left.
    internalMessages: registry.internalMessages.filter(
      (message) => message.fromContextId !== id && message.toContextId !== id,
    ),
  };
}

export function hqRegistrySetContextStatus(
  registry: HqRegistry,
  id: string,
  status: HqContextStatus,
): HqRegistry {
  return {
    ...registry,
    contexts: registry.contexts.map((context) =>
      context.id === id ? { ...context, status } : context,
    ),
  };
}

/** Instances of one identity attached to a room, i.e. promoted to be visible there. */
export function hqContextsForRoom(
  contexts: readonly HqContext[],
  roomId: string,
): readonly HqContext[] {
  return contexts.filter((context) => context.roomId === roomId);
}

/**
 * The identity's internal bus, newest first. Room timelines never read this: an
 * instance is only seen in a room after being promoted to a member (its roomId set).
 */
export function hqInternalMessagesForAgent(
  messages: readonly HqInternalMessage[],
  agentKey: string,
): readonly HqInternalMessage[] {
  return messages
    .filter((message) => message.agentKey === agentKey)
    .sort((left, right) => right.ts - left.ts);
}

/** Forget one identity's whole internal bus (e.g. after a hand-off or drain). */
export function hqRegistryClearInternalMessages(
  registry: HqRegistry,
  agentKey: string,
): HqRegistry {
  return {
    ...registry,
    internalMessages: registry.internalMessages.filter((message) => message.agentKey !== agentKey),
  };
}
