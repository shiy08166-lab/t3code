// R1 shared-lock test: the MCP (t3_hq_post) and WS (hq.submitIntent) entries must resolve ONE
// ThreadCommandExecutor so concurrent writes serialize on KeyedLock("hq-registry") and lose no
// rows. Split = a second build (the negative control below), Layer.fresh, or a second make —
// never a repeated provide of the same layer, which Effect memoizes within one build.
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProviderInstanceId,
  ThreadId,
  type HqMessageSetting,
  type HqRegistry,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ServerConfig from "../../../config.ts";
import * as Settings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as ClaudeMem from "./ClaudeMemClient.ts";
import * as HqHandlers from "./handlers.ts";
import { submitHqRegistryIntent } from "./registryIntents.ts";
import { HqToolkit } from "./tools.ts";
import { HqDispatchService } from "./dispatch.ts";

const environmentId = EnvironmentId.make("environment:hq");
const DSH_SEAT = ThreadId.make("mcp:seat-dsh");

const baseRegistry: HqRegistry = {
  agents: [
    {
      key: "dsh",
      name: "DeepSeek Harness",
      shortName: "DSH",
      seatThreadId: DSH_SEAT,
      model: "deepseek-v4",
      color: "#4356ff",
    },
    {
      key: "claude",
      name: "Claude Code",
      shortName: "Claude",
      seatThreadId: ThreadId.make("mcp:seat-claude"),
      model: "claude-opus",
      color: "#d97706",
    },
  ],
  rooms: [
    {
      id: "g1",
      kind: "group",
      name: "Group One",
      threadId: ThreadId.make("mcp:room-g1"),
      memberKeys: ["dsh"],
      ownerKey: "dsh",
      observerKeys: ["claude"],
    },
  ],
  membershipRequests: [],
  tasks: [],
  contexts: [],
  internalMessages: [],
  events: [],
  observations: [],
};

const roomRow = (id: string): HqMessageSetting => ({
  id,
  roomId: "g1",
  authorKey: "dsh",
  authorThreadId: String(DSH_SEAT),
  kind: "text",
  body: id,
  mentions: [],
  createdAt: 1_000,
  delivery: "sent",
  attention: false,
});

// One registry state shared by every layer built from this description: getSettings reflects
// every committed patch, with a real async gap before each write so two fibers without the
// shared lock read the same base and lose a row (the same probe registryIntents.test.ts uses).
const lazyEntryLayers = (initial: HqRegistry) => {
  const written: Array<ServerSettingsPatch> = [];
  let current: HqRegistry = initial;
  const layer = Layer.mergeAll(
    Layer.succeed(ClaudeMem.ClaudeMemClient, ClaudeMem.bridgeOff),
    ThreadCommandExecutor.layer,
    Layer.succeed(McpInvocationContext.McpInvocationContext, {
      environmentId,
      requestNamespace: "provider:hq",
      thread: {
        threadId: DSH_SEAT,
        providerSessionId: "provider:hq",
        providerInstanceId: ProviderInstanceId.make("codex"),
      },
      client: undefined,
      capabilities: new Set(["orchestration" as const]),
      issuedAt: 0,
    }),
    Layer.mock(ThreadManagement.ThreadManagementService)({
      getThreadShell: () => Effect.succeed(liveThreadShell(DSH_SEAT)),
    }),
    Layer.mock(Settings.ServerSettingsService)({
      getSettings: Effect.sync(() => ({ hqRegistry: current }) as unknown as ServerSettings),
      updateSettings: (patch: ServerSettingsPatch) =>
        Effect.gen(function* () {
          yield* Effect.yieldNow;
          written.push(patch);
          if (patch.hqRegistry !== undefined) current = patch.hqRegistry;
          return { hqRegistry: current } as unknown as ServerSettings;
        }),
    }),
  );
  return { written, layer };
};

const presenceTables = Layer.effectDiscard(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE orchestration_v2_projection_provider_sessions (
      provider_session_id TEXT PRIMARY KEY,
      thread_id TEXT,
      provider TEXT NOT NULL,
      status TEXT NOT NULL,
      model TEXT,
      updated_at TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      driver TEXT,
      provider_instance_id TEXT
    )`;
    yield* sql`CREATE TABLE orchestration_v2_projection_provider_session_bindings (
      provider_session_id TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      PRIMARY KEY (provider_session_id, thread_id)
    )`;
  }),
);

const hqServerLayer = Layer.mergeAll(
  NodeCrypto.layer,
  ServerConfig.layerTest(process.cwd(), { prefix: "t3-hq-cross-entry-" }).pipe(
    Layer.provide(NodeServices.layer),
  ),
  presenceTables,
).pipe(Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })));

// Both entries resolve every service — including ThreadCommandExecutor — from the built
// context of this one stack. Building it once yields one shared executor; building it twice
// (negative control) yields two executors over the same lazy registry state.
const entryStack = <R, E, RX>(layer: Layer.Layer<R, E, RX>) =>
  McpToolAccess.HandlersLayer.layer(HqHandlers.layer).pipe(
    Layer.provideMerge(layer),
    Layer.provideMerge(hqServerLayer),
    // The toolkit declares HqDispatchService; these lock tests never dispatch, so a stub that
    // would die if called is enough to satisfy it.
    Layer.provideMerge(
      Layer.succeed(HqDispatchService, {
        dispatchTask: () => Effect.die("dispatch is not expected in crossEntryLock tests"),
        cancel: () => Effect.die("dispatch is not expected in crossEntryLock tests"),
      }),
    ),
  );

const stored = (written: Array<ServerSettingsPatch>): HqRegistry =>
  (written.at(-1) as { hqRegistry: HqRegistry }).hqRegistry;

const mcpPostOf = (body: string) =>
  Effect.gen(function* () {
    const toolkit = yield* HqToolkit;
    const parts = yield* toolkit
      .handle("t3_hq_post", { environmentId, roomId: "g1", body })
      .pipe(Stream.unwrap, Stream.runCollect);
    return parts.at(-1)?.result;
  });

const wsPostOf = (id: string) =>
  submitHqRegistryIntent({ type: "postUserMessage", message: roomRow(id) });

it.effect("R1: an MCP seat write and a WS intent interleave on one executor and lose no rows", () =>
  Effect.gen(function* () {
    const { written, layer } = lazyEntryLayers(baseRegistry);
    const context = yield* Layer.build(entryStack(layer));
    yield* Effect.all(
      [
        mcpPostOf("mcp-row").pipe(Effect.provide(context)),
        wsPostOf("ws-row").pipe(Effect.provide(context)),
      ],
      { concurrency: "unbounded" },
    );

    expect(written).toHaveLength(2);
    const registry = stored(written);
    const bodies = (registry.messages ?? []).map((message) => message.body);
    expect(bodies).toContain("mcp-row");
    expect(bodies).toContain("ws-row");
    expect(registry.revision).toBe(2);
  }),
);

it.effect(
  "negative control: two executor instances lose a row, which the shared instance prevents",
  () =>
    Effect.gen(function* () {
      const { written, layer } = lazyEntryLayers(baseRegistry);
      // Same layer descriptions built twice: two ThreadCommandExecutor instances, one
      // shared registry state — a second-build split, exactly what R1 forbids for the two
      // write entries (a per-connection stack, a Layer.fresh, or a second make).
      const mcpContext = yield* Layer.build(entryStack(layer));
      const wsContext = yield* Layer.build(entryStack(layer));
      yield* Effect.all(
        [
          mcpPostOf("mcp-row").pipe(Effect.provide(mcpContext)),
          wsPostOf("ws-row").pipe(Effect.provide(wsContext)),
        ],
        { concurrency: "unbounded" },
      );

      expect(written).toHaveLength(2);
      const registry = stored(written);
      const bodies = (registry.messages ?? []).map((message) => message.body);
      // Two locks over one registry: the second write clobbers the first, so only one of
      // the two rows survives. This is the failure the shared executor rules out.
      expect(bodies).toHaveLength(1);
      expect(["mcp-row", "ws-row"].filter((body) => bodies.includes(body))).toHaveLength(1);
    }),
);
