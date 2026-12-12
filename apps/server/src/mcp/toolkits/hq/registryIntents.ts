import {
  HQ_TASK_TRANSITIONS,
  hqRegistryAddAgent,
  hqRegistryAppendInternalMessage,
  hqRegistryDecideRoomMembershipWithEvent,
  hqRegistryMarkReadAt,
  hqRegistryRemoveAgent,
  hqRegistryRequestRoomMembership,
  hqRegistryRetractAction,
  hqRegistrySetMessageDelivery,
  hqRegistrySetTaskStatus,
  hqRegistryUpsertAgent,
  hqRegistryUpsertRoom,
  hqRegistryUpsertTask,
  ThreadId,
  type HqMarkReadInput,
  type HqMarkReadResult,
  type HqMessageSetting,
  type HqRegistry,
  type HqRegistryIntent,
  type HqRegistryIntentResult,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";

import { invalidRequest, persistRegistryChange, type HqRegistryChange } from "./registryWrite.ts";

/**
 * Step 4 — the server half of the HQ write funnel (KD7 option A). Every web mutation arrives as
 * one HqRegistryIntent and is applied INSIDE persistRegistryChange, so the read-modify-write runs
 * under HQ_REGISTRY_LOCK exactly like the MCP handlers and reactors. There is no second write path:
 * this module only builds the change plan; registryWrite owns the lock, archiving and the persist.
 */

/** A persisted plan that finishes with the standard intent result (accepted + new revision). */
const intentPlan = (
  registry: HqRegistry,
  roomId: string,
  rows: ReadonlyArray<HqMessageSetting> = [],
): HqRegistryChange<HqRegistryIntentResult> => ({
  persist: true,
  registry,
  roomId,
  rows,
  finish: (persisted) => Effect.succeed({ accepted: true, revision: persisted.revision ?? 0 }),
});

/**
 * Apply one intent to the registry read inside the lock. Pure and deterministic: ids and timestamps
 * come from the caller. Illegal task transitions and unknown targets are rejected, not silently
 * dropped, so the client learns the write did not happen.
 */
const applyIntent = (
  registry: HqRegistry,
  intent: HqRegistryIntent,
): Effect.Effect<HqRegistryChange<HqRegistryIntentResult>, ReturnType<typeof invalidRequest>> => {
  switch (intent.type) {
    case "postUserMessage":
      return Effect.succeed(intentPlan(registry, intent.message.roomId, [intent.message]));
    case "createRoom":
      return Effect.succeed(
        intentPlan(hqRegistryUpsertRoom(registry, intent.room), intent.room.id),
      );
    case "renameRoom": {
      const room = registry.rooms.find((candidate) => candidate.id === intent.roomId);
      if (room === undefined) return Effect.fail(invalidRequest(`unknown room ${intent.roomId}`));
      return Effect.succeed(
        intentPlan(hqRegistryUpsertRoom(registry, { ...room, name: intent.name }), intent.roomId),
      );
    }
    case "addAgent": {
      const exists = registry.agents.some((agent) => agent.key === intent.agent.key);
      const next = exists
        ? hqRegistryUpsertAgent(registry, intent.agent)
        : hqRegistryAddAgent(registry, intent.agent);
      return Effect.succeed(intentPlan(next, ""));
    }
    case "removeAgent":
      return Effect.succeed(intentPlan(hqRegistryRemoveAgent(registry, intent.agentKey), ""));
    case "setRoomMembership": {
      const room = registry.rooms.find((candidate) => candidate.id === intent.roomId);
      if (room === undefined) return Effect.fail(invalidRequest(`unknown room ${intent.roomId}`));
      if (room.kind !== "group") {
        return Effect.fail(invalidRequest("membership applies to group rooms only"));
      }
      let next = room;
      if (intent.memberKeys !== undefined) next = { ...next, memberKeys: intent.memberKeys };
      if (intent.observerKeys !== undefined) next = { ...next, observerKeys: intent.observerKeys };
      if (intent.ownerKey !== undefined) {
        if (intent.ownerKey === null) {
          const { ownerKey: _dropped, ...rest } = next;
          next = rest;
        } else {
          next = { ...next, ownerKey: intent.ownerKey };
        }
      }
      return Effect.succeed(intentPlan(hqRegistryUpsertRoom(registry, next), intent.roomId));
    }
    case "setModerator": {
      if (intent.agentKey === null) {
        const { moderator: _dropped, ...rest } = registry;
        return Effect.succeed(intentPlan(rest, ""));
      }
      return Effect.succeed(
        intentPlan(
          {
            ...registry,
            moderator: {
              agentKey: intent.agentKey,
              ...(intent.model === undefined ? {} : { model: intent.model }),
              ...(intent.promptProfile === undefined
                ? {}
                : { promptProfile: intent.promptProfile }),
            },
          },
          "",
        ),
      );
    }
    case "setCapabilityTags": {
      const agent = registry.agents.find((candidate) => candidate.key === intent.agentKey);
      if (agent === undefined) {
        return Effect.fail(invalidRequest(`unknown contact ${intent.agentKey}`));
      }
      return Effect.succeed(
        intentPlan(
          hqRegistryUpsertAgent(registry, { ...agent, capabilityTags: intent.capabilityTags }),
          "",
        ),
      );
    }
    case "upsertTask":
      return Effect.succeed(
        intentPlan(hqRegistryUpsertTask(registry, intent.task), intent.task.roomId),
      );
    case "taskAction": {
      const task = registry.tasks.find((candidate) => candidate.id === intent.taskId);
      if (task === undefined) return Effect.fail(invalidRequest(`unknown task ${intent.taskId}`));
      if (!HQ_TASK_TRANSITIONS[task.status].includes(intent.status)) {
        return Effect.fail(
          invalidRequest(`illegal task transition ${task.status} -> ${intent.status}`),
        );
      }
      const next = hqRegistrySetTaskStatus(registry, intent.taskId, intent.status, {
        ...(intent.providerRef === undefined ? {} : { providerRef: intent.providerRef }),
        ...(intent.resultRef === undefined ? {} : { resultRef: intent.resultRef }),
        at: intent.at,
      });
      return Effect.succeed(intentPlan(next, task.roomId));
    }
    case "retractAction": {
      const record = registry.messages?.find((row) => row.id === intent.recordId);
      return Effect.succeed(
        intentPlan(
          hqRegistryRetractAction(registry, intent.recordId, intent.at),
          record?.roomId ?? "",
        ),
      );
    }
    case "setMessageDelivery": {
      const record = registry.messages?.find((row) => row.id === intent.messageId);
      return Effect.succeed(
        intentPlan(
          hqRegistrySetMessageDelivery(registry, intent.messageId, intent.delivery),
          record?.roomId ?? "",
        ),
      );
    }
    case "appendInternalMessage":
      return Effect.succeed(
        intentPlan(hqRegistryAppendInternalMessage(registry, intent.message), ""),
      );
    case "clearInternalMessages":
      return Effect.succeed(
        intentPlan(hqClearInternalMessages(registry, intent.agentKey), intent.agentKey),
      );
    case "upsertContext":
      return Effect.succeed(
        intentPlan(hqUpsertContext(registry, intent.context), intent.context.roomId ?? ""),
      );
    case "setContextStatus":
      return Effect.succeed(
        intentPlan(
          hqSetContextStatus(registry, intent.contextId, intent.status),
          registry.contexts.find((context) => context.id === intent.contextId)?.roomId ?? "",
        ),
      );
    case "removeContext":
      return Effect.succeed(
        intentPlan(
          hqRemoveContext(registry, intent.contextId),
          registry.contexts.find((context) => context.id === intent.contextId)?.roomId ?? "",
        ),
      );
    case "removeRoom":
      return Effect.succeed(intentPlan(hqRemoveRoom(registry, intent.roomId), intent.roomId));
    case "setRoomParent":
      return Effect.succeed(
        intentPlan(hqSetRoomParent(registry, intent.roomId, intent.parentRoomId), intent.roomId),
      );
    case "restartRoomSession":
      return Effect.succeed(
        intentPlan(hqRestartRoomSession(registry, intent.roomId), intent.roomId),
      );
    case "removeTask":
      return Effect.succeed(
        intentPlan(
          hqRemoveTask(registry, intent.taskId),
          registry.tasks.find((task) => task.id === intent.taskId)?.roomId ?? "",
        ),
      );
    case "requestRoomMembership":
      return Effect.succeed(
        intentPlan(
          hqRegistryRequestRoomMembership(registry, intent.request),
          intent.request.roomId,
        ),
      );
    case "decideRoomMembership":
      return Effect.succeed(
        intentPlan(
          hqRegistryDecideRoomMembershipWithEvent(
            registry,
            intent.requestId,
            intent.state,
            intent.at,
          ),
          registry.membershipRequests.find((request) => request.id === intent.requestId)?.roomId ??
            "",
        ),
      );
    case "setJoinPolicy":
      return Effect.succeed(intentPlan({ ...registry, joinPolicy: intent.policy }, ""));
    case "setWhitelist":
      return Effect.succeed(intentPlan({ ...registry, whitelist: [...intent.keys] }, ""));
    case "resetRegistry":
      // Mirrors the settings panel's "Reset": the saved contacts and rooms are cleared
      // wholesale so HQ falls back to the built-in directory on the next read. The write
      // revision is carried over so the bump in the write path stays monotonic (R11).
      return Effect.succeed(
        intentPlan(
          {
            agents: [],
            rooms: [],
            membershipRequests: [],
            tasks: [],
            contexts: [],
            internalMessages: [],
            events: [],
            observations: [],
            ...(registry.revision === undefined ? {} : { revision: registry.revision }),
          },
          "",
        ),
      );
  }
};

/** Submit one intent through the single locked write path. */
export const submitHqRegistryIntent = (intent: HqRegistryIntent) =>
  persistRegistryChange((registry) => applyIntent(registry, intent));

/**
 * Lightweight read mark: merge readMarks[roomId] latest-wins by `at` inside the lock. Returns only
 * {accepted, revision} — never the whole registry — so a read mark cannot clobber concurrent intent
 * writes, and the client can still advance its acked write revision.
 */
export const markHqRegistryRead = (input: HqMarkReadInput) =>
  persistRegistryChange((registry) =>
    Effect.succeed({
      persist: true,
      registry: hqRegistryMarkReadAt(registry, input.roomId, input.messageId, input.at),
      roomId: input.roomId,
      rows: [],
      finish: (persisted: HqRegistry): Effect.Effect<HqMarkReadResult> =>
        Effect.succeed({ accepted: true, revision: persisted.revision ?? 0 }),
    }),
  );

/**
 * R11 version-skew guard for the legacy whole-registry commit path (generic settings patch). The
 * commit is funneled through the same locked write path; once the intent path is live (revision > 0)
 * a snapshot carrying an older revision is rejected so it cannot clobber concurrent intent writes.
 * A fresh snapshot (revision >= current) replaces the registry atomically under the lock.
 */
export const commitWholeRegistry = (incoming: HqRegistry) =>
  persistRegistryChange((registry) => {
    const currentRevision = registry.revision ?? 0;
    const incomingRevision = incoming.revision ?? 0;
    if (currentRevision > 0 && incomingRevision < currentRevision) {
      return Effect.fail(invalidRequest("stale HQ registry commit; refresh and retry"));
    }
    return Effect.succeed({
      persist: true,
      registry: incoming,
      roomId: "",
      rows: [],
      finish: () => Effect.void,
    });
  });

/**
 * The transforms below mirror `apps/web/src/hq/registry.ts` (same shapes, case for case); the web
 * UI applies them optimistically before these results land, so optimistic view and server truth
 * agree on every intent. Parity is pinned by tests on both sides.
 */
function hqRemoveRoom(registry: HqRegistry, id: string): HqRegistry {
  return {
    ...registry,
    rooms: registry.rooms.filter((room) => room.id !== id),
    tasks: registry.tasks.filter((task) => task.roomId !== id),
    contexts: registry.contexts.map((context) => {
      if (context.roomId !== id) return context;
      const { roomId: _dropped, ...rest } = context;
      return rest;
    }),
    membershipRequests: registry.membershipRequests.filter((request) => request.roomId !== id),
    events: registry.events.filter((event) => event.roomId !== id),
  };
}

/** Room ids below `id` in the room tree; guards `setRoomParent` against cycles. */
function hqRoomDescendantIds(rooms: HqRegistry["rooms"], id: string): ReadonlySet<string> {
  const out = new Set<string>();
  const frontier = [id];
  while (frontier.length > 0) {
    const current = frontier.pop() as string;
    for (const room of rooms) {
      if (room.parentRoomId === current && !out.has(room.id)) {
        out.add(room.id);
        frontier.push(room.id);
      }
    }
  }
  return out;
}

function hqSetRoomParent(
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
      if (parentRoomId === null) {
        if (room.parentRoomId === undefined) return room;
        const { parentRoomId: _dropped, ...rest } = room;
        return rest;
      }
      return { ...room, parentRoomId };
    }),
  };
}

/** A group room's session thread is disposable; a direct room's thread is its contact's seat. */
function hqRestartRoomSession(registry: HqRegistry, roomId: string): HqRegistry {
  const target = registry.rooms.find((room) => room.id === roomId);
  if (target === undefined || target.kind === "direct") return registry;
  return {
    ...registry,
    rooms: registry.rooms.map((room) =>
      room.id === roomId
        ? { ...room, threadId: ThreadId.make(`mcp:${NodeCrypto.randomUUID()}`) }
        : room,
    ),
  };
}

function hqUpsertContext(
  registry: HqRegistry,
  context: HqRegistry["contexts"][number],
): HqRegistry {
  const exists = registry.contexts.some((current) => current.id === context.id);
  return {
    ...registry,
    contexts: exists
      ? registry.contexts.map((current) => (current.id === context.id ? context : current))
      : [...registry.contexts, context],
  };
}

function hqRemoveContext(registry: HqRegistry, id: string): HqRegistry {
  return {
    ...registry,
    contexts: registry.contexts.filter((context) => context.id !== id),
    // Traffic to or from a removed instance has no living endpoint left.
    internalMessages: registry.internalMessages.filter(
      (message) => message.fromContextId !== id && message.toContextId !== id,
    ),
  };
}

function hqSetContextStatus(
  registry: HqRegistry,
  id: string,
  status: HqRegistry["contexts"][number]["status"],
): HqRegistry {
  return {
    ...registry,
    contexts: registry.contexts.map((context) =>
      context.id === id ? { ...context, status } : context,
    ),
  };
}

/** Forget one identity's whole internal bus (e.g. after a hand-off or drain). */
function hqClearInternalMessages(registry: HqRegistry, agentKey: string): HqRegistry {
  return {
    ...registry,
    internalMessages: registry.internalMessages.filter((message) => message.agentKey !== agentKey),
  };
}

function hqRemoveTask(registry: HqRegistry, id: string): HqRegistry {
  return { ...registry, tasks: registry.tasks.filter((task) => task.id !== id) };
}
