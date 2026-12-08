import {
  hqRegistryAppendMessage,
  OrchestratorMcpFailure,
  type HqMessageSetting,
  type HqRegistry,
  type HqTaskSetting,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as ServerConfig from "../../../config.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as Settings from "../../../serverSettings.ts";
import { unavailable } from "../../threadAccess.ts";
import { archiveBeyondCap } from "./messageArchive.ts";

/**
 * The single HQ registry write path (KD7): handlers and reactors both persist here, so appends,
 * cap-archiving and the settings write happen in one place under one shared lock. Pure Effect —
 * it resolves Settings, ThreadCommandExecutor and ServerConfig from context and never touches
 * McpInvocationContext, so a reactor with no calling thread can use it unchanged.
 */

export const settingsError = (): OrchestratorMcpFailure => unavailable();

export const invalidRequest = (message: string): OrchestratorMcpFailure =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

/**
 * Every HQ write reads, mutates and persists the whole registry. They must serialize against
 * EACH OTHER (not just per seat), or two seats posting concurrently both read the same snapshot
 * and the last write drops the earlier post. One shared lock key makes the read-modify-write atomic.
 */
const HQ_REGISTRY_LOCK = "hq-registry" as ThreadId;

type ServerSettingsService = typeof Settings.ServerSettingsService.Service;

export const readRegistry = (settings: ServerSettingsService) =>
  settings.getSettings.pipe(
    Effect.map((stored) => stored.hqRegistry),
    Effect.catchTags({ ServerSettingsError: () => Effect.fail(settingsError()) }),
  );

/** Clamp a retry count to a positive integer; a non-finite value falls back to the first attempt. */
const positiveIntAttempt = (attempt: number): number =>
  Number.isFinite(attempt) ? Math.max(1, Math.floor(attempt)) : 1;

/**
 * The contract's `attempt` is a bare Number, so a bad upstream row can carry 0, a negative or a
 * fraction. Every persisted task attempt is normalized to a positive integer here — the single
 * write path — so the retry count the moderator reads back is always real. An omitted attempt
 * stays omitted (it means the first attempt); only a present-but-invalid value is clamped.
 */
export const normalizeRegistryAttempts = (registry: HqRegistry): HqRegistry => ({
  ...registry,
  tasks: registry.tasks.map((task) =>
    task.attempt === undefined ? task : { ...task, attempt: positiveIntAttempt(task.attempt) },
  ),
});

/**
 * Real retry count: the retryOf lineage length is the floor (no retryOf = 1, child = 2, ...).
 * A persisted positive-integer attempt may raise it but never lower it, so a stale attempt=1 on
 * a retry child cannot bypass the retry cap. Dangling links and cycles stop the walk.
 */
export const hqTaskAttemptCount = (registry: HqRegistry, task: HqTaskSetting): number => {
  let count = 1;
  let current = task;
  const seen = new Set<string>([current.id]);
  while (current.retryOf !== undefined) {
    const parent = registry.tasks.find((candidate) => candidate.id === current.retryOf);
    if (parent === undefined || seen.has(parent.id)) break;
    seen.add(parent.id);
    count += 1;
    current = parent;
  }
  const persisted = task.attempt;
  return persisted !== undefined && Number.isInteger(persisted) && persisted >= 1
    ? Math.max(count, persisted)
    : count;
};

/**
 * Plan shape every caller returns: `persist:false` skips the write, `finish` maps the registry to the
 * result. The concrete success type is `unknown` here so a handler's multi-branch generator infers its
 * full union; the caller's own result type is recovered below via `ChangeResult`.
 */
interface HqRegistryChangeBase {
  readonly persist: boolean;
  readonly registry: HqRegistry;
  readonly roomId: string;
  readonly rows: ReadonlyArray<HqMessageSetting>;
  readonly finish: (persisted: HqRegistry) => Effect.Effect<unknown, OrchestratorMcpFailure>;
}

export interface HqRegistryChange<A> extends HqRegistryChangeBase {
  readonly finish: (persisted: HqRegistry) => Effect.Effect<A, OrchestratorMcpFailure>;
}

/** What a plan (or union of plans) succeeds with: the success type of its `finish`. */
type ChangeResult<P> = P extends {
  readonly finish: (persisted: HqRegistry) => Effect.Effect<infer A, OrchestratorMcpFailure>;
}
  ? A
  : never;

/**
 * Read-modify-write the registry atomically: read INSIDE the shared lock, run `change`, append rows,
 * archive past the cap, normalize attempts, write, then `finish`. The lock is owned here — KeyedLock
 * is not reentrant, so callers must NOT wrap this in another withLock(HQ_REGISTRY_LOCK).
 */
export const persistRegistryChange: <
  C extends (registry: HqRegistry) => Effect.Effect<HqRegistryChangeBase, any, any>,
>(
  change: C,
) => Effect.Effect<
  ChangeResult<Effect.Success<ReturnType<C>>>,
  Effect.Error<ReturnType<C>> | OrchestratorMcpFailure,
  | Effect.Services<ReturnType<C>>
  | Settings.ServerSettingsService
  | ThreadCommandExecutor.ThreadCommandExecutor
  | ServerConfig.ServerConfig
> = Effect.fn("HqRegistry.persistRegistryChange")(function* <
  C extends (registry: HqRegistry) => Effect.Effect<HqRegistryChangeBase, any, any>,
>(change: C) {
  const settings = yield* Settings.ServerSettingsService;
  const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
  const result = yield* executor.withLock(
    HQ_REGISTRY_LOCK,
    Effect.gen(function* () {
      const registry = yield* readRegistry(settings);
      // @effect-diagnostics-next-line anyUnknownInErrorContext:off - the constraint erases the caller's E/R to any so its multi-branch plan union infers; the precise channels are restored via ReturnType<C> in the signature.
      const plan = yield* change(registry);
      if (!plan.persist) return yield* plan.finish(registry);
      let updated = plan.registry;
      for (const row of plan.rows) updated = hqRegistryAppendMessage(updated, row);
      const config = yield* ServerConfig.ServerConfig;
      updated = yield* archiveBeyondCap(updated, {
        stateDir: config.stateDir,
        roomId: plan.roomId,
      }).pipe(
        Effect.mapError(() =>
          invalidRequest("archiving HQ room messages failed; nothing was recorded"),
        ),
      );
      updated = normalizeRegistryAttempts(updated);
      // Step 4 R11: every persist bumps the monotonic write revision so a stale whole-registry
      // commit (one that read an older snapshot) can be detected and rejected by the settings path.
      updated = { ...updated, revision: (updated.revision ?? 0) + 1 };
      yield* settings
        .updateSettings({ hqRegistry: updated })
        .pipe(Effect.catchTags({ ServerSettingsError: () => Effect.fail(settingsError()) }));
      return yield* plan.finish(updated);
    }),
  );
  return result as ChangeResult<Effect.Success<ReturnType<C>>>;
});
