import {
  EMPTY_HQ_REGISTRY,
  ThreadId,
  type HqAgentSetting,
  type HqMessageSetting,
  type HqRegistry,
  type HqRegistryIntent,
  type HqRoomSetting,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  applyHqIntent,
  applyHqPendingEdits,
  hqBuildPendingEdit,
  hqMintRestartRoom,
  hqPendingEditLanded,
  type HqEditPayload,
} from "./hqRegistryIntents";

const agent = (key: string, extra: Partial<HqAgentSetting> = {}): HqAgentSetting => ({
  key,
  name: key.toUpperCase(),
  shortName: key,
  seatThreadId: ThreadId.make(`thread-${key}`),
  model: "model",
  color: "#000000",
  ...extra,
});

const room = (id: string, extra: { name?: string } = {}): HqRoomSetting => ({
  id,
  name: extra.name ?? id,
  threadId: ThreadId.make(`thread-${id}`),
  kind: "group",
  memberKeys: [],
});

const message = (id: string, extra: Partial<HqMessageSetting> = {}): HqMessageSetting => ({
  id,
  roomId: "room-1",
  authorKey: "user",
  kind: "text",
  body: id,
  mentions: [],
  createdAt: 1,
  delivery: "sent",
  attention: false,
  ...extra,
});

const base: HqRegistry = {
  ...EMPTY_HQ_REGISTRY,
  agents: [agent("a1")],
  rooms: [room("room-1")],
};

const intentPayload = (intent: HqRegistryIntent): HqEditPayload => ({
  kind: "intent",
  intent,
});

const markReadPayload = (roomId: string, messageId: string, at: number): HqEditPayload => ({
  kind: "markRead",
  input: { roomId, messageId, at },
});

describe("applyHqIntent", () => {
  it("adds an agent and upserts an existing key without duplicating", () => {
    const added = applyHqIntent(base, { type: "addAgent", agent: agent("a2") });
    expect(added.agents.map((row) => row.key)).toEqual(["a1", "a2"]);
    const upserted = applyHqIntent(base, {
      type: "addAgent",
      agent: agent("a1", { name: "RENAMED" }),
    });
    expect(upserted.agents).toHaveLength(1);
    expect(upserted.agents[0]?.name).toBe("RENAMED");
  });

  it("appends posted messages and dedupes appendInternalMessage replays by id", () => {
    const withMessage = applyHqIntent(
      { ...base, messages: [] },
      { type: "postUserMessage", message: message("m1") },
    );
    expect(withMessage.messages).toHaveLength(1);

    const busBase: HqRegistry = {
      ...base,
      internalMessages: [],
      // appendInternalMessage only accepts traffic from a real context of the same agent
      // (contracts hqRegistryAppendInternalMessage), so the fixture needs one.
      contexts: [
        { id: "ctx-1", agentKey: "a1", threadId: ThreadId.make("thread-ctx-1"), status: "idle" },
      ],
    };
    const first = applyHqIntent(busBase, {
      type: "appendInternalMessage",
      message: {
        id: "im-1",
        agentKey: "a1",
        fromContextId: "ctx-1",
        kind: "message",
        body: "hello",
        ts: 10,
      },
    });
    expect(first.internalMessages).toHaveLength(1);
    const replayed = applyHqIntent(first, {
      type: "appendInternalMessage",
      message: {
        id: "im-1",
        agentKey: "a1",
        fromContextId: "ctx-1",
        kind: "message",
        body: "hello",
        ts: 10,
      },
    });
    expect(replayed.internalMessages).toHaveLength(1);
  });

  it("resetRegistry clears rows but keeps the revision", () => {
    const cleared = applyHqIntent({ ...base, revision: 41 }, { type: "resetRegistry" });
    expect(cleared.agents).toHaveLength(0);
    expect(cleared.rooms).toHaveLength(0);
    expect(cleared.revision).toBe(41);
  });

  it("setJoinPolicy and setWhitelist write registry-level fields", () => {
    const policy = applyHqIntent(base, { type: "setJoinPolicy", policy: "whitelist" });
    expect(policy.joinPolicy).toBe("whitelist");
    const whitelist = applyHqIntent(base, { type: "setWhitelist", keys: ["claude"] });
    expect(whitelist.whitelist).toEqual(["claude"]);
  });

  it("renameRoom on a missing room is a no-op", () => {
    const renamed = applyHqIntent(base, { type: "renameRoom", roomId: "ghost", name: "x" });
    expect(renamed).toEqual(base);
  });

  it("restartRoomSession mints through the artifact or the registry helper", () => {
    const restarted = applyHqIntent(base, { type: "restartRoomSession", roomId: "room-1" });
    expect(restarted.rooms[0]?.threadId).not.toBe(base.rooms[0]?.threadId);

    const viaArtifact = applyHqIntent(
      base,
      { type: "restartRoomSession", roomId: "room-1" },
      { room: { ...room("room-1"), name: "minted" } },
    );
    expect(viaArtifact.rooms[0]?.name).toBe("minted");
  });
});

describe("applyHqPendingEdits", () => {
  it("replays queued edits in FIFO order", () => {
    const forwards = [
      hqBuildPendingEdit("e1", base, intentPayload({ type: "addAgent", agent: agent("a2") })),
      hqBuildPendingEdit("e2", base, intentPayload({ type: "removeAgent", agentKey: "a2" })),
    ];
    expect(applyHqPendingEdits(base, forwards).agents.map((row) => row.key)).toEqual(["a1"]);

    const reversed = [
      hqBuildPendingEdit("e1", base, intentPayload({ type: "removeAgent", agentKey: "a2" })),
      hqBuildPendingEdit("e2", base, intentPayload({ type: "addAgent", agent: agent("a2") })),
    ];
    expect(applyHqPendingEdits(base, reversed).agents.map((row) => row.key)).toEqual(["a1", "a2"]);
  });
});

describe("hqBuildPendingEdit", () => {
  it("derives row anchors for state-changing intents", () => {
    const edit = hqBuildPendingEdit(
      "e1",
      base,
      intentPayload({ type: "addAgent", agent: agent("a2") }),
    );
    expect(edit.anchors).toBeDefined();
    // addAgent also mutates the group-room membership and creates the agent's direct room
    // (contracts hqRegistryAddAgent), so every planned row gets an anchor.
    const keys = edit.anchors?.map((anchor) => anchor.key) ?? [];
    expect(keys).toContain("agents:a2");
    expect(new Set(keys).size).toBe(keys.length);
    expect(edit.attempts).toBe(0);
  });

  it("gives ack-class intents and markRead payloads no anchors", () => {
    const reset = hqBuildPendingEdit("e1", base, intentPayload({ type: "resetRegistry" }));
    expect(reset.anchors).toBeUndefined();
    const mark = hqBuildPendingEdit("e2", base, markReadPayload("room-1", "m1", 5));
    expect(mark.anchors).toBeUndefined();
  });
});

describe("hqPendingEditLanded", () => {
  it("drops an edit whose planned rows the base already mirrors", () => {
    const edit = hqBuildPendingEdit(
      "e1",
      base,
      intentPayload({ type: "addAgent", agent: agent("a2") }),
    );
    const mirrored = applyHqIntent(base, { type: "addAgent", agent: agent("a2") });
    expect(hqPendingEditLanded(edit, 0, [edit], mirrored)).toBe(true);
    expect(hqPendingEditLanded(edit, 0, [edit], base)).toBe(false);
  });

  it("treats a later queued edit reaching the base as superseding an earlier one", () => {
    const edit1 = hqBuildPendingEdit(
      "e1",
      base,
      intentPayload({ type: "setCapabilityTags", agentKey: "a1", capabilityTags: ["old"] }),
    );
    const edit2 = hqBuildPendingEdit(
      "e2",
      base,
      intentPayload({ type: "setCapabilityTags", agentKey: "a1", capabilityTags: ["new"] }),
    );
    const server: HqRegistry = {
      ...base,
      agents: [agent("a1", { capabilityTags: ["new"] })],
    };
    expect(hqPendingEditLanded(edit1, 0, [edit1, edit2], server)).toBe(true);
    expect(hqPendingEditLanded(edit2, 1, [edit1, edit2], server)).toBe(true);
  });

  it("keeps the later edit when only the earlier plan is mirrored (FIFO safety)", () => {
    const edit1 = hqBuildPendingEdit(
      "e1",
      base,
      intentPayload({ type: "setCapabilityTags", agentKey: "a1", capabilityTags: ["old"] }),
    );
    const edit2 = hqBuildPendingEdit(
      "e2",
      base,
      intentPayload({ type: "setCapabilityTags", agentKey: "a1", capabilityTags: ["new"] }),
    );
    const server: HqRegistry = {
      ...base,
      agents: [agent("a1", { capabilityTags: ["old"] })],
    };
    expect(hqPendingEditLanded(edit1, 0, [edit1, edit2], server)).toBe(true);
    expect(hqPendingEditLanded(edit2, 1, [edit1, edit2], server)).toBe(false);
    expect(applyHqPendingEdits(server, [edit2]).agents[0]?.capabilityTags).toEqual(["new"]);
  });

  it("lands an acked edit once the base revision catches up", () => {
    const edit = hqBuildPendingEdit(
      "e1",
      base,
      intentPayload({ type: "addAgent", agent: agent("a2") }),
    );
    edit.ackedRevision = 3;
    expect(hqPendingEditLanded(edit, 0, [edit], { ...base, revision: 2 })).toBe(false);
    expect(hqPendingEditLanded(edit, 0, [edit], { ...base, revision: 3 })).toBe(true);
  });

  it("lands no-op intents at once but holds ack-class intents until ack", () => {
    const noop = hqBuildPendingEdit(
      "e1",
      base,
      intentPayload({ type: "removeAgent", agentKey: "ghost" }),
    );
    expect(hqPendingEditLanded(noop, 0, [noop], base)).toBe(true);

    const reset = hqBuildPendingEdit("e2", base, intentPayload({ type: "resetRegistry" }));
    expect(hqPendingEditLanded(reset, 0, [reset], base)).toBe(false);
    reset.ackedRevision = 7;
    expect(hqPendingEditLanded(reset, 0, [reset], { ...base, revision: 7 })).toBe(true);
  });

  it("tracks markRead by readMark and by readMarkAt", () => {
    const edit = hqBuildPendingEdit("e1", base, markReadPayload("room-1", "m1", 10));
    expect(hqPendingEditLanded(edit, 0, [edit], base)).toBe(false);
    const byMark: HqRegistry = { ...base, readMarks: { "room-1": "m1" } };
    expect(hqPendingEditLanded(edit, 0, [edit], byMark)).toBe(true);
    const byAt: HqRegistry = {
      ...base,
      readMarks: { "room-1": "m0" },
      readMarkAt: { "room-1": 10 },
    };
    expect(hqPendingEditLanded(edit, 0, [edit], byAt)).toBe(true);
    const staleAt: HqRegistry = {
      ...base,
      readMarks: { "room-1": "m0" },
      readMarkAt: { "room-1": 9 },
    };
    expect(hqPendingEditLanded(edit, 0, [edit], staleAt)).toBe(false);
  });
});

describe("hqMintRestartRoom", () => {
  it("mints a fresh session row for group rooms and no-ops direct rooms", () => {
    const minted = hqMintRestartRoom(base, "room-1");
    expect(minted?.threadId).not.toBe(base.rooms[0]?.threadId);

    const direct: HqRegistry = {
      ...EMPTY_HQ_REGISTRY,
      agents: [agent("a1")],
      rooms: [
        {
          id: "dm-1",
          name: "dm",
          threadId: ThreadId.make("thread-dm-1"),
          kind: "direct",
          agentKey: "a1",
        },
      ],
    };
    expect(hqMintRestartRoom(direct, "dm-1")).toBeUndefined();
    expect(hqMintRestartRoom(base, "ghost")).toBeUndefined();
  });
});
