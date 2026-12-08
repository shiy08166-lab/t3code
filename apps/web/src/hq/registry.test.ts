import { EMPTY_HQ_REGISTRY, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  HQ_AGENTS,
  HQ_ROOMS,
  hqRegistryCreateGroup,
  hqRegistryOpenDirectRoom,
  hqRegistryRestartRoomSession,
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
    const view = resolveHqRegistry({ ...EMPTY_HQ_REGISTRY, agents: [byo], rooms: HQ_ROOMS });
    expect(view.agents.find((agent) => agent.key === "byo")?.capabilityTags).toEqual(["code"]);
  });

  it("keeps user-edited capabilityTags instead of overwriting them", () => {
    const edited: HqAgent = { ...HQ_AGENTS[1]!, capabilityTags: ["review"] };
    const view = resolveHqRegistry({ ...EMPTY_HQ_REGISTRY, agents: [edited], rooms: HQ_ROOMS });
    expect(view.agents.find((agent) => agent.key === "claude")?.capabilityTags).toEqual(["review"]);
  });
});
