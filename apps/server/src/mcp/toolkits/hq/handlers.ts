import {
  hqMessagesForRoom,
  hqRegistryAppendMessage,
  hqRegistryAppendObservation,
  hqRegistryRequestRoomMembership,
  hqRegistrySetTaskStatus,
  hqRoomCanDispatch,
  hqRoomModeratorKey,
  hqRoomMutedAgentKeys,
  hqRoomOfflineMemberKeys,
  hqRoomRole,
  hqUnreadCount,
  type HqMessageSetting,
  type HqRegistry,
  type HqRoomRole,
  type HqRoomSetting,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import type { ThreadId } from "@t3tools/contracts";
import * as Settings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { ClaudeMemClient } from "./ClaudeMemClient.ts";
import { appendModeratorRecord, hqRoomCanPost, runModerator } from "./moderator.ts";
import {
  hqTaskAttemptCount,
  invalidRequest,
  persistRegistryChange,
  readRegistry,
  settingsError,
} from "./registryWrite.ts";
import { bridgeOf, readThreadMemory, threadMemoryBadges } from "./threadMemory.ts";
import { HqToolkit } from "./tools.ts";

/** Posts one contact may write in a room within the flood window before the moderator mutes it. */
const HQ_FLOOD_ROWS_PER_WINDOW = 6;
const HQ_FLOOD_WINDOW_MS = 60_000;
const HQ_READ_DEFAULT_LIMIT = 100;
const HQ_READ_MAX_LIMIT = 500;

/** Online while a provider session stays bound: attached binds, updated keeps (jitter never
 * changes presence), detached removes. Feeds offline hints and dispatch targets only; the
 * watchdog keys off run events, never presence (KD8). */
export const onlineSeatKeys = Effect.fn("onlineSeatKeys")(function* (registry: HqRegistry) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql`
    SELECT DISTINCT bindings.thread_id AS "threadId"
    FROM orchestration_v2_projection_provider_session_bindings AS bindings
    INNER JOIN orchestration_v2_projection_provider_sessions AS sessions
      ON sessions.provider_session_id = bindings.provider_session_id
  `.pipe(Effect.mapError(() => settingsError()));
  const onlineThreads = new Set(rows.map((row) => String(row.threadId)));
  return new Set(
    registry.agents
      .filter((agent) => onlineThreads.has(String(agent.seatThreadId)))
      .map((agent) => agent.key),
  );
});

const callerSeatThreadId = Effect.gen(function* () {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  return scope.thread === undefined ? null : scope.thread.threadId;
});

const sameThread = (left: ThreadId, right: ThreadId): boolean => String(left) === String(right);

/** Caller seat lookup by seat thread id; every HQ seat runs a live thread with a known id. */
const findCallerSeat = (registry: HqRegistry, seatThreadId: ThreadId | null) =>
  seatThreadId === null
    ? undefined
    : registry.agents.find((agent) => sameThread(agent.seatThreadId, seatThreadId));

/** Whether a contact may read a room: any role in a group, the contact of a direct room. */
const hqRoomCanRead = (room: HqRoomSetting, agentKey: string): boolean =>
  room.kind === "direct" ? room.agentKey === agentKey : hqRoomRole(room, agentKey) !== null;

const authorName = (registry: HqRegistry, authorKey: string): string => {
  if (authorKey === "user") return "User";
  if (authorKey === "host") return "Host";
  if (authorKey === "system") return "System";
  return registry.agents.find((agent) => agent.key === authorKey)?.name ?? authorKey;
};

/** `since` is a message id (rows after it) or an epoch-ms timestamp (rows at or after it). */
const sinceFilter = (
  since: string | undefined,
): ((rows: ReadonlyArray<HqMessageSetting>) => ReadonlyArray<HqMessageSetting>) => {
  if (since === undefined) return (rows) => rows;
  const trimmed = since.trim();
  if (/^\d+$/.test(trimmed)) {
    const at = Number(trimmed);
    return (rows) => rows.filter((row) => row.createdAt >= at);
  }
  return (rows) => {
    const index = rows.findIndex((row) => row.id === trimmed);
    return index < 0 ? rows : rows.slice(index + 1);
  };
};

/** Newest text rows of a room's resident thread, ascending: the fallback for rooms without a log. */
const projectRoomThread = Effect.fn("projectRoomThread")(function* (
  room: HqRoomSetting,
  limit: number,
) {
  const sql = yield* SqlClient.SqlClient;
  const threadId = String(room.threadId);
  const rows = yield* sql`
    SELECT message_id AS "id", role, created_at AS "createdAt",
           json_extract(payload_json, '$.text') AS "text"
    FROM orchestration_v2_projection_messages
    WHERE thread_id = ${threadId} AND json_extract(payload_json, '$.text') IS NOT NULL
    ORDER BY created_at DESC, message_id DESC
    LIMIT ${limit}
  `.pipe(Effect.mapError(() => settingsError()));
  return rows
    .map((row) => ({
      id: String(row.id),
      role: String(row.role),
      text: String(row.text ?? ""),
      createdAt: Date.parse(String(row.createdAt ?? "")) || 0,
    }))
    .reverse();
});

export const layer = McpToolAccess.toLayer(HqToolkit, {
  t3_hq_read: McpToolAccess.reads(({ roomId, since, limit }) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const settings = yield* Settings.ServerSettingsService;
      const registry = yield* readRegistry(settings);
      const seatThreadId = yield* callerSeatThreadId;
      const caller = findCallerSeat(registry, seatThreadId);
      const now = yield* Clock.currentTimeMillis;
      const cap =
        limit === undefined || limit <= 0
          ? HQ_READ_DEFAULT_LIMIT
          : Math.min(Math.floor(limit), HQ_READ_MAX_LIMIT);
      // A seat reads the rooms it is in; a caller without a seat (the user's own thread) reads every room.
      const only =
        roomId === undefined ? undefined : registry.rooms.find((room) => room.id === roomId);
      if (roomId !== undefined && only === undefined) {
        return yield* invalidRequest(`room ${roomId} is not an HQ room`);
      }
      if (only !== undefined && caller !== undefined && !hqRoomCanRead(only, caller.key)) {
        return yield* invalidRequest(
          `${caller.key} is not in ${only.name}; request membership first`,
        );
      }
      const inScope =
        only !== undefined
          ? [only]
          : caller === undefined
            ? registry.rooms
            : registry.rooms.filter((room) => hqRoomCanRead(room, caller.key));
      const logRows = inScope.map((room) => hqMessagesForRoom(registry.messages, room.id));
      const after = sinceFilter(since);
      const messages = inScope
        .flatMap((room, index) =>
          after(logRows[index] ?? []).map((row) => ({
            id: row.id,
            roomId: room.id,
            authorKey: row.authorKey,
            authorName: authorName(registry, row.authorKey),
            ...(row.authorThreadId === undefined ? {} : { authorThreadId: row.authorThreadId }),
            kind: row.kind,
            body: row.body,
            ...(row.replyToId === undefined ? {} : { replyToId: row.replyToId }),
            mentions: [...row.mentions],
            createdAt: row.createdAt,
            delivery: row.delivery,
            attention: row.attention,
            ...(row.action === undefined ? {} : { action: row.action }),
            ...(row.targetKey === undefined ? {} : { targetKey: row.targetKey }),
            ...(row.retractsId === undefined ? {} : { retractsId: row.retractsId }),
          })),
        )
        .sort((left, right) => left.createdAt - right.createdAt)
        .slice(-cap);
      const onlineKeys = yield* onlineSeatKeys(registry);
      const roomState = inScope.map((room) => {
        const lastReadId = registry.readMarks?.[room.id];
        return {
          roomId: room.id,
          moderatorKey: hqRoomModeratorKey(registry, room),
          mutedKeys: [...hqRoomMutedAgentKeys(registry.messages, room.id, now)].sort(),
          offlineMembers: [...hqRoomOfflineMemberKeys(room, onlineKeys)],
          ...(lastReadId === undefined ? {} : { lastReadId }),
          unreadCount: hqUnreadCount(registry.messages, registry.readMarks, room.id),
        };
      });
      // Fallback for a room that predates the log: project its resident thread.
      const projected = yield* Effect.suspend(() => {
        const room = only;
        if (room === undefined || (logRows[0] ?? []).length > 0) return Effect.undefined;
        return projectRoomThread(room, cap).pipe(
          Effect.map((rows) => (rows.length === 0 ? undefined : rows)),
        );
      });
      return {
        environmentId: scope.environmentId,
        ...(caller === undefined
          ? {}
          : {
              callerSeat: {
                key: caller.key,
                name: caller.name,
                seatThreadId: String(caller.seatThreadId),
                isCaller: true,
                selfEdit: caller.capabilities?.selfEdit ?? "harness-native",
              },
            }),
        agents: registry.agents.map((agent) => ({
          key: agent.key,
          name: agent.name,
          seatThreadId: String(agent.seatThreadId),
          isCaller: caller !== undefined && agent.key === caller.key,
          selfEdit: agent.capabilities?.selfEdit ?? "harness-native",
        })),
        rooms: registry.rooms.map((room) => {
          const callerRole = caller === undefined ? null : hqRoomRole(room, caller.key);
          return {
            id: room.id,
            kind: room.kind,
            name: room.name,
            memberKeys: room.kind === "group" ? room.memberKeys : [room.agentKey],
            ...(callerRole === null ? {} : { callerRole: callerRole as HqRoomRole }),
          };
        }),
        membershipRequests: registry.membershipRequests.map((request) => ({
          id: request.id,
          roomId: request.roomId,
          agentKey: request.agentKey,
          requestedBy: request.requestedBy,
          state: request.state,
        })),
        observations: registry.observations.map((observation) => ({
          id: observation.id,
          threadId: observation.threadId,
          authorKey: observation.authorKey,
          summary: observation.summary,
          ts: observation.ts,
        })),
        source: projected === undefined ? ("log" as const) : ("projection" as const),
        messages,
        roomState,
        ...(projected === undefined ? {} : { projection: projected }),
      };
    }),
  ),
  t3_hq_post: McpToolAccess.writesEnvironment(
    ({ roomId, body, replyToId, mentions, clientRef }, check) =>
      Effect.gen(function* () {
        const seatThreadId = yield* callerSeatThreadId;
        if (seatThreadId === null) {
          return yield* invalidRequest("caller thread is not an HQ seat");
        }
        const random = yield* SecureRandom.SecureRandom;
        return yield* persistRegistryChange((registry) =>
          Effect.gen(function* () {
            // The turn may have ended, or the thread's modes changed, while this waited for the lock.
            yield* check;
            const caller = findCallerSeat(registry, seatThreadId);
            if (caller === undefined) {
              return yield* invalidRequest("caller thread is not an HQ seat");
            }
            const room = registry.rooms.find((candidate) => candidate.id === roomId);
            if (room === undefined) {
              return yield* invalidRequest(`room ${roomId} is not an HQ room`);
            }
            if (caller.admission === "pending") {
              return yield* invalidRequest(
                "your seat's admission is pending; wait for the user to admit it before posting",
              );
            }
            if (!hqRoomCanPost(room, caller.key)) {
              return yield* invalidRequest(
                `${caller.key} is not a member of ${room.name}; request membership with t3_hq_membership_request`,
              );
            }
            const now = yield* Clock.currentTimeMillis;
            if (hqRoomMutedAgentKeys(registry.messages, room.id, now).has(caller.key)) {
              return yield* invalidRequest(
                `${caller.name} is muted in ${room.name} for up to 10 minutes`,
              );
            }
            const log = hqMessagesForRoom(registry.messages, room.id);
            // Idempotent re-post: the same clientRef resolves to the same row id.
            const id =
              clientRef === undefined
                ? `msg-${yield* random.uuidV4()}`
                : `msg-${room.id}-${caller.key}-${clientRef}`;
            if (log.some((row) => row.id === id)) {
              return {
                persist: false,
                registry,
                roomId: "",
                rows: [],
                finish: () =>
                  Effect.succeed({
                    accepted: true,
                    agentKey: caller.key,
                    roomId: room.id,
                    messageId: id,
                    duplicate: true,
                  } as const),
              };
            }
            const recent = log.filter(
              (row) =>
                row.authorKey === caller.key &&
                (row.kind === "text" || row.kind === "mention") &&
                row.createdAt > now - HQ_FLOOD_WINDOW_MS &&
                row.createdAt <= now,
            ).length;
            if (recent >= HQ_FLOOD_ROWS_PER_WINDOW) {
              // Flood: the moderator mutes the seat in the log instead of recording the post.
              const mutedRegistry = appendModeratorRecord(
                registry,
                room,
                hqRoomModeratorKey(registry, room),
                {
                  id: `mute-${yield* random.uuidV4()}`,
                  roomId: room.id,
                  kind: "system",
                  body: `Muted ${caller.name} in ${room.name} for 10 minutes: more than ${HQ_FLOOD_ROWS_PER_WINDOW} posts in ${HQ_FLOOD_WINDOW_MS / 1000} seconds.`,
                  mentions: [],
                  createdAt: now,
                  delivery: "sent",
                  attention: false,
                  action: "mute",
                  targetKey: caller.key,
                },
              );
              return {
                persist: true,
                registry: mutedRegistry,
                roomId: room.id,
                rows: [],
                finish: (muted) =>
                  muted.messages?.some(
                    (row) =>
                      row.action === "mute" &&
                      row.targetKey === caller.key &&
                      row.createdAt === now,
                  )
                    ? invalidRequest(
                        `${caller.name} posted more than ${HQ_FLOOD_ROWS_PER_WINDOW} messages in ${HQ_FLOOD_WINDOW_MS / 1000} seconds; the moderator muted it in ${room.name} for 10 minutes`,
                      )
                    : invalidRequest(
                        `${caller.name} is posting too fast in ${room.name}; slow down before posting again`,
                      ),
              };
            }
            const kind: "text" | "mention" =
              mentions !== undefined && mentions.length > 0 ? "mention" : "text";
            const row: HqMessageSetting = {
              id,
              roomId: room.id,
              authorKey: caller.key,
              authorThreadId: String(seatThreadId),
              kind,
              body,
              ...(replyToId === undefined ? {} : { replyToId }),
              mentions: [
                ...new Set(
                  (mentions ?? []).map((key) => key.trim()).filter((key) => key.length > 0),
                ),
              ],
              createdAt: now,
              delivery: "sent",
              attention: false,
            };
            return {
              persist: true,
              registry,
              roomId: room.id,
              rows: [row],
              finish: (updated) =>
                Effect.succeed(
                  updated.messages?.some((stored) => stored.id === id)
                    ? ({
                        accepted: true,
                        agentKey: caller.key,
                        roomId: room.id,
                        messageId: id,
                        kind,
                        createdAt: now,
                        duplicate: false,
                      } as const)
                    : ({
                        accepted: false,
                        agentKey: caller.key,
                        roomId: room.id,
                        reason: "message was not recorded",
                      } as const),
                ),
            };
          }),
        );
      }),
    // A seat may run on a linked machine (HqAgentSetting.environmentId) and still speak here.
    { linkedCallers: "allowed" },
  ),
  t3_hq_threads: McpToolAccess.reads(({ limit }) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const settings = yield* Settings.ServerSettingsService;
      const registry = yield* readRegistry(settings);
      const sql = yield* SqlClient.SqlClient;
      const cap = limit === undefined || limit <= 0 ? 100 : Math.min(Math.floor(limit), 200);
      const threads = yield* sql`
        SELECT thread_id AS "threadId", title, created_at AS "createdAt", updated_at AS "updatedAt",
               archived_at AS "archivedAt",
               json_extract(payload_json, '$.forkedFrom.threadId') AS "forkedFrom"
        FROM orchestration_v2_projection_threads
        WHERE deleted_at IS NULL
        ORDER BY updated_at DESC
        LIMIT ${cap}
      `.pipe(Effect.mapError(() => settingsError()));
      const sessions = yield* sql`
        SELECT thread_id AS "threadId", provider_thread_id AS "providerThreadId", provider, status, updated_at AS "updatedAt"
        FROM orchestration_v2_projection_provider_threads
      `.pipe(Effect.mapError(() => settingsError()));
      const transfers = yield* sql`
        SELECT source_thread_id AS "source", target_thread_id AS "target"
        FROM orchestration_v2_projection_context_transfers
        WHERE source_thread_id <> target_thread_id
      `.pipe(Effect.mapError(() => settingsError()));
      const latestSession = new Map<string, { provider: string; status: string; at: string }>();
      for (const row of sessions) {
        const threadKey = String(row.threadId);
        const at = String(row.updatedAt ?? "");
        const existing = latestSession.get(threadKey);
        if (existing === undefined || at >= existing.at) {
          latestSession.set(threadKey, {
            provider: String(row.provider ?? ""),
            status: String(row.status ?? ""),
            at,
          });
        }
      }
      const links = [
        ...transfers.map((row) => ({
          kind: "transfer" as const,
          source: String(row.source),
          target: String(row.target),
        })),
        ...threads
          .filter((row) => row.forkedFrom !== null && row.forkedFrom !== undefined)
          .map((row) => ({
            kind: "fork" as const,
            source: String(row.forkedFrom),
            target: String(row.threadId),
          })),
      ];
      const memory = yield* ClaudeMemClient;
      const memoryBadges = yield* threadMemoryBadges(memory, sessions);
      const badges = memoryBadges.badges;
      return {
        environmentId: scope.environmentId,
        ...bridgeOf(memoryBadges.memoryBridge),
        threads: threads.map((row) => {
          const threadId = String(row.threadId);
          const seat = registry.agents.find((agent) => String(agent.seatThreadId) === threadId);
          const room = registry.rooms.find((candidate) => String(candidate.threadId) === threadId);
          const session = latestSession.get(threadId);
          const badge = badges.get(threadId);
          return {
            threadId,
            title: String(row.title ?? ""),
            archived: row.archivedAt !== null && row.archivedAt !== undefined,
            createdAt: String(row.createdAt ?? ""),
            updatedAt: String(row.updatedAt ?? ""),
            ...(session === undefined || session.provider === ""
              ? {}
              : { provider: session.provider, sessionStatus: session.status }),
            ...(seat === undefined ? {} : { seatAgentKey: seat.key }),
            ...(room === undefined ? {} : { roomId: room.id }),
            ...(badge === undefined ? {} : { memory: badge }),
          };
        }),
        links,
      };
    }),
  ),
  t3_hq_thread_memory: McpToolAccess.reads(({ threadId, limit }) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const sql = yield* SqlClient.SqlClient;
      const memory = yield* ClaudeMemClient;
      const cap = limit === undefined || limit <= 0 ? 20 : Math.min(Math.floor(limit), 100);
      const rows = yield* sql`
        SELECT provider_thread_id AS "providerThreadId"
        FROM orchestration_v2_projection_provider_threads
        WHERE thread_id = ${threadId}
      `.pipe(Effect.mapError(() => settingsError()));
      const read = yield* readThreadMemory(memory, rows, cap);
      return {
        environmentId: scope.environmentId,
        threadId,
        ...bridgeOf(read.memoryBridge),
        sessions: read.sessions,
        observations: read.observations,
      };
    }),
  ),
  t3_hq_membership_request: McpToolAccess.writesEnvironment(
    ({ roomId }, check) =>
      Effect.gen(function* () {
        const seatThreadId = yield* callerSeatThreadId;
        if (seatThreadId === null) {
          return yield* invalidRequest("caller thread is not an HQ seat");
        }
        const random = yield* SecureRandom.SecureRandom;
        return yield* persistRegistryChange((registry) =>
          Effect.gen(function* () {
            // The turn may have ended, or the thread's modes changed, while this waited for the lock.
            yield* check;
            const caller = findCallerSeat(registry, seatThreadId);
            if (caller === undefined) {
              return {
                persist: false,
                registry,
                roomId: "",
                rows: [],
                finish: () =>
                  Effect.succeed({
                    accepted: false,
                    reason: "caller thread is not an HQ seat",
                  } as const),
              };
            }
            const room = registry.rooms.find((candidate) => candidate.id === roomId);
            if (room === undefined || room.kind !== "group") {
              return {
                persist: false,
                registry,
                roomId: "",
                rows: [],
                finish: () =>
                  Effect.succeed({
                    accepted: false,
                    agentKey: caller.key,
                    reason: "room is not an HQ group room",
                  } as const),
              };
            }
            if (room.memberKeys.includes(caller.key)) {
              return {
                persist: false,
                registry,
                roomId: "",
                rows: [],
                finish: () =>
                  Effect.succeed({
                    accepted: false,
                    agentKey: caller.key,
                    roomId: room.id,
                    reason: "already a member of this room",
                  } as const),
              };
            }
            const waiting = registry.membershipRequests.filter(
              (candidate) =>
                candidate.state === "pending" &&
                candidate.roomId === room.id &&
                candidate.agentKey === caller.key,
            ).length;
            if (waiting > 0) {
              return {
                persist: false,
                registry,
                roomId: "",
                rows: [],
                finish: () =>
                  Effect.succeed({
                    accepted: false,
                    agentKey: caller.key,
                    roomId: room.id,
                    reason: "a pending request for this room already exists",
                    pendingCount: waiting,
                  } as const),
              };
            }
            const requestId = yield* random.uuidV4();
            const now = yield* Clock.currentTimeMillis;
            const updated = hqRegistryRequestRoomMembership(registry, {
              id: requestId,
              roomId: room.id,
              agentKey: caller.key,
              requestedBy: caller.key,
              state: "pending",
              ts: now,
            });
            if (updated === registry) {
              return {
                persist: false,
                registry,
                roomId: "",
                rows: [],
                finish: () =>
                  Effect.succeed({
                    accepted: false,
                    agentKey: caller.key,
                    roomId: room.id,
                    reason: "membership request was not recorded",
                  } as const),
              };
            }
            // The join policy may admit the seat without the user; otherwise the request stays pending.
            const moderated = runModerator(
              updated,
              { roomId: room.id, event: "membership-requested", requestId, agentKey: caller.key },
              now,
              { recordId: `mod-${yield* random.uuidV4()}` },
            );
            const autoApproved = moderated.records.length > 0;
            return {
              persist: true,
              registry: moderated.registry,
              roomId: room.id,
              rows: moderated.records,
              finish: (final) =>
                Effect.succeed({
                  accepted: true,
                  agentKey: caller.key,
                  roomId: room.id,
                  pendingCount: final.membershipRequests.filter(
                    (candidate) => candidate.state === "pending",
                  ).length,
                  ...(autoApproved ? { autoApproved: true } : {}),
                } as const),
            };
          }),
        );
      }),
    { linkedCallers: "allowed" },
  ),
  t3_hq_task_update: McpToolAccess.writesEnvironment(
    ({ taskId, status, providerRef, resultRef }, check) =>
      Effect.gen(function* () {
        const seatThreadId = yield* callerSeatThreadId;
        if (seatThreadId === null) {
          return yield* invalidRequest("caller thread is not an HQ seat");
        }
        const random = yield* SecureRandom.SecureRandom;
        return yield* persistRegistryChange((registry) =>
          Effect.gen(function* () {
            // The turn may have ended, or the thread's modes changed, while this waited for the lock.
            yield* check;
            const caller = findCallerSeat(registry, seatThreadId);
            if (caller === undefined) {
              return {
                persist: false,
                registry,
                roomId: "",
                rows: [],
                finish: () =>
                  Effect.succeed({
                    accepted: false,
                    reason: "caller thread is not an HQ seat",
                  } as const),
              };
            }
            const task = registry.tasks.find((candidate) => candidate.id === taskId);
            if (task === undefined) {
              return {
                persist: false,
                registry,
                roomId: "",
                rows: [],
                finish: () =>
                  Effect.succeed({
                    accepted: false,
                    agentKey: caller.key,
                    reason: "task not found",
                  } as const),
              };
            }
            if (task.agentKey !== caller.key) {
              return {
                persist: false,
                registry,
                roomId: "",
                rows: [],
                finish: () =>
                  Effect.succeed({
                    accepted: false,
                    agentKey: caller.key,
                    taskId: task.id,
                    reason: "only the owning seat may move its task",
                  } as const),
              };
            }
            const room = registry.rooms.find((candidate) => candidate.id === task.roomId);
            if (room === undefined || !hqRoomCanDispatch(room, caller.key)) {
              return {
                persist: false,
                registry,
                roomId: "",
                rows: [],
                finish: () =>
                  Effect.succeed({
                    accepted: false,
                    agentKey: caller.key,
                    taskId: task.id,
                    reason: "observer seats cannot dispatch into this room",
                  } as const),
              };
            }
            const now = yield* Clock.currentTimeMillis;
            const moved = hqRegistrySetTaskStatus(registry, task.id, status, {
              ...(providerRef === undefined ? {} : { providerRef }),
              ...(resultRef === undefined ? {} : { resultRef }),
              at: now,
            });
            if (moved === registry) {
              return {
                persist: false,
                registry,
                roomId: "",
                rows: [],
                finish: () =>
                  Effect.succeed({
                    accepted: false,
                    agentKey: caller.key,
                    taskId: task.id,
                    reason: `cannot move task from ${task.status} to ${status}`,
                  } as const),
              };
            }
            // The task change is a system row in the room log, so the room remembers it.
            const systemRow: HqMessageSetting = {
              id: `task-${task.id}-${status}-${now}`,
              roomId: room.id,
              authorKey: "system",
              kind: "system",
              body: `Task ${task.title} moved from ${task.status} to ${status} by ${caller.name}.`,
              mentions: [],
              createdAt: now,
              delivery: "sent",
              attention: false,
            };
            const logged = hqRegistryAppendMessage(moved, systemRow);
            // A failure is the moderator's business: retry first, escalate later. The attempt is
            // this task's place in its retryOf chain (1 for a fresh task), not a hardcoded 1, so a
            // retried task fails again at attempt 2 then 3 and the moderator escalates after two retries.
            const moderated =
              status === "failed"
                ? runModerator(
                    logged,
                    {
                      roomId: room.id,
                      event: "task-failed",
                      taskId: task.id,
                      attempt: hqTaskAttemptCount(registry, task),
                    },
                    now,
                    {
                      recordId: `mod-${yield* random.uuidV4()}`,
                    },
                  )
                : undefined;
            return {
              persist: true,
              registry: moderated === undefined ? logged : moderated.registry,
              roomId: room.id,
              rows: [],
              finish: () =>
                Effect.succeed({
                  accepted: true,
                  agentKey: caller.key,
                  taskId: task.id,
                  status,
                } as const),
            };
          }),
        );
      }),
    { linkedCallers: "allowed" },
  ),
  t3_hq_observe_write: McpToolAccess.writesEnvironment(
    ({ threadId, summary }, check) =>
      Effect.gen(function* () {
        const seatThreadId = yield* callerSeatThreadId;
        if (seatThreadId === null) {
          return yield* invalidRequest("caller thread is not an HQ seat");
        }
        const random = yield* SecureRandom.SecureRandom;
        return yield* persistRegistryChange((registry) =>
          Effect.gen(function* () {
            // The turn may have ended, or the thread's modes changed, while this waited for the lock.
            yield* check;
            const caller = findCallerSeat(registry, seatThreadId);
            if (caller === undefined) {
              return {
                persist: false,
                registry,
                roomId: "",
                rows: [],
                finish: () =>
                  Effect.succeed({
                    accepted: false,
                    reason: "caller thread is not an HQ seat",
                  } as const),
              };
            }
            if (summary.trim().length === 0) {
              return {
                persist: false,
                registry,
                roomId: "",
                rows: [],
                finish: () =>
                  Effect.succeed({
                    accepted: false,
                    agentKey: caller.key,
                    reason: "observation summary must not be empty",
                  } as const),
              };
            }
            const observationId = yield* random.uuidV4();
            const now = yield* Clock.currentTimeMillis;
            // Observations are seat-scoped, not room-log rows: there is no room to archive against.
            const updated = hqRegistryAppendObservation(registry, {
              id: observationId,
              threadId,
              authorKey: caller.key,
              summary,
              ts: now,
            });
            return {
              persist: true,
              registry: updated,
              roomId: "",
              rows: [],
              finish: () =>
                Effect.succeed({
                  accepted: true,
                  agentKey: caller.key,
                  observationId,
                } as const),
            };
          }),
        );
      }),
    { linkedCallers: "allowed" },
  ),
});
