import { expect, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  HQ_REGISTRY_WS_METHODS,
  HqRegistry,
  HqRegistryIntent,
  ThreadId,
  type HqInternalMessageSetting,
  type HqMessageSetting,
  type HqRegistry as HqRegistryType,
  type HqTaskSetting,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as ServerConfig from "../../../config.ts";
import * as Settings from "../../../serverSettings.ts";
import { RPC_REQUIRED_SCOPES } from "../../../auth/RpcAuthorization.ts";
import {
  commitWholeRegistry,
  markHqRegistryRead,
  submitHqRegistryIntent,
} from "./registryIntents.ts";

const DSH_SEAT = ThreadId.make("mcp:seat-dsh");

const baseRegistry: HqRegistryType = {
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

const mkTask = (id: string, overrides: Partial<HqTaskSetting> = {}): HqTaskSetting => ({
  id,
  title: id,
  roomId: "g1",
  status: "running",
  ...overrides,
});

const registryWith = (tasks: ReadonlyArray<HqTaskSetting>): HqRegistryType => ({
  ...baseRegistry,
  tasks: [...tasks],
});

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

// A registry whose getSettings reflects every committed patch, with a real async gap before the
// write so two fibers without the shared lock would read the same base and lose a row.
const lazyRegistryLayer = (initial: HqRegistryType) => {
  const written: Array<ServerSettingsPatch> = [];
  let current: HqRegistryType = initial;
  const layer = Layer.mergeAll(
    ThreadCommandExecutor.layer,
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
  ServerConfig.layerTest(process.cwd(), { prefix: "t3-hq-intents-" }).pipe(
    Layer.provide(NodeServices.layer),
  ),
  presenceTables,
).pipe(Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })));

const stored = (written: Array<ServerSettingsPatch>): HqRegistryType =>
  (written.at(-1) as { hqRegistry: HqRegistryType }).hqRegistry;

const decodeIntent = Schema.decodeUnknownEffect(HqRegistryIntent);
const decodeRegistry = Schema.decodeUnknownEffect(HqRegistry);

const intentTable: ReadonlyArray<HqRegistryIntent> = [
  { type: "postUserMessage", message: roomRow("m1") },
  {
    type: "createRoom",
    room: {
      id: "g2",
      kind: "group",
      name: "G2",
      threadId: ThreadId.make("mcp:room-g2"),
      memberKeys: ["dsh"],
    },
  },
  { type: "renameRoom", roomId: "g1", name: "Renamed" },
  {
    type: "addAgent",
    agent: {
      key: "x",
      name: "X",
      shortName: "X",
      seatThreadId: ThreadId.make("mcp:seat-x"),
      model: "m",
      color: "#000000",
    },
  },
  { type: "removeAgent", agentKey: "claude" },
  { type: "setRoomMembership", roomId: "g1", memberKeys: ["dsh", "claude"] },
  { type: "setModerator", agentKey: "dsh" },
  { type: "setCapabilityTags", agentKey: "dsh", capabilityTags: ["code"] },
  { type: "upsertTask", task: mkTask("t1") },
  { type: "taskAction", taskId: "t1", status: "approved", at: 1 },
  { type: "retractAction", recordId: "m1", at: 1 },
];

it.effect("HqRegistryIntent decodes all 11 write-point variants", () =>
  Effect.gen(function* () {
    for (const payload of intentTable) {
      const decoded = yield* decodeIntent(payload);
      expect(decoded.type).toBe(payload.type);
    }
  }),
);

it.effect("markRead is latest-wins and returns no whole-registry payload", () =>
  Effect.gen(function* () {
    const { layer, written } = lazyRegistryLayer({
      ...baseRegistry,
      readMarks: { g1: "m100" },
      readMarkAt: { g1: 100 },
    });
    yield* Effect.gen(function* () {
      const older = yield* markHqRegistryRead({ roomId: "g1", messageId: "m50", at: 50 });
      expect(older).toEqual({ accepted: true, revision: 1 });
      yield* markHqRegistryRead({ roomId: "g1", messageId: "m200", at: 200 });
      yield* markHqRegistryRead({ roomId: "g1", messageId: "m150", at: 150 });
    }).pipe(Effect.provide(Layer.mergeAll(layer, hqServerLayer)));
    const registry = stored(written);
    expect(registry.readMarks?.g1).toBe("m200");
    expect(registry.readMarkAt?.g1).toBe(200);
  }),
);

it.effect("taskAction rejects an illegal transition and accepts a legal one", () =>
  Effect.gen(function* () {
    const { layer, written } = lazyRegistryLayer(registryWith([mkTask("t1", { status: "done" })]));
    const failure = yield* Effect.flip(
      submitHqRegistryIntent({ type: "taskAction", taskId: "t1", status: "running", at: 1 }).pipe(
        Effect.provide(Layer.mergeAll(layer, hqServerLayer)),
      ),
    );
    expect(failure).toMatchObject({ _tag: "OrchestratorMcpFailure", code: "invalid_request" });
    expect(written).toHaveLength(0);

    const ok = lazyRegistryLayer(registryWith([mkTask("t2", { status: "running" })]));
    const result = yield* submitHqRegistryIntent({
      type: "taskAction",
      taskId: "t2",
      status: "done",
      providerRef: "p1",
      at: 1,
    }).pipe(Effect.provide(Layer.mergeAll(ok.layer, hqServerLayer)));
    expect(result.accepted).toBe(true);
    expect(stored(ok.written).tasks[0]?.status).toBe("done");
  }),
);

it.effect("concurrent intents serialize under the shared lock and lose no rows", () =>
  Effect.gen(function* () {
    const { written, layer } = lazyRegistryLayer(baseRegistry);
    const post = (id: string) =>
      submitHqRegistryIntent({ type: "postUserMessage", message: roomRow(id) });
    yield* Effect.all(
      [
        post("msg-a"),
        post("msg-b"),
        submitHqRegistryIntent({ type: "upsertTask", task: mkTask("t-concurrent") }),
      ],
      { concurrency: "unbounded" },
    ).pipe(Effect.provide(Layer.mergeAll(layer, hqServerLayer)));
    expect(written).toHaveLength(3);
    const registry = stored(written);
    const ids = (registry.messages ?? []).map((message) => message.id);
    expect(ids).toContain("msg-a");
    expect(ids).toContain("msg-b");
    expect(registry.tasks.some((task) => task.id === "t-concurrent")).toBe(true);
    expect(registry.revision).toBe(3);
  }),
);

it.effect("R11: a stale whole-registry commit is rejected once the intent path is live", () =>
  Effect.gen(function* () {
    const { written, layer } = lazyRegistryLayer(baseRegistry);
    yield* Effect.gen(function* () {
      yield* submitHqRegistryIntent({ type: "postUserMessage", message: roomRow("msg-live") });
      const failure = yield* Effect.flip(commitWholeRegistry({ ...baseRegistry, revision: 0 }));
      expect(failure).toMatchObject({ code: "invalid_request" });
      const current = stored(written);
      yield* commitWholeRegistry(current);
    }).pipe(Effect.provide(Layer.mergeAll(layer, hqServerLayer)));
    const registry = stored(written);
    expect((registry.messages ?? []).some((message) => message.id === "msg-live")).toBe(true);
  }),
);

it.effect("R11 migration: old whole-registry rows decode and survive the first intent", () =>
  Effect.gen(function* () {
    const decoded = yield* decodeRegistry(baseRegistry);
    expect(decoded.revision).toBeUndefined();
    const { written, layer } = lazyRegistryLayer(baseRegistry);
    yield* submitHqRegistryIntent({
      type: "postUserMessage",
      message: roomRow("msg-migrated"),
    }).pipe(Effect.provide(Layer.mergeAll(layer, hqServerLayer)));
    const registry = stored(written);
    expect(registry.agents.map((agent) => agent.key)).toEqual(["dsh", "claude"]);
    expect(registry.rooms.some((room) => room.id === "g1")).toBe(true);
    expect((registry.messages ?? []).some((message) => message.id === "msg-migrated")).toBe(true);
    expect(registry.revision).toBe(1);
  }),
);

it("the write funnel RPCs require the orchestration operate scope", () => {
  expect(RPC_REQUIRED_SCOPES[HQ_REGISTRY_WS_METHODS.submitIntent]).toBe(
    AuthOrchestrationOperateScope,
  );
  expect(RPC_REQUIRED_SCOPES[HQ_REGISTRY_WS_METHODS.markRead]).toBe(AuthOrchestrationOperateScope);
});

it.effect("resetRegistry keeps the write revision monotonic across the wipe", () =>
  Effect.gen(function* () {
    const { written, layer } = lazyRegistryLayer(baseRegistry);
    yield* Effect.gen(function* () {
      yield* submitHqRegistryIntent({ type: "postUserMessage", message: roomRow("msg-pre") });
      yield* submitHqRegistryIntent({ type: "resetRegistry" });
      yield* submitHqRegistryIntent({
        type: "addAgent",
        agent: {
          key: "eve",
          name: "Eve",
          shortName: "Eve",
          seatThreadId: ThreadId.make("mcp:seat-eve"),
          model: "m",
          color: "#222222",
        },
      });
    }).pipe(Effect.provide(Layer.mergeAll(layer, hqServerLayer)));
    // Every write bumps once — reset's carried-over revision keeps the next write at +1 (R11).
    expect(
      written.map((patch) => (patch as { hqRegistry: HqRegistryType }).hqRegistry.revision),
    ).toEqual([1, 2, 3]);
    const registry = stored(written);
    // The wipe cleared the pre-reset rows; only the post-reset write landed on the empty base.
    expect((registry.messages ?? []).map((message) => message.id)).toEqual([]);
    expect(registry.agents.map((agent) => agent.key)).toEqual(["eve"]);
    expect(registry.revision).toBe(3);
  }),
);

it.effect("markRead answers {accepted, revision} only, and the revision advances", () =>
  Effect.gen(function* () {
    const { layer, written } = lazyRegistryLayer(baseRegistry);
    yield* Effect.gen(function* () {
      const first = yield* markHqRegistryRead({ roomId: "g1", messageId: "m1", at: 1 });
      expect(first).toEqual({ accepted: true, revision: 1 });
      const second = yield* markHqRegistryRead({ roomId: "g1", messageId: "m2", at: 2 });
      expect(second).toEqual({ accepted: true, revision: 2 });
    }).pipe(Effect.provide(Layer.mergeAll(layer, hqServerLayer)));
    expect(written).toHaveLength(2);
  }),
);

it.effect("appendInternalMessage with a repeated id is a no-op", () =>
  Effect.gen(function* () {
    // The internal bus only carries traffic between live instances of one identity, so the
    // fixture needs the sender context to exist before the first append lands.
    const { written, layer } = lazyRegistryLayer({
      ...baseRegistry,
      contexts: [
        { id: "ctx-1", agentKey: "dsh", threadId: ThreadId.make("mcp:ctx-1"), status: "idle" },
      ],
    });
    const message: HqInternalMessageSetting = {
      id: "im-1",
      agentKey: "dsh",
      fromContextId: "ctx-1",
      kind: "message",
      body: "hello",
      ts: 1_000,
    };
    yield* Effect.gen(function* () {
      yield* submitHqRegistryIntent({ type: "appendInternalMessage", message });
      yield* submitHqRegistryIntent({ type: "appendInternalMessage", message });
    }).pipe(Effect.provide(Layer.mergeAll(layer, hqServerLayer)));
    expect(stored(written).internalMessages).toHaveLength(1);
    expect(stored(written).internalMessages[0]?.id).toBe("im-1");
  }),
);
