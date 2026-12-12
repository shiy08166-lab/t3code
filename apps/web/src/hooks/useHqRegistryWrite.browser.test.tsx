import {
  EMPTY_HQ_REGISTRY,
  EnvironmentId,
  ThreadId,
  type HqAgentSetting,
  type HqRegistry,
  type HqRoomSetting,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../test/render";
import { hqRegistryWriteStoreFor } from "../state/hqRegistryWriteStore";
import { useHqRegistryWrite } from "./useHqRegistryWrite";

const state = vi.hoisted(() => ({
  send: vi.fn(),
  updateSettings: vi.fn(),
  settings: { hqRegistry: undefined as unknown },
  environmentId: undefined as unknown,
}));

vi.mock("../state/use-atom-command", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../state/use-atom-command")>()),
  useAtomCommand: () => state.send,
}));

vi.mock("./useSettings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./useSettings")>()),
  usePrimarySettings: (selector: (settings: unknown) => unknown) => selector(state.settings),
  useUpdatePrimarySettings: () => state.updateSettings,
}));

const agent = (key: string): HqAgentSetting => ({
  key,
  name: key.toUpperCase(),
  shortName: key,
  seatThreadId: ThreadId.make(`thread-${key}`),
  model: "model",
  color: "#000000",
});

const room = (id: string): HqRoomSetting => ({
  id,
  name: id,
  threadId: ThreadId.make(`thread-${id}`),
  kind: "group",
  memberKeys: [],
});

const fixture: HqRegistry = {
  ...EMPTY_HQ_REGISTRY,
  agents: [agent("a1")],
  rooms: [room("room-1")],
};

function Probe() {
  const writes = useHqRegistryWrite(state.environmentId as EnvironmentId);
  return (
    <div>
      <button onClick={() => void writes.submitIntent({ type: "addAgent", agent: agent("a2") })}>
        intent
      </button>
      <button
        onClick={() => void writes.submitMarkRead({ roomId: "room-1", messageId: "m1", at: 100 })}
      >
        mark
      </button>
      <span data-testid="agents">{writes.editable.agents.map((row) => row.key).join(",")}</span>
      <span data-testid="pending">{String(writes.pendingCount)}</span>
    </div>
  );
}

function resetProbe(): void {
  state.environmentId = EnvironmentId.make("env-test");
  state.settings = { hqRegistry: fixture };
  state.send.mockReset();
  state.updateSettings.mockReset();
  state.send.mockResolvedValue({ _tag: "Success", value: { accepted: true, revision: 1 } });
  hqRegistryWriteStoreFor(String(state.environmentId)).reset();
}

it("routes registry intents over the RPC command instead of a wholesale settings overwrite", async () => {
  resetProbe();
  await using screen = await render(<Probe />);
  await expect.element(screen.getByTestId("agents")).toHaveTextContent("a1");

  await screen.getByRole("button", { name: "intent" }).click();

  const call = state.send.mock.calls[0]?.[0] as {
    environmentId: unknown;
    input: { type: string; agent: { key: string } };
  };
  expect(call.environmentId).toBe(state.environmentId);
  expect(call.input.type).toBe("addAgent");
  expect(call.input.agent.key).toBe("a2");
  expect(state.updateSettings).not.toHaveBeenCalled();
});

it("shows the queued intent optimistically while the RPC round trip is pending", async () => {
  resetProbe();
  state.send.mockReturnValue(new Promise(() => undefined));
  await using screen = await render(<Probe />);
  await screen.getByRole("button", { name: "intent" }).click();
  await expect.element(screen.getByTestId("agents")).toHaveTextContent("a1,a2");
  await expect.element(screen.getByTestId("pending")).toHaveTextContent("1");
});

it("routes read marks over the markRead RPC, not a registry write", async () => {
  resetProbe();
  await using screen = await render(<Probe />);
  await screen.getByRole("button", { name: "mark" }).click();

  const call = state.send.mock.calls[0]?.[0] as {
    environmentId: unknown;
    input: { roomId: string; messageId: string; at: number };
  };
  expect(call.environmentId).toBe(state.environmentId);
  expect(call.input).toEqual({ roomId: "room-1", messageId: "m1", at: 100 });
  expect(state.updateSettings).not.toHaveBeenCalled();
});
