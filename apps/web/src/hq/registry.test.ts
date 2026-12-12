import { EMPTY_HQ_REGISTRY, ThreadId, type HqRegistry } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  HQ_AGENTS,
  HQ_ROOMS,
  hqRegistryCreateGroup,
  hqRegistryOpenDirectRoom,
  hqRegistryRestartRoomSession,
  hqRegistryToEditable,
  resolveHqRegistry,
  type HqAgent,
} from "./registry";

describe("hqRegistryRestartRoomSession", () => {
  it("points only the restarted room at a fresh seat and keeps its log", () => {
    const group = hqRegistryCreateGroup(EMPTY_HQ_REGISTRY, [], "Room");
    const room = group.rooms[0];
    if (room === undefined) throw new Error("expected the created room");
    const restarted = hqRegistryRestartRoomSession(group, room.id);
    const next = restarted.rooms[0];
    if (next === undefined) throw new Error("expected the restarted room");
    expect(next.threadId).not.toBe(room.threadId);
    expect(next.threadId.startsWith("mcp:")).toBe(true);
    expect(next.id).toBe(room.id);
    expect(next.name).toBe(room.name);
    expect(hqRegistryRestartRoomSession(group, "missing-room")).toBe(group);
  });

  it("leaves a direct room's seat thread untouched (it is the contact's live thread)", () => {
    const agent: HqAgent = {
      key: "claude",
      name: "Claude Code",
      shortName: "Claude",
      seatThreadId: ThreadId.make("mcp:seat-claude"),
      model: "claude-opus",
      color: "#d97706",
    };
    const withDirect = hqRegistryOpenDirectRoom(EMPTY_HQ_REGISTRY, agent);
    const room = withDirect.rooms[0];
    if (room === undefined) throw new Error("expected the direct room");
    expect(room.kind).toBe("direct");
    expect(room.threadId).toBe(agent.seatThreadId);
    const restarted = hqRegistryRestartRoomSession(withDirect, room.id);
    expect(restarted).toBe(withDirect);
    expect(restarted.rooms[0]?.threadId).toBe(agent.seatThreadId);
  });
});

describe("resolveHqRegistry capabilityTags defaults (Step 2)", () => {
  it("fills the built-in per-provider default tags when the user set none", () => {
    const view = resolveHqRegistry(null);
    const byKey = new Map(view.agents.map((agent) => [agent.key, agent.capabilityTags]));
    expect(byKey.get("dsh")).toEqual(["code", "review", "orchestration"]);
    expect(byKey.get("claude")).toEqual(["code", "review", "reasoning"]);
    expect(byKey.get("opencode")).toEqual(["code", "review"]);
    expect(byKey.get("codex")).toEqual(["code", "review"]);
  });

  it("falls back to the generic default for a bring-your-own contact", () => {
    const byo: HqAgent = {
      key: "byo",
      name: "BYO",
      shortName: "B",
      seatThreadId: ThreadId.make("mcp:byo"),
      model: "m",
      color: "#000000",
    };
    // A room the BYO contact lives in; the built-in rooms' members are all absent from this
    // roster, so they are ghosts and would fall the view back to the built-in registry.
    const rooms = hqRegistryOpenDirectRoom(EMPTY_HQ_REGISTRY, byo).rooms;
    const view = resolveHqRegistry({ ...EMPTY_HQ_REGISTRY, agents: [byo], rooms });
    expect(view.agents.find((agent) => agent.key === "byo")?.capabilityTags).toEqual(["code"]);
  });

  it("keeps user-edited capabilityTags instead of overwriting them", () => {
    const edited: HqAgent = { ...HQ_AGENTS[1]!, capabilityTags: ["review"] };
    const view = resolveHqRegistry({ ...EMPTY_HQ_REGISTRY, agents: [edited], rooms: HQ_ROOMS });
    expect(view.agents.find((agent) => agent.key === "claude")?.capabilityTags).toEqual(["review"]);
  });
});

describe("hqRegistryToEditable revision and mark-read stamps", () => {
  const dsh: HqAgent = {
    key: "dsh",
    name: "DeepSeek Harness",
    shortName: "DSH",
    seatThreadId: ThreadId.make("mcp:seat-dsh"),
    model: "deepseek-v4",
    color: "#4356ff",
  };

  it("carries the write revision and keeps only live-room `at` stamps", () => {
    const saved: HqRegistry = {
      ...EMPTY_HQ_REGISTRY,
      agents: [dsh],
      rooms: [
        {
          id: "g1",
          name: "Room",
          threadId: ThreadId.make("mcp:seat-g1"),
          kind: "group",
          memberKeys: ["dsh"],
        },
      ],
      revision: 7,
      readMarkAt: { g1: 123, "gone-room": 999 },
    };
    const editable = hqRegistryToEditable(saved);
    expect(editable.revision).toBe(7);
    // A stamp for a room that left the view is not carried into the editable snapshot.
    expect(editable.readMarkAt).toEqual({ g1: 123 });
  });
});

describe("resolveHqRegistry ghost rooms", () => {
  const dsh: HqAgent = {
    key: "dsh",
    name: "DeepSeek Harness",
    shortName: "DSH",
    seatThreadId: ThreadId.make("mcp:seat-dsh"),
    model: "deepseek-v4",
    color: "#4356ff",
  };

  it("drops a group whose members are all gone and leaves the rest alone", () => {
    const saved: HqRegistry = {
      ...EMPTY_HQ_REGISTRY,
      agents: [dsh],
      rooms: [
        {
          id: "ghost",
          name: "Ghost",
          threadId: ThreadId.make("mcp:seat-ghost"),
          kind: "group",
          memberKeys: ["gone-1", "gone-2"],
        },
        {
          id: "live",
          name: "Live",
          threadId: ThreadId.make("mcp:seat-live"),
          kind: "group",
          memberKeys: ["gone-1", "dsh"],
        },
        {
          id: "open",
          name: "Open",
          threadId: ThreadId.make("mcp:seat-open"),
          kind: "group",
          memberKeys: [],
        },
        {
          id: "dm-live",
          name: "DM",
          threadId: ThreadId.make("mcp:seat-dm-live"),
          kind: "direct",
          agentKey: "dsh",
        },
        {
          id: "dm-gone",
          name: "DM gone",
          threadId: ThreadId.make("mcp:seat-dm-gone"),
          kind: "direct",
          agentKey: "gone-1",
        },
      ],
    };
    const view = resolveHqRegistry(saved);
    // "ghost" is the item-7 rule; "dm-gone" is the pre-existing direct-room rule; a group
    // with no members at all is open, not a ghost, and a live member keeps the room.
    expect(view.rooms.map((room) => room.id).sort()).toEqual(["dm-live", "live", "open"]);
  });
});
