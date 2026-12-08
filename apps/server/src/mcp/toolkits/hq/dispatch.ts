import {
  hqRegistrySetTaskStatus,
  hqRegistryUpsertTask,
  isProviderAvailable,
  OrchestratorMcpFailure,
  CommandId,
  MessageId,
  ThreadId,
  type HqAgentSetting,
  type HqMessageSetting,
  type HqRegistry,
  type HqTaskSetting,
  type ProjectId,
  type ProviderInstanceId,
  type RunId,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ServerConfig from "../../../config.ts";
import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as ProviderAdapterRegistry from "../../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadLaunchService from "../../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as Settings from "../../../serverSettings.ts";
import {
  resolveDispatchTarget,
  type HqDispatchInstance,
  type HqDispatchOptions,
} from "./capabilities.ts";
import { invalidRequest, persistRegistryChange, type HqRegistryChange } from "./registryWrite.ts";

/**
 * HQ headless dispatch (Step 8/KD3): resolve C5 → guard base ref → worktree thread.create +
 * prepareRun → locked running. Child is system/server, no seatThreadId, no HQ MCP credentials
 * (R6/AC-17): inbound only the scoped prompt, outbound only the mirror bridge.
 */

export interface HqDispatchInput {
  readonly registry: HqRegistry;
  readonly task: HqTaskSetting;
  readonly agent: HqAgentSetting;
  /** The full scoped prompt — task description plus selected context, never unrelated room history (AC-16). */
  readonly prompt: string;
  readonly projectId: ProjectId;
  readonly baseRef?: string;
  readonly capability?: string;
}

export interface HqDispatchResult {
  readonly childThreadId: ThreadId;
  readonly runId: RunId;
  readonly worktreePath: string | null;
  readonly branch: string | null;
}

export interface HqDispatchServiceShape {
  readonly dispatchTask: (
    input: HqDispatchInput,
  ) => Effect.Effect<HqDispatchResult, OrchestratorMcpFailure>;
}

export class HqDispatchService extends Context.Service<HqDispatchService, HqDispatchServiceShape>()(
  "t3/mcp/toolkits/hq/dispatch/HqDispatchService",
) {}

/**
 * M1 health pre-filter: capabilities.ts only checks `enabled`, so an enabled-but-unauthenticated
 * (or unavailable / not-installed / errored) instance would resolve ok. Mirror providerConstraints
 * (OrchestratorMcpService.ts:421-446) here before resolution. Disabled instances are kept (enabled
 * false) so the resolver can still name a provider_disabled refusal rather than a silent miss.
 */
const isDispatchHealthy = (provider: ServerProvider): boolean => {
  if (!isProviderAvailable(provider)) return false;
  if (!provider.enabled) return true;
  return (
    provider.installed &&
    provider.status !== "error" &&
    provider.status !== "disabled" &&
    provider.auth.status !== "unauthenticated"
  );
};

const toDispatchInstance = (provider: ServerProvider): HqDispatchInstance => ({
  instanceId: provider.instanceId,
  driver: provider.driver,
  enabled: provider.enabled,
  models: provider.models,
});

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const launch = yield* ThreadLaunchService.ThreadLaunchService;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const adapters = yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2;
  const projects = yield* ProjectService.ProjectService;
  const settings = yield* Settings.ServerSettingsService;
  const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
  const config = yield* ServerConfig.ServerConfig;
  const clock = yield* Clock.Clock;

  /** persistRegistryChange resolves Settings/Executor/Config from context; feed the captured ones. */
  const persist = <A>(
    change: (registry: HqRegistry) => Effect.Effect<HqRegistryChange<A>, never, never>,
  ): Effect.Effect<A, OrchestratorMcpFailure> =>
    persistRegistryChange(change).pipe(
      Effect.provideService(Settings.ServerSettingsService, settings),
      Effect.provideService(ThreadCommandExecutor.ThreadCommandExecutor, executor),
      Effect.provideService(ServerConfig.ServerConfig, config),
    );

  const dispatchTask = Effect.fn("HqDispatchService.dispatchTask")(function* (
    input: HqDispatchInput,
  ) {
    const projectOption = yield* projects
      .getById(input.projectId)
      .pipe(
        Effect.mapError((error) =>
          invalidRequest(`HQ dispatch: unable to read project (${errorMessage(error)}).`),
        ),
      );
    if (Option.isNone(projectOption)) {
      return yield* invalidRequest(`HQ dispatch: unknown project ${String(input.projectId)}.`);
    }
    const project = projectOption.value;

    // Deterministic ids keyed by task.id: a replayed dispatch reuses the same child (AC-03).
    const childThreadId = ThreadId.make(`server:hq-dispatch:${input.task.id}`);
    const commandId = CommandId.make(`server:hq-dispatch:${input.task.id}`);

    const escalateRow = (id: string, body: string, now: number): HqMessageSetting => ({
      id,
      roomId: input.task.roomId,
      authorKey: "system",
      kind: "system",
      body,
      mentions: [],
      createdAt: now,
      delivery: "sent",
      attention: true,
      action: "escalate",
      targetKey: input.agent.key,
    });

    /** Pre-spawn refusal: never silent — write a visible escalation row, leave the task as-is. */
    const recordPreSpawnFailure = (reason: string): Effect.Effect<void, OrchestratorMcpFailure> =>
      persist<void>((registry) =>
        Effect.gen(function* () {
          const now = yield* clock.currentTimeMillis;
          return {
            persist: true,
            registry,
            roomId: input.task.roomId,
            rows: [escalateRow(`dispatch-refused-${input.task.id}`, reason, now)],
            finish: () => Effect.void,
          };
        }),
      );

    /** Post-spawn failure (R3): the child exists, so running → failed + resultRef + escalation. */
    const recordPostSpawnFailure = (reason: string): Effect.Effect<void, OrchestratorMcpFailure> =>
      persist<void>((registry) =>
        Effect.gen(function* () {
          const now = yield* clock.currentTimeMillis;
          const current = registry.tasks.find((t) => t.id === input.task.id) ?? input.task;
          let next = registry;
          if (current.status === "proposed") {
            next = hqRegistrySetTaskStatus(next, current.id, "approved", { at: now });
          }
          if (current.status !== "running") {
            next = hqRegistrySetTaskStatus(next, current.id, "running", {
              providerRef: String(childThreadId),
              at: now,
            });
          }
          next = hqRegistrySetTaskStatus(next, current.id, "failed", {
            resultRef: String(childThreadId),
            at: now,
          });
          return {
            persist: true,
            registry: next,
            roomId: input.task.roomId,
            rows: [escalateRow(`dispatch-escalate-${input.task.id}`, reason, now)],
            finish: () => Effect.void,
          };
        }),
      );

    // Idempotent replay: a receipt means the child was already spawned — never double-spawn.
    if (yield* threads.hasReceipt(commandId)) {
      const projection = yield* threads
        .getThreadProjection(childThreadId)
        .pipe(
          Effect.mapError(() =>
            invalidRequest("HQ dispatch replay: child thread projection unreadable."),
          ),
        );
      const run = projection.runs[0];
      if (run === undefined) {
        return yield* invalidRequest("HQ dispatch replay: no durable run for the child thread.");
      }
      return {
        childThreadId,
        runId: run.id,
        worktreePath: projection.thread.worktreePath,
        branch: projection.thread.branch,
      };
    }

    // C5 resolution over healthy, orchestration-capable, project-enabled instances (M1).
    const live = yield* providers.getProviders;
    const capableIds = new Set(yield* adapters.list());
    const instances = live.filter(isDispatchHealthy).map(toDispatchInstance);
    const enablement = new Map<ProviderInstanceId, boolean>();
    for (const instance of instances) {
      enablement.set(
        instance.instanceId,
        yield* threads.isProviderInstanceEnabledForProject({
          projectId: input.projectId,
          instanceId: instance.instanceId,
        }),
      );
    }
    const options: HqDispatchOptions = {
      roomId: input.task.roomId,
      ...(input.capability !== undefined ? { capability: input.capability } : {}),
      orchestrationCapableInstanceIds: capableIds,
      isInstanceEnabledForProject: (id) => enablement.get(id) ?? true,
    };
    let resolution = resolveDispatchTarget(input.agent, instances, options);
    // Background agents miss foreground-only health probes: re-probe once before refusing.
    if (!resolution.ok && resolution.code === "no_capable_provider" && instances.length > 0) {
      const refreshed = yield* providers.refreshInstance(instances[0]!.instanceId);
      resolution = resolveDispatchTarget(
        input.agent,
        refreshed.filter(isDispatchHealthy).map(toDispatchInstance),
        options,
      );
    }
    if (!resolution.ok) {
      const reason = `HQ dispatch refused for ${input.agent.name}: ${resolution.message}`;
      yield* recordPreSpawnFailure(reason);
      return yield* invalidRequest(reason);
    }
    const resolved = resolution;

    // Cross-repo base-ref guard: resolve in the project checkout (delegateTask:2745-2754 pattern).
    const base = yield* git
      .resolveCommit({ cwd: project.workspaceRoot, revision: input.baseRef ?? "HEAD" })
      .pipe(
        Effect.catch((error) =>
          Effect.gen(function* () {
            const reason = `HQ dispatch: unable to resolve base ref ${input.baseRef ?? "HEAD"} in the project checkout (${errorMessage(error)}); refusing cross-repo dispatch.`;
            yield* recordPreSpawnFailure(reason);
            return yield* invalidRequest(reason);
          }),
        ),
      );

    // Spawn the dedicated child: system/server, worktree, NO seatThreadId, NO HQ MCP credentials.
    const messageId = MessageId.make(`server:hq-dispatch-msg:${input.task.id}`);
    const created = yield* threads
      .dispatch({
        type: "thread.create",
        createdBy: "system",
        creationSource: "server",
        commandId,
        threadId: childThreadId,
        projectId: input.projectId,
        title: input.task.title,
        modelSelection: resolved.modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        initialMessage: {
          messageId,
          text: input.prompt,
          attachments: [],
          workspaceStrategy: {
            type: "worktree",
            baseRef: base.commitSha,
            startFromOrigin: false,
          },
        },
      })
      .pipe(
        Effect.catch((error) =>
          Effect.gen(function* () {
            const reason = `HQ dispatch: child thread creation failed (${errorMessage(error)}).`;
            yield* recordPreSpawnFailure(reason);
            return yield* invalidRequest(reason);
          }),
        ),
      );

    const runCreated = created.storedEvents.find((stored) => stored.event.type === "run.created");
    if (runCreated === undefined || runCreated.event.type !== "run.created") {
      const reason = "HQ dispatch: child thread created without a durable run.";
      yield* recordPostSpawnFailure(reason);
      return yield* invalidRequest(reason);
    }
    const runPayload = runCreated.event.payload;
    const runId = runPayload.id;

    // Workspace preparation + projection read; a failure here lands failed + resultRef (R3).
    const prepared = yield* Effect.gen(function* () {
      if (runPayload.workspacePreparation !== undefined) {
        yield* launch.prepareRun({ commandId, threadId: childThreadId, runId });
      }
      const projection = yield* threads.getThreadProjection(childThreadId);
      return {
        branch: projection.thread.branch,
        worktreePath: projection.thread.worktreePath,
      };
    }).pipe(
      Effect.catch((error) =>
        Effect.gen(function* () {
          const reason = `HQ dispatch: workspace preparation failed (${errorMessage(error)}).`;
          yield* recordPostSpawnFailure(reason);
          return yield* invalidRequest(reason);
        }),
      ),
    );

    // Single locked write (C3/KD7): auto-approve proposed → running { providerRef }, attach the
    // worktree refs, and persist the full scoped prompt + capability reason + fallback note.
    return yield* persist<HqDispatchResult>((registry) =>
      Effect.gen(function* () {
        const now = yield* clock.currentTimeMillis;
        const current = registry.tasks.find((t) => t.id === input.task.id) ?? input.task;
        let next = registry;
        if (current.status === "proposed") {
          next = hqRegistrySetTaskStatus(next, current.id, "approved", { at: now });
        }
        next = hqRegistrySetTaskStatus(next, current.id, "running", {
          providerRef: String(childThreadId),
          at: now,
        });
        const running = next.tasks.find((t) => t.id === current.id);
        if (running !== undefined) {
          next = hqRegistryUpsertTask(next, {
            ...running,
            ...(prepared.branch !== null ? { branch: prepared.branch } : {}),
            ...(prepared.worktreePath !== null ? { worktreePath: prepared.worktreePath } : {}),
          });
        }

        // AC-04/08/27 "one scoop visible": the dispatch audit row carries the FULL scoped prompt.
        const dispatchRow: HqMessageSetting = {
          id: `dispatch-${input.task.id}`,
          roomId: input.task.roomId,
          authorKey: "system",
          kind: "system",
          body:
            `Dispatched "${input.task.title}" to ${input.agent.name} on ` +
            `${resolved.modelSelection.instanceId}/${resolved.modelSelection.model}. ${resolved.reason}\n\n` +
            `Scoped prompt:\n${input.prompt}`,
          mentions: [],
          createdAt: now,
          delivery: "sent",
          attention: false,
          action: "assign",
          targetKey: input.agent.key,
        };
        // L1: key the fallback audit by task.id so a later distinct fallback is not deduped.
        // L2: stamp roomId + createdAt (capabilities leaves them "" / 0, schema-invalid until now).
        const rows: ReadonlyArray<HqMessageSetting> =
          resolved.audit === undefined
            ? [dispatchRow]
            : [
                dispatchRow,
                {
                  ...resolved.audit,
                  id: `${resolved.audit.id}-${input.task.id}`,
                  roomId: input.task.roomId,
                  createdAt: now,
                },
              ];

        return {
          persist: true,
          registry: next,
          roomId: input.task.roomId,
          rows,
          finish: () =>
            Effect.succeed({
              childThreadId,
              runId,
              worktreePath: prepared.worktreePath,
              branch: prepared.branch,
            }),
        };
      }),
    );
  });

  return { dispatchTask };
});

export const layer = Layer.effect(HqDispatchService, make);
