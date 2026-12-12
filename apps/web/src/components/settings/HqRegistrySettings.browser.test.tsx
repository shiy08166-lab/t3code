import {
  EMPTY_HQ_REGISTRY,
  EnvironmentId,
  ThreadId,
  type HqAgentSetting,
  type HqRegistry,
  type HqRoomSetting,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { hqRegistryWriteStoreFor } from "../../state/hqRegistryWriteStore";
import { HqRegistrySettingsPanel } from "./HqRegistrySettings";

const state = vi.hoisted(() => ({
  send: vi.fn(),
  updateSettings: vi.fn(),
  settings: { hqRegistry: undefined as unknown },
  environmentId: undefined as unknown,
}));

vi.mock("gt-react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("gt-react")>()),
  useGT: () => (key: string) => key,
  msg: (key: string) => key,
}));

vi.mock("../../state/use-atom-command", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/use-atom-command")>()),
  useAtomCommand: () => state.send,
}));

vi.mock("../../hooks/useSettings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../hooks/useSettings")>()),
  usePrimarySettings: (selector: (settings: unknown) => unknown) => selector(state.settings),
  useUpdatePrimarySettings: () => state.updateSettings,
}));

vi.mock("../../state/environments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/environments")>()),
  usePrimaryEnvironmentId: () => state.environmentId,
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

function resetProbe(): void {
  state.environmentId = EnvironmentId.make("env-test");
  state.settings = { hqRegistry: fixture };
  state.send.mockReset();
  state.updateSettings.mockReset();
  state.send.mockResolvedValue({ _tag: "Success", value: { accepted: true, revision: 1 } });
  hqRegistryWriteStoreFor(String(state.environmentId)).reset();
}

it("submits the contact form as an addAgent RPC intent instead of overwriting the registry", async () => {
  resetProbe();
  await using screen = await render(<HqRegistrySettingsPanel />);

  await userEvent.type(screen.getByLabelText("Contact key"), "t-agent");
  await userEvent.type(screen.getByLabelText("Contact display name"), "T Agent");
  await userEvent.type(screen.getByLabelText("Contact thread id"), "thread-t-agent");
  // Each section (contacts/tasks/instances) has its own "Add" button; the contact form
  // comes first in DOM order.
  await screen.getByRole("button", { name: "Add", exact: true }).first().click();

  expect(state.send).toHaveBeenCalledOnce();
  const call = state.send.mock.calls[0]?.[0] as {
    environmentId: unknown;
    input: { type: string; agent: { key: string; name: string } };
  };
  expect(call.environmentId).toBe(state.environmentId);
  expect(call.input.type).toBe("addAgent");
  expect(call.input.agent.key).toBe("t-agent");
  expect(call.input.agent.name).toBe("T Agent");
  expect(state.updateSettings).not.toHaveBeenCalled();
});

it("submits the reset button as a resetRegistry RPC intent instead of overwriting the registry", async () => {
  resetProbe();
  await using screen = await render(<HqRegistrySettingsPanel />);

  await screen.getByRole("button", { name: "Reset", exact: true }).click();

  expect(state.send).toHaveBeenCalledOnce();
  const call = state.send.mock.calls[0]?.[0] as {
    environmentId: unknown;
    input: { type: string };
  };
  expect(call.environmentId).toBe(state.environmentId);
  expect(call.input.type).toBe("resetRegistry");
  expect(state.updateSettings).not.toHaveBeenCalled();
});
