// @effect-diagnostics nodeBuiltinImport:off - reading the real archive file back is the test's oracle.
import { expect, it } from "@effect/vitest";
import {
  type HqMessageSetting,
  type HqRegistry,
  type OrchestrationV2DomainEvent,
  type ServerSettings,
  type ServerSettingsPatch,
  ThreadId,
} from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as ServerConfig from "../../../config.ts";
import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import * as Settings from "../../../serverSettings.ts";
import { submitHqRegistryIntent } from "./registryIntents.ts";
import * as HqMirrorBridge from "./HqMirrorBridge.ts";

const THREAD = ThreadId.make("mcp:worker-1");
const ROOM = "g1";
const NOW_MS = Date.parse("2026-12-12T12:00:00.000Z");
const NOW_ISO = "2026-12-12T12:00:00.000Z";

const agentRow = {
  key: "dsh",
  name: "DeepSeek Harness",
  shortName: "DSH",
  seatThreadId: ThreadId.make("mcp:seat-dsh"),
  model: "deepseek-v4",
  color: "#4356ff",
};

const contextRow = (threadId: ThreadId) => ({
  id: "ctx1",
  agentKey: "dsh",
  roomId: ROOM,
  threadId,
  status: "running" as const,
});

const baseRegistry: HqRegistry = {
  agents: [agentRow],
  rooms: [
    {
      id: ROOM,
      kind: "group",
      name: "Group One",
      threadId: ThreadId.make("mcp:room-g1"),
      memberKeys: ["dsh"],
      ownerKey: "dsh",
      observerKeys: [],
    },
  ],
  membershipRequests: [],
  tasks: [],
  contexts: [contextRow(THREAD)],
  internalMessages: [],
  events: [],
  observations: [],
};

const registryWith = (overrides: Partial<HqRegistry>): HqRegistry => ({
  ...baseRegistry,
  ...overrides,
});

const row = (id: string, overrides: Partial<HqMessageSetting> = {}): HqMessageSetting => ({
  id,
  roomId: ROOM,
  authorKey: "user",
  kind: "text",
  body: id,
  mentions: [],
  createdAt: NOW_MS,
  delivery: "sent",
  attention: false,
  ...overrides,
});

// Domain events are built as minimal literals: the bridge only reads the mapped fields, so a
// payload cast keeps fixtures honest about exactly what the mirror depends on.
let eventCounter = 0;
const event = (threadId: ThreadId, type: string, payload: unknown): OrchestrationV2DomainEvent =>
  ({
    id: `ev-${(eventCounter += 1)}`,
    threadId,
    occurredAt: NOW_ISO,
    type,
    payload,
  }) as unknown as OrchestrationV2DomainEvent;

const assistantMessage = (id: string, text: string, streaming = false) => ({
  id,
  role: "assistant" as const,
  text,
  streaming,
  createdAt: NOW_ISO,
  updatedAt: NOW_ISO,
  runId: null,
  nodeId: null,
  attachments: [],
});

const commandItem = (status: string, input = "pnpm test", exitCode = 0) => ({
  type: "command_execution" as const,
  id: "item-1",
  status,
  title: null,
  runId: null,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 0,
  startedAt: NOW_ISO,
  completedAt: NOW_ISO,
  updatedAt: NOW_ISO,
  input,
  exitCode,
});

const fileChangeItem = (status = "completed") => ({
  type: "file_change" as const,
  id: "item-file",
  status,
  title: null,
  runId: null,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 1,
  startedAt: NOW_ISO,
  completedAt: NOW_ISO,
  updatedAt: NOW_ISO,
  fileName: "app.ts",
  additions: 12,
  deletions: 3,
});

const runEvent = (status: "completed" | "failed") => ({
  id: "run-1",
  status,
});

const requestEvent = (status: "pending" | "resolved") => ({
  id: "req-1",
  kind: "user_input" as const,
  status,
  createdAt: NOW_ISO,
});

const detachEvent = () => ({
  providerSessionId: "ps-1",
  detachedAt: NOW_ISO,
  reason: "crash",
});

const lazyRegistryLayer = (initial: HqRegistry, changes?: Queue.Queue<ServerSettings>) => {
  const written: Array<ServerSettingsPatch> = [];
  let current: HqRegistry = initial;
  const layer = Layer.mergeAll(
    ThreadCommandExecutor.layer,
    Layer.mock(Settings.ServerSettingsService)({
      getSettings: Effect.sync(() => ({ hqRegistry: current }) as unknown as ServerSettings),
      updateSettings: (patch: ServerSettingsPatch) =>
        Effect.gen(function* () {
          // The yield keeps a lock-free read-modify-write racy; the shared lock must absorb it.
          yield* Effect.yieldNow;
          written.push(patch);
          if (patch.hqRegistry !== undefined) current = patch.hqRegistry;
          const updated = { hqRegistry: current } as unknown as ServerSettings;
          if (changes !== undefined) yield* Queue.offer(changes, updated);
          return updated;
        }),
      streamChanges: changes === undefined ? Stream.empty : Stream.fromQueue(changes),
    }),
  );
  return {
    written,
    layer,
    current: (): HqRegistry => current,
  };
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
  ServerConfig.layerTest(process.cwd(), { prefix: "t3-hq-mirror-" }).pipe(
    Layer.provide(NodeServices.layer),
  ),
  presenceTables,
).pipe(Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })));

const dispatched: Array<unknown> = [];
const engineLayer = Layer.mock(Orchestrator.OrchestratorV2)({
  streamDomainEvents: Stream.empty,
  dispatch: (command: unknown) =>
    Effect.sync(() => {
      dispatched.push(command);
      return { sequence: 1, storedEvents: [] };
    }),
});

const bridgeWith = (lazy: ReturnType<typeof lazyRegistryLayer>) =>
  HqMirrorBridge.layer.pipe(
    Layer.provideMerge(Layer.mergeAll(lazy.layer, hqServerLayer, engineLayer)),
  );

const roomMessages = (registry: HqRegistry): Array<HqMessageSetting> =>
  (registry.messages ?? []).filter((candidate) => candidate.roomId === ROOM);

const drain = Effect.void.pipe(Effect.repeat({ times: 5 }));

/** The row shape every mirrored message must carry; compiled once at module scope. */
const MirrorRowShape = Schema.Struct({
  id: Schema.String,
  roomId: Schema.String,
  authorKey: Schema.String,
  authorThreadId: Schema.optional(Schema.String),
  kind: Schema.String,
  body: Schema.String,
});
const decodeMirrorRow = Schema.decodeUnknownEffect(MirrorRowShape);

/** A mute row stamped "just now", built under the test's Clock so it sits inside the window. */
const freshMuteRow = Effect.map(Clock.currentTimeMillis, (nowMs) =>
  row("mute-1", {
    authorKey: "host",
    kind: "system",
    body: "mute dsh",
    action: "mute",
    targetKey: "dsh",
    createdAt: nowMs - 1_000,
  }),
);

it.live("mirrors a final assistant message as a signed text row", () =>
  Effect.gen(function* () {
    const lazy = lazyRegistryLayer(registryWith({}));
    yield* Effect.gen(function* () {
      const bridge = yield* HqMirrorBridge.HqMirrorBridge;
      yield* bridge.start();
      yield* bridge.handle(
        event(THREAD, "message.updated", assistantMessage("msg-1", "build passed")),
      );
      yield* drain;
    }).pipe(Effect.provide(bridgeWith(lazy)));
    const messages = roomMessages(lazy.current());
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      id: `hq-mirror:msg:${String(THREAD)}:msg-1`,
      roomId: ROOM,
      authorKey: "dsh",
      authorThreadId: String(THREAD),
      kind: "text",
      body: "build passed",
      delivery: "sent",
      mentions: [],
      attention: false,
    });
  }),
);

it.live("skips streaming, user and empty assistant messages", () =>
  Effect.gen(function* () {
    const lazy = lazyRegistryLayer(registryWith({}));
    yield* Effect.gen(function* () {
      const bridge = yield* HqMirrorBridge.HqMirrorBridge;
      yield* bridge.start();
      yield* bridge.handle(
        event(THREAD, "message.updated", assistantMessage("msg-2", "partial", true)),
      );
      yield* bridge.handle(
        event(THREAD, "message.updated", {
          ...assistantMessage("msg-3", "user text"),
          role: "user",
        }),
      );
      yield* bridge.handle(event(THREAD, "message.updated", assistantMessage("msg-4", "   ")));
      yield* drain;
    }).pipe(Effect.provide(bridgeWith(lazy)));
    expect(roomMessages(lazy.current())).toHaveLength(0);
    expect(lazy.written).toHaveLength(0);
  }),
);

it.live("repeats of the same message stay one row and one write", () =>
  Effect.gen(function* () {
    const lazy = lazyRegistryLayer(registryWith({}));
    yield* Effect.gen(function* () {
      const bridge = yield* HqMirrorBridge.HqMirrorBridge;
      yield* bridge.start();
      const message = assistantMessage("msg-5", "build passed");
      yield* bridge.handle(event(THREAD, "message.updated", message));
      yield* bridge.handle(event(THREAD, "message.updated", message));
      yield* drain;
    }).pipe(Effect.provide(bridgeWith(lazy)));
    expect(roomMessages(lazy.current())).toHaveLength(1);
    expect(lazy.written).toHaveLength(1);
  }),
);

it.live("merges finished tool items into activity cards per item id", () =>
  Effect.gen(function* () {
    const lazy = lazyRegistryLayer(registryWith({}));
    yield* Effect.gen(function* () {
      const bridge = yield* HqMirrorBridge.HqMirrorBridge;
      yield* bridge.start();
      yield* bridge.handle(event(THREAD, "turn-item.updated", commandItem("running")));
      yield* bridge.handle(event(THREAD, "turn-item.updated", commandItem("completed")));
      yield* bridge.handle(event(THREAD, "turn-item.updated", commandItem("completed")));
      yield* bridge.handle(event(THREAD, "turn-item.updated", fileChangeItem()));
      yield* drain;
    }).pipe(Effect.provide(bridgeWith(lazy)));
    const messages = roomMessages(lazy.current());
    expect(messages.map((candidate) => candidate.kind)).toEqual(["activity", "activity"]);
    expect(messages[0]).toMatchObject({
      id: `hq-mirror:item:${String(THREAD)}:item-1`,
      authorKey: "dsh",
      body: "command: pnpm test (exit 0)",
      attention: false,
    });
    expect(messages[1]).toMatchObject({
      id: `hq-mirror:item:${String(THREAD)}:item-file`,
      body: "file: app.ts (+12 -3)",
    });
    // Only the two finished items wrote; the running update and the repeat did not.
    expect(lazy.written).toHaveLength(2);
  }),
);

it.live("run completion settles the task and posts one status card", () =>
  Effect.gen(function* () {
    const lazy = lazyRegistryLayer(
      registryWith({
        contexts: [contextRow(THREAD)],
        tasks: [
          {
            id: "t1",
            title: "fix the leak",
            roomId: ROOM,
            agentKey: "dsh",
            status: "running",
            parentContextId: "ctx1",
          },
        ],
      }),
    );
    yield* Effect.gen(function* () {
      const bridge = yield* HqMirrorBridge.HqMirrorBridge;
      yield* bridge.start();
      yield* bridge.handle(event(THREAD, "run.updated", runEvent("completed")));
      yield* bridge.handle(event(THREAD, "run.updated", runEvent("completed")));
      yield* drain;
    }).pipe(Effect.provide(bridgeWith(lazy)));
    const registry = lazy.current();
    expect(registry.tasks[0]?.status).toBe("done");
    expect(registry.tasks[0]?.resultRef).toBe("run:run-1");
    const messages = roomMessages(registry);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      id: `hq-mirror:run:${String(THREAD)}:run-1:completed`,
      kind: "task",
      authorKey: "dsh",
      body: "task fix the leak: done",
      attention: false,
    });
    expect(lazy.written).toHaveLength(1);
  }),
);

it.live("a failed run flags the room and the task", () =>
  Effect.gen(function* () {
    const lazy = lazyRegistryLayer(
      registryWith({
        tasks: [
          {
            id: "t1",
            title: "fix the leak",
            roomId: ROOM,
            agentKey: "dsh",
            status: "running",
            parentContextId: "ctx1",
          },
        ],
      }),
    );
    yield* Effect.gen(function* () {
      const bridge = yield* HqMirrorBridge.HqMirrorBridge;
      yield* bridge.start();
      yield* bridge.handle(event(THREAD, "run.updated", runEvent("failed")));
      yield* drain;
    }).pipe(Effect.provide(bridgeWith(lazy)));
    expect(lazy.current().tasks[0]?.status).toBe("failed");
    expect(roomMessages(lazy.current())[0]).toMatchObject({
      id: `hq-mirror:run:${String(THREAD)}:run-1:failed`,
      body: "task fix the leak: failed",
      attention: true,
    });
  }),
);

it.live("pending approval requests get attention; resolution updates the same card", () =>
  Effect.gen(function* () {
    const lazy = lazyRegistryLayer(registryWith({}));
    yield* Effect.gen(function* () {
      const bridge = yield* HqMirrorBridge.HqMirrorBridge;
      yield* bridge.start();
      yield* bridge.handle(event(THREAD, "runtime-request.updated", requestEvent("pending")));
      yield* bridge.handle(event(THREAD, "runtime-request.updated", requestEvent("resolved")));
      yield* drain;
    }).pipe(Effect.provide(bridgeWith(lazy)));
    const messages = roomMessages(lazy.current());
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      id: `hq-mirror:approval:${String(THREAD)}:req-1`,
      kind: "activity",
      body: "waiting approval: user_input (resolved)",
      attention: false,
    });
    expect(lazy.written).toHaveLength(2);
  }),
);

it.live("a detached provider session posts a presence row", () =>
  Effect.gen(function* () {
    const lazy = lazyRegistryLayer(registryWith({}));
    yield* Effect.gen(function* () {
      const bridge = yield* HqMirrorBridge.HqMirrorBridge;
      yield* bridge.start();
      yield* bridge.handle(event(THREAD, "provider-session.detached", detachEvent()));
      yield* drain;
    }).pipe(Effect.provide(bridgeWith(lazy)));
    expect(roomMessages(lazy.current())[0]).toMatchObject({
      id: `hq-mirror:detached:${String(THREAD)}:ps-1`,
      kind: "system",
      body: "session detached: crash",
      authorKey: "dsh",
    });
  }),
);

it.live("events from unindexed threads write nothing", () =>
  Effect.gen(function* () {
    const lazy = lazyRegistryLayer(registryWith({}));
    yield* Effect.gen(function* () {
      const bridge = yield* HqMirrorBridge.HqMirrorBridge;
      yield* bridge.start();
      yield* bridge.handle(
        event(ThreadId.make("mcp:stranger"), "message.updated", assistantMessage("msg-6", "hello")),
      );
      yield* drain;
    }).pipe(Effect.provide(bridgeWith(lazy)));
    expect(roomMessages(lazy.current())).toHaveLength(0);
    expect(lazy.written).toHaveLength(0);
  }),
);

it.live("the mirror never dispatches into the child thread", () =>
  Effect.gen(function* () {
    const lazy = lazyRegistryLayer(registryWith({}));
    yield* Effect.gen(function* () {
      const bridge = yield* HqMirrorBridge.HqMirrorBridge;
      yield* bridge.start();
      yield* bridge.handle(
        event(THREAD, "message.updated", assistantMessage("msg-7", "build passed")),
      );
      yield* bridge.handle(event(THREAD, "turn-item.updated", commandItem("completed")));
      yield* bridge.handle(event(THREAD, "provider-session.detached", detachEvent()));
      yield* drain;
    }).pipe(Effect.provide(bridgeWith(lazy)));
    expect(dispatched).toHaveLength(0);
    for (const patch of lazy.written) {
      expect(Object.keys(patch)).toEqual(["hqRegistry"]);
    }
  }),
);

it.live("client intent writes and mirror writes interleave without losing rows", () =>
  Effect.gen(function* () {
    const lazy = lazyRegistryLayer(registryWith({}));
    yield* Effect.gen(function* () {
      const bridge = yield* HqMirrorBridge.HqMirrorBridge;
      yield* bridge.start();
      const client = submitHqRegistryIntent({
        type: "postUserMessage",
        message: row("m-client"),
      }).pipe(Effect.provide(Layer.mergeAll(lazy.layer, hqServerLayer)));
      const mirrors = Effect.all(
        [
          bridge.handle(
            event(THREAD, "message.updated", assistantMessage("msg-8", "build passed")),
          ),
          bridge.handle(event(THREAD, "turn-item.updated", commandItem("completed"))),
        ],
        { concurrency: 2, discard: true },
      );
      yield* Effect.all([client, mirrors], { concurrency: 2, discard: true });
      yield* drain;
    }).pipe(Effect.provide(bridgeWith(lazy)));
    const ids = roomMessages(lazy.current()).map((candidate) => candidate.id);
    expect(ids).toContain("m-client");
    expect(ids).toContain(`hq-mirror:msg:${String(THREAD)}:msg-8`);
    expect(ids).toContain(`hq-mirror:item:${String(THREAD)}:item-1`);
    expect(ids).toHaveLength(3);
  }),
);

it.live("concurrent same-room mirror writes all land", () =>
  Effect.gen(function* () {
    const lazy = lazyRegistryLayer(registryWith({}));
    yield* Effect.gen(function* () {
      const bridge = yield* HqMirrorBridge.HqMirrorBridge;
      yield* bridge.start();
      yield* Effect.all(
        [
          bridge.handle(event(THREAD, "message.updated", assistantMessage("msg-9", "first"))),
          bridge.handle(event(THREAD, "turn-item.updated", fileChangeItem())),
          bridge.handle(event(THREAD, "provider-session.detached", detachEvent())),
        ],
        { concurrency: "unbounded", discard: true },
      );
      yield* drain;
    }).pipe(Effect.provide(bridgeWith(lazy)));
    const messages = roomMessages(lazy.current());
    expect(new Set(messages.map((candidate) => candidate.id)).size).toBe(3);
    expect(messages).toHaveLength(3);
  }),
);

it.live("a muted agent folds into one card per window", () =>
  Effect.gen(function* () {
    const mute = yield* freshMuteRow;
    const lazy = lazyRegistryLayer(registryWith({ messages: [mute] }));
    yield* Effect.gen(function* () {
      const bridge = yield* HqMirrorBridge.HqMirrorBridge;
      yield* bridge.start();
      yield* bridge.handle(
        event(THREAD, "message.updated", assistantMessage("msg-10", "build passed")),
      );
      yield* bridge.handle(event(THREAD, "turn-item.updated", commandItem("completed")));
      yield* drain;
    }).pipe(Effect.provide(bridgeWith(lazy)));
    const messages = roomMessages(lazy.current());
    expect(messages).toHaveLength(2);
    expect(messages[1]?.id?.startsWith(`hq-mirror:muted:${ROOM}:dsh:`)).toBe(true);
    expect(messages[1]).toMatchObject({
      kind: "activity",
      body: "muted: dsh activity folded",
      attention: false,
    });
    // The second folded event updated the same card, so only one write happened.
    expect(lazy.written).toHaveLength(1);
  }),
);

it.live("archive rides along past the room cap", () =>
  Effect.gen(function* () {
    const cases: Array<{ initial: number; fileRows: number }> = [
      { initial: 1999, fileRows: 0 },
      { initial: 2000, fileRows: 1 },
      { initial: 2001, fileRows: 2 },
    ];
    for (const testCase of cases) {
      const filler = Array.from({ length: testCase.initial }, (_, index) =>
        row(`f-${index}`, { createdAt: NOW_MS + index }),
      );
      const lazy = lazyRegistryLayer(registryWith({ messages: filler }));
      // Assertions stay inside the provided scope: layerTest's temp dir is removed when the
      // scope closes, so the archive file is only readable while the config layer is alive.
      yield* Effect.gen(function* () {
        const config = yield* ServerConfig.ServerConfig;
        const bridge = yield* HqMirrorBridge.HqMirrorBridge;
        yield* bridge.start();
        yield* bridge.handle(
          event(THREAD, "message.updated", assistantMessage("msg-11", "build passed")),
        );
        yield* drain;
        const messages = roomMessages(lazy.current());
        expect(messages).toHaveLength(2000);
        const archivePath = NodePath.join(config.stateDir, "hq-archive", `${ROOM}-2026-12.jsonl`);
        if (testCase.fileRows === 0) {
          expect(NodeFS.existsSync(archivePath)).toBe(false);
          expect(messages.at(-1)?.id).toBe(`hq-mirror:msg:${String(THREAD)}:msg-11`);
        } else {
          const lines = NodeFS.readFileSync(archivePath, "utf8").trim().split("\n");
          expect(lines).toHaveLength(testCase.fileRows);
          expect(JSON.parse(lines[0]!)).toMatchObject({ id: "f-0" });
          expect(messages.some((candidate) => candidate.id === "f-0")).toBe(false);
        }
      }).pipe(Effect.provide(bridgeWith(lazy)));
    }
  }),
);

it.live("the participant index rebuilds from settings changes", () =>
  Effect.gen(function* () {
    const changes = yield* Queue.unbounded<ServerSettings>();
    const lazy = lazyRegistryLayer(registryWith({ contexts: [] }), changes);
    yield* Effect.gen(function* () {
      const bridge = yield* HqMirrorBridge.HqMirrorBridge;
      const settings = yield* Settings.ServerSettingsService;
      yield* bridge.start();
      yield* bridge.handle(
        event(THREAD, "message.updated", assistantMessage("msg-12", "before index")),
      );
      yield* drain;
      expect(roomMessages(lazy.current())).toHaveLength(0);
      yield* settings.updateSettings({
        hqRegistry: registryWith({ contexts: [contextRow(THREAD)] }),
      });
      yield* drain;
      yield* bridge.handle(
        event(THREAD, "message.updated", assistantMessage("msg-13", "after index")),
      );
      yield* drain;
    }).pipe(Effect.provide(bridgeWith(lazy)));
    const bodies = roomMessages(lazy.current()).map((candidate) => candidate.body);
    expect(bodies).toEqual(["after index"]);
  }),
);

it.live("mirror rows carry the agentKey signature", () =>
  Effect.gen(function* () {
    const lazy = lazyRegistryLayer(registryWith({}));
    yield* Effect.gen(function* () {
      const bridge = yield* HqMirrorBridge.HqMirrorBridge;
      yield* bridge.start();
      yield* bridge.handle(
        event(THREAD, "message.updated", assistantMessage("msg-14", "build passed")),
      );
      yield* drain;
    }).pipe(Effect.provide(bridgeWith(lazy)));
    const decoded = yield* decodeMirrorRow(roomMessages(lazy.current())[0]);
    expect(decoded.authorKey).toBe("dsh");
    expect(decoded.authorThreadId).toBe(String(THREAD));
  }),
);
