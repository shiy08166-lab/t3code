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
import * as Clock from "effect/Clock";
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
import * as HqHandlers from "./handlers.ts";
import { HqToolkit } from "./tools.ts";
import { HqDispatchService } from "./dispatch.ts";
import { bridgeOff, ClaudeMemClient } from "./ClaudeMemClient.ts";

const environmentId = EnvironmentId.make("environment:hq");
const DSH_SEAT = ThreadId.make("mcp:seat-dsh");
const CLAUDE_SEAT = ThreadId.make("mcp:seat-claude");
const NEWBIE_SEAT = ThreadId.make("mcp:seat-newbie");
const STRANGER_SEAT = ThreadId.make("mcp:seat-stranger");
const ROOM_THREAD = ThreadId.make("mcp:room-g1");

type GroupRoom = Extract<HqRegistry["rooms"][number], { readonly kind: "group" }>;

const GROUP_ROOM: GroupRoom = {
  id: "g1",
  kind: "group",
  name: "Group One",
  threadId: ROOM_THREAD,
  memberKeys: ["dsh", "newbie"],
  ownerKey: "dsh",
  observerKeys: ["claude"],
};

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
      seatThreadId: CLAUDE_SEAT,
      model: "claude-opus",
      color: "#d97706",
    },
    {
      key: "newbie",
      name: "Newbie",
      shortName: "Newbie",
      seatThreadId: NEWBIE_SEAT,
      model: "any",
      color: "#111111",
      admission: "pending",
    },
    // Admitted, but in no room: the plain "not a member" case.
    {
      key: "stranger",
      name: "Stranger",
      shortName: "Stranger",
      seatThreadId: STRANGER_SEAT,
      model: "any",
      color: "#222222",
    },
  ],
  rooms: [GROUP_ROOM],
  membershipRequests: [],
  tasks: [],
  contexts: [],
  internalMessages: [],
  events: [],
  observations: [],
};

const row = (
  overrides: Partial<HqMessageSetting> & Pick<HqMessageSetting, "id" | "authorKey">,
): HqMessageSetting => ({
  roomId: "g1",
  kind: "text",
  body: `body of ${overrides.id}`,
  mentions: [],
  createdAt: 1_000,
  delivery: "sent",
  attention: false,
  ...overrides,
});

const makeLayer = (registry: HqRegistry, callerThread: ThreadId) => {
  const written: Array<ServerSettingsPatch> = [];
  let current: HqRegistry = registry;
  return {
    written,
    layer: Layer.mergeAll(
      Layer.succeed(ClaudeMemClient, bridgeOff),
      ThreadCommandExecutor.layer,
      Layer.succeed(McpInvocationContext.McpInvocationContext, {
        environmentId,
        requestNamespace: "provider:hq",
        thread: {
          threadId: callerThread,
          providerSessionId: "provider:hq",
          providerInstanceId: ProviderInstanceId.make("codex"),
        },
        client: undefined,
        capabilities: new Set(["orchestration" as const]),
        issuedAt: 0,
      }),
      Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadShell: () => Effect.succeed(liveThreadShell(callerThread)),
      }),
      Layer.mock(Settings.ServerSettingsService)({
        getSettings: Effect.sync(() => ({ hqRegistry: current }) as unknown as ServerSettings),
        updateSettings: (patch: ServerSettingsPatch) =>
          Effect.sync(() => {
            written.push(patch);
            if (patch.hqRegistry !== undefined) current = patch.hqRegistry;
            return { hqRegistry: current } as unknown as ServerSettings;
          }),
      }),
    ),
  };
};

// Server-side services the HQ handlers resolve: the projection store behind the read
// fallback and presence queries, the crypto for ids, and the state directory the room-log
// archive writes to. The provider-session tables mirror migrations 055_OrchestrationV2 +
// OrchestrationV2/ProviderSessionBindings (+ Foundation driver/instance columns).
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

const serverLayer = Layer.mergeAll(
  NodeCrypto.layer,
  ServerConfig.layerTest(process.cwd(), { prefix: "t3-hq-log-" }).pipe(
    Layer.provide(NodeServices.layer),
  ),
  presenceTables,
).pipe(Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })));

/**
 * Build the HQ toolkit once per test so every call shares one settings mock, one
 * sqlite file and one state directory.
 */
const openToolkit = <R, E, RX>(layer: Layer.Layer<R, E, RX>) =>
  Effect.gen(function* () {
    const context = yield* Layer.build(
      McpToolAccess.HandlersLayer.layer(HqHandlers.layer).pipe(
        Layer.provideMerge(layer),
        Layer.provideMerge(serverLayer),
        // The toolkit declares HqDispatchService; these room-log tests never dispatch, so a
        // stub that would die if called is enough to satisfy it.
        Layer.provideMerge(
          Layer.succeed(HqDispatchService, {
            dispatchTask: () => Effect.die("dispatch is not expected in roomLog tests"),
            cancel: () => Effect.die("dispatch is not expected in roomLog tests"),
          }),
        ),
      ),
    );
    const toolkit = yield* HqToolkit.pipe(Effect.provide(context));
    return { context, toolkit };
  });

/** Run one tool call to its last part and return that part's result (the failure when a handler refuses). */
const collect = <A, E, R, EX, RX>(effect: Effect.Effect<Stream.Stream<A, E, R>, EX, RX>) =>
  effect.pipe(
    Stream.unwrap,
    Stream.runCollect,
    Effect.map((parts) => (parts.at(-1) as unknown as { result?: unknown } | undefined)?.result),
  );

it.effect("t3_hq_post records a seat's message in the room log", () =>
  Effect.gen(function* () {
    const { written, layer } = makeLayer(baseRegistry, DSH_SEAT);
    const { context, toolkit } = yield* openToolkit(layer);
    const result = yield* toolkit
      .handle("t3_hq_post", { environmentId, roomId: "g1", body: "hello room" })
      .pipe(collect, Effect.provide(context));
    expect(result).toMatchObject({
      accepted: true,
      agentKey: "dsh",
      roomId: "g1",
      kind: "text",
      duplicate: false,
    });
    const posted = result as { messageId: string; createdAt: number };
    expect(posted.messageId).toMatch(/^msg-[0-9a-f-]{36}$/);
    expect(written).toHaveLength(1);
    expect(written[0]?.hqRegistry?.messages).toEqual([
      {
        id: posted.messageId,
        roomId: "g1",
        authorKey: "dsh",
        authorThreadId: "mcp:seat-dsh",
        kind: "text",
        body: "hello room",
        mentions: [],
        createdAt: posted.createdAt,
        delivery: "sent",
        attention: false,
      },
    ]);
  }),
);

it.effect("t3_hq_post marks a post with mentions as a mention and keeps the reply link", () =>
  Effect.gen(function* () {
    const { written, layer } = makeLayer(baseRegistry, DSH_SEAT);
    const { context, toolkit } = yield* openToolkit(layer);
    const result = yield* toolkit
      .handle("t3_hq_post", {
        environmentId,
        roomId: "g1",
        body: "over to you",
        replyToId: "msg-earlier",
        mentions: [" claude ", "claude", ""],
      })
      .pipe(collect, Effect.provide(context));
    expect(result).toMatchObject({ accepted: true, kind: "mention" });
    expect(written[0]?.hqRegistry?.messages?.[0]).toMatchObject({
      kind: "mention",
      replyToId: "msg-earlier",
      mentions: ["claude"],
    });
  }),
);

it.effect(
  "t3_hq_post rejects observers, pending admissions, non-members and unknown rooms without writing",
  () =>
    Effect.gen(function* () {
      const observer = makeLayer(baseRegistry, CLAUDE_SEAT);
      const observerHq = yield* openToolkit(observer.layer);
      const refused = yield* observerHq.toolkit
        .handle("t3_hq_post", { environmentId, roomId: "g1", body: "from the observer" })
        .pipe(collect, Effect.provide(observerHq.context));
      expect(refused).toMatchObject({
        code: "invalid_request",
        message:
          "claude is not a member of Group One; request membership with t3_hq_membership_request",
      });
      expect(observer.written).toHaveLength(0);

      const pending = makeLayer(baseRegistry, NEWBIE_SEAT);
      const pendingHq = yield* openToolkit(pending.layer);
      const waiting = yield* pendingHq.toolkit
        .handle("t3_hq_post", { environmentId, roomId: "g1", body: "let me in" })
        .pipe(collect, Effect.provide(pendingHq.context));
      expect(waiting).toMatchObject({
        code: "invalid_request",
        message: "your seat's admission is pending; wait for the user to admit it before posting",
      });
      expect(pending.written).toHaveLength(0);

      const outsider = makeLayer(baseRegistry, STRANGER_SEAT);
      const outsiderHq = yield* openToolkit(outsider.layer);
      const denied = yield* outsiderHq.toolkit
        .handle("t3_hq_post", { environmentId, roomId: "g1", body: "anyone?" })
        .pipe(collect, Effect.provide(outsiderHq.context));
      expect(denied).toMatchObject({
        code: "invalid_request",
        message:
          "stranger is not a member of Group One; request membership with t3_hq_membership_request",
      });
      expect(outsider.written).toHaveLength(0);

      const unknown = makeLayer(baseRegistry, DSH_SEAT);
      const unknownHq = yield* openToolkit(unknown.layer);
      const missing = yield* unknownHq.toolkit
        .handle("t3_hq_post", { environmentId, roomId: "nope", body: "hello?" })
        .pipe(collect, Effect.provide(unknownHq.context));
      expect(missing).toMatchObject({
        code: "invalid_request",
        message: "room nope is not an HQ room",
      });
      expect(unknown.written).toHaveLength(0);
    }),
);

it.effect("t3_hq_post refuses a muted seat", () =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const muted: HqRegistry = {
      ...baseRegistry,
      messages: [
        row({
          id: "mute-1",
          authorKey: "dsh",
          kind: "system",
          body: "Muted",
          action: "mute",
          targetKey: "dsh",
          createdAt: now - 1_000,
        }),
      ],
    };
    const { written, layer } = makeLayer(muted, DSH_SEAT);
    const { context, toolkit } = yield* openToolkit(layer);
    const refused = yield* toolkit
      .handle("t3_hq_post", { environmentId, roomId: "g1", body: "still here" })
      .pipe(collect, Effect.provide(context));
    expect(refused).toMatchObject({
      code: "invalid_request",
      message: "DeepSeek Harness is muted in Group One for up to 10 minutes",
    });
    expect(written).toHaveLength(0);
  }),
);

it.effect("t3_hq_post floods: the moderator mutes the seat instead of recording the post", () =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const flood: HqRegistry = {
      ...baseRegistry,
      // No owner: the registry moderator is Claude, an observer here, so the record falls back to "system".
      moderator: { agentKey: "claude" },
      rooms: [
        {
          id: "g1",
          kind: "group",
          name: "Group One",
          threadId: ROOM_THREAD,
          memberKeys: ["dsh", "newbie"],
          observerKeys: ["claude"],
        },
      ],
      messages: Array.from({ length: 6 }, (_, index) =>
        row({ id: `f-${index}`, authorKey: "dsh", createdAt: now - 5_000 + index * 100 }),
      ),
    };
    const { written, layer } = makeLayer(flood, DSH_SEAT);
    const { context, toolkit } = yield* openToolkit(layer);
    const refused = yield* toolkit
      .handle("t3_hq_post", { environmentId, roomId: "g1", body: "and another" })
      .pipe(collect, Effect.provide(context));
    expect(refused).toMatchObject({
      code: "invalid_request",
      message:
        "DeepSeek Harness posted more than 6 messages in 60 seconds; the moderator muted it in Group One for 10 minutes",
    });
    expect(written).toHaveLength(1);
    const messages = written[0]?.hqRegistry?.messages ?? [];
    expect(messages).toHaveLength(7);
    const mute = messages.at(-1);
    expect(mute).toMatchObject({
      authorKey: "system",
      roomId: "g1",
      kind: "system",
      action: "mute",
      targetKey: "dsh",
      attention: false,
    });
    expect(mute?.id).toMatch(/^mute-[0-9a-f-]{36}$/);
    expect(mute?.body).toBe(
      "Muted DeepSeek Harness in Group One for 10 minutes: more than 6 posts in 60 seconds.",
    );
    expect(messages.some((message) => message.body === "and another")).toBe(false);
  }),
);

it.effect("t3_hq_post ignores posts older than the flood window", () =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const stale: HqRegistry = {
      ...baseRegistry,
      messages: Array.from({ length: 6 }, (_, index) =>
        row({ id: `old-${index}`, authorKey: "dsh", createdAt: now - 120_000 + index * 100 }),
      ),
    };
    const { written, layer } = makeLayer(stale, DSH_SEAT);
    const { context, toolkit } = yield* openToolkit(layer);
    const posted = yield* toolkit
      .handle("t3_hq_post", { environmentId, roomId: "g1", body: "fresh start" })
      .pipe(collect, Effect.provide(context));
    expect(posted).toMatchObject({ accepted: true });
    expect(written[0]?.hqRegistry?.messages).toHaveLength(7);
  }),
);

it.effect("t3_hq_post is idempotent per clientRef", () =>
  Effect.gen(function* () {
    const { written, layer } = makeLayer(baseRegistry, DSH_SEAT);
    const { context, toolkit } = yield* openToolkit(layer);
    const post = () =>
      toolkit
        .handle("t3_hq_post", {
          environmentId,
          roomId: "g1",
          body: "retry me",
          clientRef: "attempt-1",
        })
        .pipe(collect, Effect.provide(context));
    const first = (yield* post()) as { messageId: string; duplicate: boolean };
    const second = (yield* post()) as { messageId: string; duplicate: boolean };
    expect(first.messageId).toBe("msg-g1-dsh-attempt-1");
    expect(first.duplicate).toBe(false);
    expect(second.messageId).toBe("msg-g1-dsh-attempt-1");
    expect(second.duplicate).toBe(true);
    expect(written).toHaveLength(1);
    expect(written[0]?.hqRegistry?.messages).toHaveLength(1);
  }),
);

it.effect("t3_hq_post needs a seat thread", () =>
  Effect.gen(function* () {
    const { written, layer } = makeLayer(baseRegistry, ThreadId.make("mcp:seat-nobody"));
    const { context, toolkit } = yield* openToolkit(layer);
    const refused = yield* toolkit
      .handle("t3_hq_post", { environmentId, roomId: "g1", body: "who am I" })
      .pipe(collect, Effect.provide(context));
    expect(refused).toMatchObject({
      code: "invalid_request",
      message: "caller thread is not an HQ seat",
    });
    expect(written).toHaveLength(0);
  }),
);

const logged: HqRegistry = {
  ...baseRegistry,
  readMarks: { g1: "m1" },
  messages: [
    row({ id: "m1", authorKey: "user", body: "hello team", createdAt: 10 }),
    row({ id: "m2", authorKey: "dsh", body: "hi user", createdAt: 20, mentions: ["claude"] }),
    row({ id: "m3", authorKey: "system", kind: "system", body: "Muted nobody", createdAt: 30 }),
    row({ id: "m4", authorKey: "claude", body: "not mine", createdAt: 15 }),
  ],
};

it.effect("t3_hq_read serves the room log with author names and the caller's read position", () =>
  Effect.gen(function* () {
    const { layer } = makeLayer(logged, DSH_SEAT);
    const { context, toolkit } = yield* openToolkit(layer);
    const result = yield* toolkit
      .handle("t3_hq_read", { environmentId, roomId: "g1" })
      .pipe(collect, Effect.provide(context));
    expect(result).toMatchObject({
      source: "log",
      callerSeat: { key: "dsh", isCaller: true },
      rooms: [{ id: "g1", kind: "group", memberKeys: ["dsh", "newbie"], callerRole: "owner" }],
      messages: [
        {
          id: "m1",
          roomId: "g1",
          authorKey: "user",
          authorName: "User",
          kind: "text",
          body: "hello team",
          createdAt: 10,
        },
        {
          id: "m4",
          roomId: "g1",
          authorKey: "claude",
          authorName: "Claude Code",
          body: "not mine",
          createdAt: 15,
        },
        {
          id: "m2",
          roomId: "g1",
          authorKey: "dsh",
          authorName: "DeepSeek Harness",
          body: "hi user",
          mentions: ["claude"],
          createdAt: 20,
        },
        {
          id: "m3",
          roomId: "g1",
          authorKey: "system",
          authorName: "System",
          kind: "system",
          createdAt: 30,
        },
      ],
      roomState: [
        {
          roomId: "g1",
          moderatorKey: "dsh",
          mutedKeys: [],
          offlineMembers: ["dsh", "newbie"],
          lastReadId: "m1",
          unreadCount: 2,
        },
      ],
    });
    expect((result as { projection?: unknown }).projection).toBeUndefined();
  }),
);

it.effect("t3_hq_read honours since (id or timestamp) and limit", () =>
  Effect.gen(function* () {
    const { layer } = makeLayer(logged, DSH_SEAT);
    const { context, toolkit } = yield* openToolkit(layer);
    const read = (params: { since?: string; limit?: number }) =>
      toolkit.handle("t3_hq_read", { environmentId, roomId: "g1", ...params }).pipe(
        collect,
        Effect.map((result) =>
          (result as { messages: Array<{ id: string }> }).messages.map((m) => m.id),
        ),
        Effect.provide(context),
      );
    expect(yield* read({ since: "m1" })).toEqual(["m4", "m2", "m3"]);
    expect(yield* read({ since: "15" })).toEqual(["m4", "m2", "m3"]);
    expect(yield* read({ since: "missing" })).toEqual(["m1", "m4", "m2", "m3"]);
    expect(yield* read({ limit: 2 })).toEqual(["m2", "m3"]);
    expect(yield* read({ limit: 10_000 })).toEqual(["m1", "m4", "m2", "m3"]);
    expect(yield* read({ limit: 0 })).toEqual(["m1", "m4", "m2", "m3"]);
  }),
);

it.effect("t3_hq_read scopes a seat to its own rooms when no roomId is given", () =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const registry: HqRegistry = {
      ...logged,
      rooms: [
        ...logged.rooms,
        {
          id: "d1",
          kind: "direct",
          name: "Claude",
          threadId: ThreadId.make("mcp:room-d1"),
          agentKey: "claude",
        },
      ],
      messages: [
        ...(logged.messages ?? []),
        row({
          id: "mute-2",
          authorKey: "host",
          kind: "system",
          body: "Muted",
          action: "mute",
          targetKey: "newbie",
          createdAt: now - 60_000,
        }),
      ],
    };
    const { layer } = makeLayer(registry, DSH_SEAT);
    const { context, toolkit } = yield* openToolkit(layer);
    const result = yield* toolkit
      .handle("t3_hq_read", { environmentId })
      .pipe(collect, Effect.provide(context));
    const read = result as {
      source: string;
      messages: unknown[];
      roomState: Array<Record<string, unknown>>;
    };
    expect(read.source).toBe("log");
    expect(read.messages).toHaveLength(5);
    // dsh is in g1 but not in claude's direct room d1: a seat sees only its own rooms.
    expect(read.roomState).toHaveLength(1);
    expect(read.roomState[0]).toMatchObject({
      roomId: "g1",
      moderatorKey: "dsh",
      mutedKeys: ["newbie"],
    });
  }),
);

it.effect("t3_hq_read gives a seat that is in no room an empty scope when no roomId is given", () =>
  Effect.gen(function* () {
    const registry: HqRegistry = {
      ...logged,
      rooms: [
        ...logged.rooms,
        {
          id: "d1",
          kind: "direct",
          name: "Claude",
          threadId: ThreadId.make("mcp:room-d1"),
          agentKey: "claude",
        },
      ],
    };
    const { layer } = makeLayer(registry, STRANGER_SEAT);
    const { context, toolkit } = yield* openToolkit(layer);
    const result = yield* toolkit
      .handle("t3_hq_read", { environmentId })
      .pipe(collect, Effect.provide(context));
    const read = result as { messages: unknown[]; roomState: unknown[] };
    expect(read.messages).toHaveLength(0);
    expect(read.roomState).toHaveLength(0);
  }),
);

it.effect("t3_hq_read refuses a caller that is not a registered seat", () =>
  Effect.gen(function* () {
    const registry: HqRegistry = {
      ...logged,
      rooms: [
        ...logged.rooms,
        {
          id: "d1",
          kind: "direct",
          name: "Claude",
          threadId: ThreadId.make("mcp:room-d1"),
          agentKey: "claude",
        },
      ],
    };
    // R6: a thread that is not any agent's seat has no HQ credentials and reads nothing.
    const { layer } = makeLayer(registry, ThreadId.make("mcp:user-thread"));
    const { context, toolkit } = yield* openToolkit(layer);
    const result = yield* toolkit
      .handle("t3_hq_read", { environmentId })
      .pipe(collect, Effect.provide(context));
    expect(result).toMatchObject({
      code: "invalid_request",
      message: "caller thread is not an HQ seat",
    });
  }),
);

it.effect("t3_hq_read refuses a dispatched work thread that is not a seat", () =>
  Effect.gen(function* () {
    // A Step 8 dispatch child (server:hq-dispatch:<taskId>) carries no seat either.
    const { layer } = makeLayer(logged, ThreadId.make("server:hq-dispatch:t1"));
    const { context, toolkit } = yield* openToolkit(layer);
    const result = yield* toolkit
      .handle("t3_hq_read", { environmentId, roomId: "g1" })
      .pipe(collect, Effect.provide(context));
    expect(result).toMatchObject({
      code: "invalid_request",
      message: "caller thread is not an HQ seat",
    });
  }),
);

it.effect("t3_hq_read falls back to the room thread projection only for rooms without a log", () =>
  Effect.gen(function* () {
    const { layer } = makeLayer(baseRegistry, DSH_SEAT);
    const { context, toolkit } = yield* openToolkit(layer);
    const sql = yield* SqlClient.SqlClient.pipe(Effect.provide(context));
    yield* sql`CREATE TABLE orchestration_v2_projection_messages (
      message_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      run_id TEXT,
      node_id TEXT,
      role TEXT NOT NULL,
      streaming INTEGER,
      created_at TEXT NOT NULL,
      payload_json TEXT
    )`;
    const insert = (
      id: string,
      thread: string,
      role: string,
      createdAt: string,
      text: string | null,
    ) =>
      sql`INSERT INTO orchestration_v2_projection_messages (message_id, thread_id, role, streaming, created_at, payload_json)
          VALUES (${id}, ${thread}, ${role}, 0, ${createdAt}, ${JSON.stringify(text === null ? { tool: "x" } : { text })})`;
    yield* insert("p-empty", "mcp:room-g1", "assistant", "2026-01-01T12:00:00.000Z", null);
    yield* insert("p-b", "mcp:room-g1", "assistant", "2026-01-02T12:00:00.000Z", "second");
    yield* insert("p-a", "mcp:room-g1", "user", "2026-01-01T12:00:01.000Z", "first");
    yield* insert("p-other", "mcp:other-room", "user", "2026-01-01T12:00:00.000Z", "elsewhere");

    const projected = yield* toolkit
      .handle("t3_hq_read", { environmentId, roomId: "g1" })
      .pipe(collect, Effect.provide(context));
    expect(projected).toMatchObject({
      source: "projection",
      messages: [],
      projection: [
        {
          id: "p-a",
          role: "user",
          text: "first",
          createdAt: Date.parse("2026-01-01T12:00:01.000Z"),
        },
        {
          id: "p-b",
          role: "assistant",
          text: "second",
          createdAt: Date.parse("2026-01-02T12:00:00.000Z"),
        },
      ],
    });

    // Once the log has a row, the projection is not consulted.
    const withLog = makeLayer(
      { ...baseRegistry, messages: [row({ id: "m1", authorKey: "dsh", createdAt: 5 })] },
      DSH_SEAT,
    );
    const logHq = yield* openToolkit(withLog.layer);
    const fromLog = yield* logHq.toolkit
      .handle("t3_hq_read", { environmentId, roomId: "g1" })
      .pipe(collect, Effect.provide(logHq.context));
    expect(fromLog).toMatchObject({ source: "log", messages: [{ id: "m1" }] });
    expect((fromLog as { projection?: unknown }).projection).toBeUndefined();
  }),
);

it.effect("t3_hq_read lets observers read but keeps non-members and unknown rooms out", () =>
  Effect.gen(function* () {
    const observer = makeLayer(logged, CLAUDE_SEAT);
    const observerHq = yield* openToolkit(observer.layer);
    const read = yield* observerHq.toolkit
      .handle("t3_hq_read", { environmentId, roomId: "g1" })
      .pipe(collect, Effect.provide(observerHq.context));
    expect(read).toMatchObject({ source: "log", rooms: [{ id: "g1", callerRole: "observer" }] });

    const outsider = makeLayer(
      { ...logged, rooms: [{ ...GROUP_ROOM, memberKeys: ["dsh"] }] },
      NEWBIE_SEAT,
    );
    const outsiderHq = yield* openToolkit(outsider.layer);
    const refused = yield* outsiderHq.toolkit
      .handle("t3_hq_read", { environmentId, roomId: "g1" })
      .pipe(collect, Effect.provide(outsiderHq.context));
    expect(refused).toMatchObject({
      code: "invalid_request",
      message: "newbie is not in Group One; request membership first",
    });

    const missing = yield* observerHq.toolkit
      .handle("t3_hq_read", { environmentId, roomId: "nope" })
      .pipe(collect, Effect.provide(observerHq.context));
    expect(missing).toMatchObject({
      code: "invalid_request",
      message: "room nope is not an HQ room",
    });
  }),
);

it.effect(
  "a membership request in an open room is admitted at once and recorded by the moderator",
  () =>
    Effect.gen(function* () {
      const { written, layer } = makeLayer({ ...baseRegistry, joinPolicy: "open" }, CLAUDE_SEAT);
      const { context, toolkit } = yield* openToolkit(layer);
      const requested = yield* toolkit
        .handle("t3_hq_membership_request", { environmentId, roomId: "g1" })
        .pipe(collect, Effect.provide(context));
      expect(requested).toMatchObject({
        accepted: true,
        agentKey: "claude",
        roomId: "g1",
        pendingCount: 0,
        autoApproved: true,
      });
      const stored = written[0]?.hqRegistry;
      expect(stored?.membershipRequests[0]).toMatchObject({
        agentKey: "claude",
        roomId: "g1",
        state: "approved",
      });
      expect(stored?.rooms[0]).toMatchObject({
        kind: "group",
        memberKeys: ["dsh", "newbie", "claude"],
      });
      expect(stored?.events[0]).toMatchObject({ roomId: "g1", kind: "approval", actorId: "user" });
      expect(stored?.events[0]?.payloadRef).toMatch(/^membership:/);
      expect(stored?.messages?.[0]).toMatchObject({
        roomId: "g1",
        authorKey: "dsh",
        kind: "system",
        action: "auto-approve",
        targetKey: "claude",
        attention: false,
      });
      expect(stored?.messages?.[0]?.body).toBe(
        "Auto-approved Claude Code's request to join Group One: the join policy admits it.",
      );
    }),
);

it.effect(
  "a membership request in an invite room stays pending and writes no moderator record",
  () =>
    Effect.gen(function* () {
      const { written, layer } = makeLayer(baseRegistry, CLAUDE_SEAT);
      const { context, toolkit } = yield* openToolkit(layer);
      const requested = yield* toolkit
        .handle("t3_hq_membership_request", { environmentId, roomId: "g1" })
        .pipe(collect, Effect.provide(context));
      expect(requested).toMatchObject({ accepted: true, agentKey: "claude", pendingCount: 1 });
      expect((requested as { autoApproved?: boolean }).autoApproved).toBeUndefined();
      const stored = written[0]?.hqRegistry;
      expect(stored?.membershipRequests[0]).toMatchObject({ agentKey: "claude", state: "pending" });
      expect(stored?.messages).toBeUndefined();
    }),
);

it.effect("a task status change is logged, and a failure asks the moderator to retry", () =>
  Effect.gen(function* () {
    const withTask: HqRegistry = {
      ...baseRegistry,
      tasks: [
        {
          id: "tk-1",
          title: "Ship it",
          roomId: "g1",
          agentKey: "dsh",
          status: "running",
          createdBy: "user",
        },
      ],
    };
    const { written, layer } = makeLayer(withTask, DSH_SEAT);
    const { context, toolkit } = yield* openToolkit(layer);
    const failed = yield* toolkit
      .handle("t3_hq_task_update", { environmentId, taskId: "tk-1", status: "failed" })
      .pipe(collect, Effect.provide(context));
    expect(failed).toMatchObject({ accepted: true, taskId: "tk-1", status: "failed" });
    expect(written).toHaveLength(1);
    const stored = written[0]?.hqRegistry;
    expect(stored?.tasks[0]?.status).toBe("failed");
    expect(stored?.events).toHaveLength(1);
    expect(stored?.messages).toHaveLength(2);
    expect(stored?.messages?.[0]).toMatchObject({
      roomId: "g1",
      authorKey: "system",
      kind: "system",
    });
    expect(stored?.messages?.[0]?.body).toBe(
      "Task Ship it moved from running to failed by DeepSeek Harness.",
    );
    expect(stored?.messages?.[1]).toMatchObject({
      roomId: "g1",
      authorKey: "dsh",
      kind: "system",
      action: "retry",
      attention: false,
    });
    expect(stored?.messages?.[1]?.body).toBe(
      "Task tk-1 failed (attempt 1). Retry 1 of 2: try another member or model.",
    );
  }),
);

it.effect("a task that keeps running is logged without a moderator record", () =>
  Effect.gen(function* () {
    // approved -> running needs a provider run on either side (HQ_TASK_TRANSITIONS).
    const withTask: HqRegistry = {
      ...baseRegistry,
      tasks: [
        {
          id: "tk-1",
          title: "Ship it",
          roomId: "g1",
          agentKey: "dsh",
          status: "approved",
          createdBy: "user",
          providerRef: "provider:hq:run-1",
        },
      ],
    };
    const { written, layer } = makeLayer(withTask, DSH_SEAT);
    const { context, toolkit } = yield* openToolkit(layer);
    const moved = yield* toolkit
      .handle("t3_hq_task_update", { environmentId, taskId: "tk-1", status: "running" })
      .pipe(collect, Effect.provide(context));
    expect(moved).toMatchObject({ accepted: true, status: "running" });
    const messages = written[0]?.hqRegistry?.messages ?? [];
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ authorKey: "system", kind: "system" });
    expect(messages[0]?.action).toBeUndefined();
    expect(messages[0]?.body).toBe(
      "Task Ship it moved from approved to running by DeepSeek Harness.",
    );
  }),
);
