import {
  HQ_TASK_TRANSITIONS,
  hqRegistryAddAgent,
  hqRegistryMarkReadAt,
  hqRegistryRemoveAgent,
  hqRegistryRetractAction,
  hqRegistrySetTaskStatus,
  hqRegistryUpsertAgent,
  hqRegistryUpsertRoom,
  hqRegistryUpsertTask,
  type HqMarkReadInput,
  type HqMarkReadResult,
  type HqMessageSetting,
  type HqRegistry,
  type HqRegistryIntent,
  type HqRegistryIntentResult,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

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
  }
};

/** Submit one intent through the single locked write path. */
export const submitHqRegistryIntent = (intent: HqRegistryIntent) =>
  persistRegistryChange((registry) => applyIntent(registry, intent));

/**
 * Lightweight read mark: merge readMarks[roomId] latest-wins by `at` inside the lock. Returns only
 * {accepted} — never the whole registry — so a read mark cannot clobber concurrent intent writes.
 */
export const markHqRegistryRead = (input: HqMarkReadInput) =>
  persistRegistryChange((registry) =>
    Effect.succeed({
      persist: true,
      registry: hqRegistryMarkReadAt(registry, input.roomId, input.messageId, input.at),
      roomId: input.roomId,
      rows: [],
      finish: (): Effect.Effect<HqMarkReadResult> => Effect.succeed({ accepted: true }),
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
