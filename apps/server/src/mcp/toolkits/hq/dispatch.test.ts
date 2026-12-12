import { describe, expect, it } from "@effect/vitest";
import {
  OrchestratorMcpFailure,
  ProviderDriverKind,
  ProviderInstanceId,
  ProjectId,
  RunId,
  ThreadId,
  type HqAgentSetting,
  type HqMessageSetting,
  type HqRegistry,
  type HqTaskSetting,
  type ServerProvider,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

import * as ServerConfig from "../../../config.ts";
import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as ProviderAdapterRegistry from "../../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadLaunchService from "../../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as Settings from "../../../serverSettings.ts";
import { HqDispatchService, layer as dispatchLayer } from "./dispatch.ts";
import { invalidRequest } from "./registryWrite.ts";

const codexAgent: HqAgentSetting = {
  key: "codex",
  name: "Codex",
  shortName: "Codex",
  seatThreadId: ThreadId.make("mcp:seat-codex"),
  model: "gpt-6-astra",
  color: "#000",
  capabilityTags: ["code"],
};

const healthyProvider: ServerProvider = {
  instanceId: ProviderInstanceId.make("codex"),
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-01-01T00:00:00.000Z",
  models: [{ slug: "gpt-6-astra", name: "GPT-6 Astra", isCustom: false, capabilities: null }],
  slashCommands: [],
  skills: [],
} as unknown as ServerProvider;

const baseRegistry: HqRegistry = {
  agents: [codexAgent],
  rooms: [
    {
      id: "g1",
      kind: "group",
      name: "Group One",
      threadId: ThreadId.make("mcp:room-g1"),
      memberKeys: ["codex"],
      ownerKey: "codex",
      observerKeys: [],
    },
  ],
  membershipRequests: [],
  tasks: [],
  contexts: [],
  internalMessages: [],
  events: [],
  observations: [],
  messages: [],
} as unknown as HqRegistry;

const mkTask = (id: string, overrides: Partial<HqTaskSetting> = {}): HqTaskSetting =>
  ({
    id,
    title: `task ${id}`,
    roomId: "g1",
    agentKey: "codex",
    status: "proposed",
    ...overrides,
  }) as HqTaskSetting;

const registryWith = (tasks: ReadonlyArray<HqTaskSetting>): HqRegistry =>
  ({ ...baseRegistry, tasks: [...tasks] }) as HqRegistry;

const serverLayer = Layer.mergeAll(
  NodeCrypto.layer,
  ServerConfig.layerTest(process.cwd(), { prefix: "t3-hq-dispatch-" }).pipe(
    Layer.provide(NodeServices.layer),
  ),
).pipe(Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })));

const runIdFor = (threadId: ThreadId): RunId => RunId.make(`run-${String(threadId)}`);

const projectionFor = (threadId: ThreadId) =>
  ({
    thread: {
      id: threadId,
      branch: `hq/${String(threadId)}`,
      worktreePath: `/wt/${String(threadId)}`,
    },
    runs: [{ id: runIdFor(threadId) }],
  }) as never;

const dispatchResultFor = (threadId: ThreadId) =>
  ({
    sequence: 1,
    storedEvents: [
      {
        sequence: 1,
        event: {
          type: "run.created",
          payload: {
            id: runIdFor(threadId),
            workspacePreparation: { type: "worktree", baseRef: "abc123", startFromOrigin: false },
          },
        },
      },
    ],
  }) as never;

interface HarnessOptions {
  readonly registry?: HqRegistry;
  readonly providers?: ReadonlyArray<ServerProvider>;
  readonly capableIds?: ReadonlyArray<ProviderInstanceId>;
  readonly enabledForProject?: boolean;
  readonly receipt?: boolean;
  readonly git?: Effect.Effect<{ commitSha: string }, OrchestratorMcpFailure>;
  readonly prepareRun?: Effect.Effect<void, OrchestratorMcpFailure>;
}

const makeHarness = (options: HarnessOptions = {}) => {
  const written: Array<ServerSettingsPatch> = [];
  let current: HqRegistry = options.registry ?? baseRegistry;
  const dispatched: Array<Record<string, unknown>> = [];
  const prepared: Array<Record<string, unknown>> = [];

  const registryLayer = Layer.mergeAll(
    ThreadCommandExecutor.layer,
    Layer.mock(Settings.ServerSettingsService)({
      getSettings: Effect.sync(() => ({ hqRegistry: current }) as unknown as ServerSettings),
      updateSettings: (patch: ServerSettingsPatch) =>
        Effect.sync(() => {
          written.push(patch);
          if (patch.hqRegistry !== undefined) current = patch.hqRegistry;
          return { hqRegistry: current } as unknown as ServerSettings;
        }),
    }),
  );

  const serviceMocks = Layer.mergeAll(
    Layer.mock(ThreadManagementService.ThreadManagementService)({
      hasReceipt: () => Effect.succeed(options.receipt ?? false),
      isProviderInstanceEnabledForProject: () => Effect.succeed(options.enabledForProject ?? true),
      dispatch: (command) =>
        Effect.sync(() => {
          dispatched.push(command as unknown as Record<string, unknown>);
          return dispatchResultFor((command as unknown as { threadId: ThreadId }).threadId);
        }),
      getThreadProjection: (threadId: ThreadId) => Effect.succeed(projectionFor(threadId)),
    }),
    Layer.mock(ThreadLaunchService.ThreadLaunchService)({
      prepareRun: (input) => {
        prepared.push(input as unknown as Record<string, unknown>);
        return (options.prepareRun ?? Effect.void) as never;
      },
    }),
    Layer.mock(GitVcsDriver.GitVcsDriver)({
      resolveCommit: () => (options.git ?? Effect.succeed({ commitSha: "abc123" })) as never,
    }),
    Layer.mock(ProviderRegistry.ProviderRegistry)({
      getProviders: Effect.succeed(options.providers ?? [healthyProvider]),
      refreshInstance: () => Effect.succeed(options.providers ?? [healthyProvider]),
    }),
    Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
      list: () => Effect.succeed(options.capableIds ?? [ProviderInstanceId.make("codex")]),
    }),
    Layer.mock(ProjectService.ProjectService)({
      getById: () => Effect.succeed(Option.some({ workspaceRoot: "/repo" }) as never),
    }),
  );

  const layer = dispatchLayer.pipe(
    Layer.provide(Layer.mergeAll(serviceMocks, registryLayer, serverLayer)),
  );
  return { layer, written, dispatched, prepared, registry: () => current };
};

const input = (task: HqTaskSetting, prompt = "Scoped prompt: fix the parser.") => ({
  registry: registryWith([task]),
  task,
  agent: codexAgent,
  prompt,
  projectId: ProjectId.make("proj-1"),
});

const run = (harness: ReturnType<typeof makeHarness>, task: HqTaskSetting, prompt?: string) =>
  Effect.gen(function* () {
    const service = yield* HqDispatchService;
    return yield* service.dispatchTask(input(task, prompt));
  }).pipe(Effect.provide(harness.layer));

const messagesOf = (registry: HqRegistry): ReadonlyArray<HqMessageSetting> =>
  (registry as unknown as { messages?: ReadonlyArray<HqMessageSetting> }).messages ?? [];

describe("HQ headless dispatch lifecycle (Step 8, KD3)", () => {
  it.effect("resolve → worktree thread.create → prepareRun → locked running with refs", () =>
    Effect.gen(function* () {
      const task = mkTask("t1");
      const harness = makeHarness({ registry: registryWith([task]) });
      const result = yield* run(harness, task);

      const childThreadId = ThreadId.make("server:hq-dispatch:t1:codex");
      expect(String(result.childThreadId)).toBe(String(childThreadId));
      expect(String(result.runId)).toBe(String(runIdFor(childThreadId)));
      expect(result.branch).toBe(`hq/${String(childThreadId)}`);
      expect(result.worktreePath).toBe(`/wt/${String(childThreadId)}`);

      // prepareRun ran for the created run.
      expect(harness.prepared.length).toBe(1);
      expect(String(harness.prepared[0]!.threadId)).toBe(String(childThreadId));

      // The single locked write moved proposed → running with providerRef = child thread id.
      expect(harness.written.length).toBe(1);
      const persisted = harness.registry().tasks.find((t) => t.id === "t1")!;
      expect(persisted.status).toBe("running");
      expect(persisted.providerRef).toBe(String(childThreadId));
      expect(persisted.branch).toBe(`hq/${String(childThreadId)}`);
      expect(persisted.worktreePath).toBe(`/wt/${String(childThreadId)}`);
    }),
  );

  it.effect(
    "AC-17/R6 isolation: child create has no seatThreadId, no HQ credentials, server source",
    () =>
      Effect.gen(function* () {
        const task = mkTask("iso");
        const harness = makeHarness({ registry: registryWith([task]) });
        yield* run(harness, task);

        expect(harness.dispatched.length).toBe(1);
        const command = harness.dispatched[0]!;
        expect(command.type).toBe("thread.create");
        expect(command.createdBy).toBe("system");
        expect(command.creationSource).toBe("server");
        // Structural isolation: no seat binding and no HQ MCP credential surface on the child.
        expect("seatThreadId" in command).toBe(false);
        expect("mcpCredentials" in command).toBe(false);
        expect("hqCredentials" in command).toBe(false);
        expect("credentials" in command).toBe(false);
        const initial = command.initialMessage as {
          text: string;
          workspaceStrategy: { type: string; baseRef: string };
        };
        // AC-16: the only inbound is the scoped prompt, never unrelated room history.
        expect(initial.text).toBe("Scoped prompt: fix the parser.");
        expect(initial.workspaceStrategy.type).toBe("worktree");
        expect(initial.workspaceStrategy.baseRef).toBe("abc123");
      }),
  );

  it.effect("idempotent replay: a receipt spawns no second child and writes nothing", () =>
    Effect.gen(function* () {
      const task = mkTask("replay", {
        status: "running",
        providerRef: "server:hq-dispatch:replay:codex",
      });
      const harness = makeHarness({ registry: registryWith([task]), receipt: true });
      const result = yield* run(harness, task);

      expect(String(result.childThreadId)).toBe("server:hq-dispatch:replay:codex");
      expect(harness.dispatched.length).toBe(0);
      expect(harness.prepared.length).toBe(0);
      expect(harness.written.length).toBe(0);
    }),
  );

  it.effect("AC-03 concurrency: two tasks get distinct providerRef and worktreePath", () => {
    const a = mkTask("a");
    const b = mkTask("b");
    const harness = makeHarness({ registry: registryWith([a, b]) });
    return Effect.gen(function* () {
      const service = yield* HqDispatchService;
      const first = yield* service.dispatchTask(input(a));
      const second = yield* service.dispatchTask(input(b));

      expect(String(first.childThreadId)).not.toBe(String(second.childThreadId));
      expect(first.worktreePath).not.toBe(second.worktreePath);
      expect(String(first.runId)).not.toBe(String(second.runId));
      const tasks = harness.registry().tasks;
      const ta = tasks.find((t) => t.id === "a")!;
      const tb = tasks.find((t) => t.id === "b")!;
      expect(ta.providerRef).not.toBe(tb.providerRef);
      expect(ta.worktreePath).not.toBe(tb.worktreePath);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("R3 prep failure: post-spawn failure lands failed + resultRef + escalation", () =>
    Effect.gen(function* () {
      const task = mkTask("prep");
      const harness = makeHarness({
        registry: registryWith([task]),
        prepareRun: Effect.fail(invalidRequest("worktree boom")),
      });
      const exit = yield* Effect.exit(run(harness, task));
      expect(exit._tag).toBe("Failure");

      const persisted = harness.registry().tasks.find((t) => t.id === "prep")!;
      expect(persisted.status).toBe("failed");
      expect(persisted.resultRef).toBe("server:hq-dispatch:prep:codex");
      const escalate = messagesOf(harness.registry()).find((m) => m.action === "escalate");
      expect(escalate).toBeDefined();
      expect(escalate!.attention).toBe(true);
    }),
  );

  it.effect(
    "cross-repo base-ref guard: an unresolvable base ref refuses with a visible escalation",
    () =>
      Effect.gen(function* () {
        const task = mkTask("guard");
        const harness = makeHarness({
          registry: registryWith([task]),
          git: Effect.fail(invalidRequest("unknown revision")),
        });
        const exit = yield* Effect.exit(run(harness, task));
        expect(exit._tag).toBe("Failure");
        expect(harness.dispatched.length).toBe(0);
        const escalate = messagesOf(harness.registry()).find((m) => m.action === "escalate");
        expect(escalate).toBeDefined();
        expect(escalate!.body).toContain("base ref");
      }),
  );

  it.effect(
    "AC-04/08/27 audit: the dispatch row carries the full scoped prompt + capability reason",
    () =>
      Effect.gen(function* () {
        const task = mkTask("audit");
        const prompt = "FULL SCOPED PROMPT BODY — only this task's context.";
        const harness = makeHarness({ registry: registryWith([task]) });
        yield* TestClock.adjust(1000);
        yield* run(harness, task, prompt);

        const rows = messagesOf(harness.registry());
        const dispatchRow = rows.find((m) => m.id === "dispatch-audit");
        expect(dispatchRow).toBeDefined();
        expect(dispatchRow!.body).toContain(prompt);
        expect(dispatchRow!.body).toContain("Dispatch to codex");
        expect(dispatchRow!.roomId).toBe("g1");
        expect(dispatchRow!.createdAt).toBeGreaterThan(0);
      }),
  );

  it.effect(
    "L1/L2 fallback audit: stamped roomId/createdAt and keyed by task.id (not deduped)",
    () => {
      // Preferred model unavailable → same-driver default fallback → capabilities emits an audit row.
      const agent: HqAgentSetting = { ...codexAgent, model: "missing-model" };
      const task = mkTask("fb");
      const harness = makeHarness({ registry: registryWith([task]) });
      return Effect.gen(function* () {
        const service = yield* HqDispatchService;
        yield* TestClock.adjust(1000);
        yield* service.dispatchTask({ ...input(task), agent });

        const rows = messagesOf(harness.registry());
        const fallback = rows.find((m) => m.action === "fallback");
        expect(fallback).toBeDefined();
        expect(fallback!.roomId).toBe("g1");
        expect(fallback!.createdAt).toBeGreaterThan(0);
        expect(fallback!.id).toContain("fb");
      }).pipe(Effect.provide(harness.layer));
    },
  );

  it.effect("M1 health pre-filter: an enabled-but-unauthenticated instance never resolves ok", () =>
    Effect.gen(function* () {
      const unauthenticated: ServerProvider = {
        ...healthyProvider,
        auth: { status: "unauthenticated" },
      } as unknown as ServerProvider;
      const task = mkTask("m1");
      const harness = makeHarness({
        registry: registryWith([task]),
        providers: [unauthenticated],
      });
      const exit = yield* Effect.exit(run(harness, task));
      expect(exit._tag).toBe("Failure");
      // Refused before any spawn: the unhealthy instance was filtered out, not dispatched to.
      expect(harness.dispatched.length).toBe(0);
      const escalate = messagesOf(harness.registry()).find((m) => m.action === "escalate");
      expect(escalate).toBeDefined();
    }),
  );
});
