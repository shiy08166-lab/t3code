import {
  HQ_MUTE_WINDOW_MS,
  hqRegistryAppendMessage,
  hqRegistrySetTaskStatus,
  hqRoomMutedAgentKeys,
  type HqMessageSetting,
  type HqRegistry,
  type HqTaskStatus,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2TurnItem,
  type ThreadId,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as KeyedLock from "@t3tools/shared/KeyedLock";

import * as ServerConfig from "../../../config.ts";
import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import { forkParked } from "../../../serverActivation.ts";
import * as Settings from "../../../serverSettings.ts";
import { persistRegistryChange } from "./registryWrite.ts";

/**
 * Step 10 one-way mirror bridge (C1+C7+M6): it mirrors agent-thread activity into HQ room
 * streams as agentKey-signed rows and never writes back into the child thread. Every mirror
 * write goes through the locked HQ registry write path (KD7), so it serializes against client
 * intents and shares the archive cap ride-along.
 */

interface MirrorParticipant {
  readonly roomId: string;
  readonly agentKey: string;
  readonly taskId?: string;
}

/** Row ids are deterministic, so repeated events merge into one row instead of stacking. */
const MIRROR_ROW_PREFIX = "hq-mirror:";

const MIRROR_BODY_LIMIT = 400;

const truncate = (text: string, limit = MIRROR_BODY_LIMIT): string => {
  const trimmed = text.trim();
  return trimmed.length > limit ? `${trimmed.slice(0, limit)}…` : trimmed;
};

/**
 * Domain-event timestamps are `DateTime.Utc`, but hand-built events (and provider replays) may
 * still carry plain ISO strings; both normalize to epoch ms, falling back to `nowMs`.
 */
const dateMs = (at: DateTime.Utc | string, fallback: number): number => {
  if (typeof at === "string") {
    const parsed = Date.parse(at);
    return Number.isFinite(parsed) ? parsed : fallback;
  }
  return DateTime.toEpochMillis(at);
};

const signedCounts = (additions: number | undefined, deletions: number | undefined): string =>
  additions === undefined && deletions === undefined
    ? ""
    : ` (+${additions ?? 0} -${deletions ?? 0})`;

/** Compact body for a finished tool item; null for item kinds the mirror does not surface. */
const activityCardBody = (item: OrchestrationV2TurnItem): string | null => {
  switch (item.type) {
    case "file_change":
      return `file: ${item.fileName}${signedCounts(item.additions, item.deletions)}`;
    case "command_execution":
      return `command: ${truncate(item.input, 200)}${
        item.exitCode === undefined ? "" : ` (exit ${item.exitCode})`
      }${item.outputIndicatesFailure === true ? " (failed)" : ""}`;
    case "file_search":
      return `search: ${truncate(item.pattern ?? "", 160)}`;
    case "web_search":
      return `web: ${truncate((item.patterns ?? []).join(", "), 160)}`;
    case "todo_list":
      return `plan: ${item.steps.length} steps${item.explanation === undefined ? "" : ` (${truncate(item.explanation, 200)})`}`;
    default:
      return null;
  }
};

const TERMINAL_ITEM_STATUS = new Set(["completed", "failed", "cancelled", "interrupted"]);

const mirrorRow = (
  row: Pick<HqMessageSetting, "id" | "roomId" | "kind" | "body" | "createdAt" | "attention">,
  participant: MirrorParticipant,
  threadId: ThreadId,
): HqMessageSetting => ({
  ...row,
  authorKey: participant.agentKey,
  authorThreadId: String(threadId),
  mentions: [],
  delivery: "sent",
});

type MirrorDraft =
  | { readonly type: "append"; readonly row: HqMessageSetting }
  | { readonly type: "upsert"; readonly row: HqMessageSetting }
  | {
      readonly type: "task";
      readonly taskId: string;
      readonly status: HqTaskStatus;
      readonly resultRef: string;
      readonly at: number;
      readonly row: HqMessageSetting;
    };

/** KD2 event mapping; unknown or out-of-scope events return null and cost nothing. */
const mirrorDraftFor = (
  event: OrchestrationV2DomainEvent,
  participant: MirrorParticipant,
  threadId: ThreadId,
  nowMs: number,
): MirrorDraft | null => {
  switch (event.type) {
    case "message.updated": {
      const message = event.payload;
      if (message.role !== "assistant" || message.streaming || message.text.trim() === "") {
        return null;
      }
      return {
        type: "append",
        row: mirrorRow(
          {
            id: `${MIRROR_ROW_PREFIX}msg:${String(threadId)}:${message.id}`,
            roomId: participant.roomId,
            kind: "text",
            body: truncate(message.text),
            createdAt: dateMs(message.updatedAt, nowMs),
            attention: false,
          },
          participant,
          threadId,
        ),
      };
    }
    case "turn-item.updated": {
      const item = event.payload;
      if (!TERMINAL_ITEM_STATUS.has(item.status)) return null;
      const body = activityCardBody(item);
      if (body === null) return null;
      return {
        type: "upsert",
        row: mirrorRow(
          {
            id: `${MIRROR_ROW_PREFIX}item:${String(threadId)}:${item.id}`,
            roomId: participant.roomId,
            kind: "activity",
            body,
            createdAt: dateMs(item.completedAt ?? item.updatedAt, nowMs),
            attention: false,
          },
          participant,
          threadId,
        ),
      };
    }
    case "run.updated": {
      const run = event.payload;
      if (
        participant.taskId === undefined ||
        (run.status !== "completed" && run.status !== "failed")
      ) {
        return null;
      }
      return {
        type: "task",
        taskId: participant.taskId,
        status: run.status === "completed" ? "done" : "failed",
        resultRef: `run:${run.id}`,
        at: nowMs,
        row: mirrorRow(
          {
            id: `${MIRROR_ROW_PREFIX}run:${String(threadId)}:${run.id}:${run.status}`,
            roomId: participant.roomId,
            kind: "task",
            body: `run ${run.status}`,
            createdAt: nowMs,
            attention: run.status === "failed",
          },
          participant,
          threadId,
        ),
      };
    }
    case "runtime-request.updated": {
      const request = event.payload;
      const pending = request.status === "pending";
      return {
        type: "upsert",
        row: mirrorRow(
          {
            id: `${MIRROR_ROW_PREFIX}approval:${String(threadId)}:${request.id}`,
            roomId: participant.roomId,
            kind: "activity",
            body: `waiting approval: ${request.kind}${pending ? "" : ` (${request.status})`}`,
            createdAt: dateMs(request.createdAt, nowMs),
            attention: pending,
          },
          participant,
          threadId,
        ),
      };
    }
    case "provider-session.detached": {
      const detached = event.payload;
      return {
        type: "upsert",
        row: mirrorRow(
          {
            id: `${MIRROR_ROW_PREFIX}detached:${String(threadId)}:${detached.providerSessionId}`,
            roomId: participant.roomId,
            kind: "system",
            body: `session detached${detached.reason === undefined ? "" : `: ${truncate(detached.reason, 160)}`}`,
            createdAt: dateMs(detached.detachedAt, nowMs),
            attention: false,
          },
          participant,
          threadId,
        ),
      };
    }
    default:
      return null;
  }
};

const upsertMirrorRow = (
  registry: HqRegistry,
  row: HqMessageSetting,
): { registry: HqRegistry; changed: boolean } => {
  const existing = registry.messages?.find((candidate) => candidate.id === row.id);
  if (existing !== undefined) {
    if (existing.body === row.body && existing.attention === row.attention) {
      return { registry, changed: false };
    }
    return {
      registry: {
        ...registry,
        messages: registry.messages!.map((candidate) =>
          candidate.id === row.id
            ? { ...candidate, body: row.body, attention: row.attention }
            : candidate,
        ),
      },
      changed: true,
    };
  }
  const appended = hqRegistryAppendMessage(registry, row);
  return appended === registry
    ? { registry, changed: false }
    : { registry: appended, changed: true };
};

const applyMirrorDraft = (
  registry: HqRegistry,
  draft: MirrorDraft,
  muted: ReadonlySet<string>,
  nowMs: number,
): { registry: HqRegistry; changed: boolean } => {
  // AC-20: while the signing agent is muted, fold its activity into one per-window card.
  if (muted.has(draft.row.authorKey)) {
    const window = Math.floor(nowMs / HQ_MUTE_WINDOW_MS);
    return upsertMirrorRow(registry, {
      ...draft.row,
      id: `${MIRROR_ROW_PREFIX}muted:${draft.row.roomId}:${draft.row.authorKey}:${window}`,
      kind: "activity",
      body: `muted: ${draft.row.authorKey} activity folded`,
      attention: false,
    });
  }
  if (draft.type === "append") {
    const appended = hqRegistryAppendMessage(registry, draft.row);
    return appended === registry
      ? { registry, changed: false }
      : { registry: appended, changed: true };
  }
  if (draft.type === "task") {
    const updated = hqRegistrySetTaskStatus(registry, draft.taskId, draft.status, {
      resultRef: draft.resultRef,
      at: draft.at,
    });
    if (updated === registry) return { registry, changed: false };
    const task = registry.tasks.find((candidate) => candidate.id === draft.taskId);
    return upsertMirrorRow(updated, {
      ...draft.row,
      body: `task ${task?.title ?? draft.taskId}: ${draft.status}`,
    });
  }
  return upsertMirrorRow(registry, draft.row);
};

/** contexts are the HQ-known agent threads; a linked task overrides the context's room and task. */
const buildParticipantIndex = (registry: HqRegistry): Map<string, MirrorParticipant> => {
  const index = new Map<string, MirrorParticipant>();
  for (const context of registry.contexts) {
    const task = [...registry.tasks]
      .toReversed()
      .find((candidate) => candidate.parentContextId === context.id);
    const roomId = task?.roomId ?? context.roomId;
    if (roomId === undefined) continue;
    index.set(String(context.threadId), {
      roomId,
      agentKey: task?.agentKey ?? context.agentKey,
      ...(task === undefined ? {} : { taskId: task.id }),
    });
  }
  return index;
};

export class HqMirrorBridge extends Context.Service<
  HqMirrorBridge,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly handle: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
  }
>()("t3/mcp/toolkits/hq/HqMirrorBridge") {}

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const settings = yield* Settings.ServerSettingsService;
  const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
  const serverConfig = yield* ServerConfig.ServerConfig;

  const participants = new Map<string, MirrorParticipant>();

  const rebuildIndex = settings.getSettings.pipe(
    Effect.map((stored) => buildParticipantIndex(stored.hqRegistry)),
    Effect.catchCause((cause) =>
      Effect.logWarning("hq mirror bridge participant index rebuild failed", { cause }).pipe(
        Effect.as(null),
      ),
    ),
    Effect.map((index) => {
      participants.clear();
      if (index !== null) for (const [threadId, entry] of index) participants.set(threadId, entry);
    }),
  );

  const writeMirrorDraft = (draft: MirrorDraft, participant: MirrorParticipant, nowMs: number) =>
    persistRegistryChange((registry) =>
      Effect.sync(() => {
        const muted = hqRoomMutedAgentKeys(registry.messages, participant.roomId, nowMs);
        const applied = applyMirrorDraft(registry, draft, muted, nowMs);
        return {
          persist: applied.changed,
          registry: applied.registry,
          roomId: participant.roomId,
          rows: [],
          finish: () => Effect.void,
        };
      }),
    ).pipe(
      Effect.provideService(Settings.ServerSettingsService, settings),
      Effect.provideService(ThreadCommandExecutor.ThreadCommandExecutor, executor),
      Effect.provideService(ServerConfig.ServerConfig, serverConfig),
    );

  const handle: HqMirrorBridge["Service"]["handle"] = Effect.fnUntraced(function* (event) {
    const participant = participants.get(String(event.threadId));
    if (participant === undefined) return;
    const nowMs = yield* Clock.currentTimeMillis;
    const draft = mirrorDraftFor(event, participant, event.threadId, nowMs);
    if (draft === null) return;
    yield* writeMirrorDraft(draft, participant, nowMs).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("hq mirror bridge write failed", {
          threadId: event.threadId,
          roomId: participant.roomId,
          cause,
        }),
      ),
    );
  });

  const start: HqMirrorBridge["Service"]["start"] = Effect.fn("HqMirrorBridge.start")(function* () {
    yield* rebuildIndex;
    // Same-room mirror writes serialize behind the room key; different rooms stay parallel.
    const roomWrites = yield* KeyedLock.makeRunner<string>();
    yield* forkParked(
      Stream.runForEach(settings.streamChanges, () => rebuildIndex).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("hq mirror bridge settings stream failed", { cause }),
        ),
      ),
    );
    yield* forkParked(
      Stream.runForEach(engine.streamDomainEvents, (event) => {
        const roomId = participants.get(String(event.threadId))?.roomId;
        return roomId === undefined ? Effect.void : roomWrites.run(roomId, handle(event));
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("hq mirror bridge event stream failed", { cause }),
        ),
      ),
    );
  });

  return { start, handle } satisfies HqMirrorBridge["Service"];
});

export const layer = Layer.effect(HqMirrorBridge, make);
