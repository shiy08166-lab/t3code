import {
  EMPTY_HQ_REGISTRY,
  HQ_UNPROVISIONED_SEAT_THREAD_ID,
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

it("submits setModerator as an RPC intent when a moderator is picked", async () => {
  resetProbe();
  await using screen = await render(<HqRegistrySettingsPanel />);

  // A5: the switch hint is visible before the pick so the user sees the blast radius.
  await expect
    .element(
      screen.getByText(
        "Changing the moderator affects future rounds only; rounds already running keep theirs.",
      ),
    )
    .toBeVisible();
  await screen.getByRole("combobox", { name: "Moderator contact" }).click();
  await screen.getByRole("option", { name: "A1" }).click();

  expect(state.send).toHaveBeenCalledOnce();
  const call = state.send.mock.calls[0]?.[0] as {
    environmentId: unknown;
    input: { type: string; agentKey: unknown };
  };
  expect(call.environmentId).toBe(state.environmentId);
  expect(call.input.type).toBe("setModerator");
  expect(call.input.agentKey).toBe("a1");
  expect(state.updateSettings).not.toHaveBeenCalled();
});

it("commits moderator model and prompt profile overrides through setModerator intents", async () => {
  resetProbe();
  state.settings = { hqRegistry: { ...fixture, moderator: { agentKey: "a1" } } };
  await using screen = await render(<HqRegistrySettingsPanel />);

  await userEvent.type(screen.getByLabelText("Moderator model"), "glm-5");
  await userEvent.type(screen.getByLabelText("Moderator prompt profile"), "planner");
  // Blurring the profile field commits the whole triple in one later intent.
  await userEvent.tab();

  expect(state.send).toHaveBeenCalledTimes(2);
  const last = state.send.mock.calls[1]?.[0] as {
    environmentId: unknown;
    input: {
      type: string;
      agentKey: string;
      model?: string;
      promptProfile?: string;
    };
  };
  expect(last.environmentId).toBe(state.environmentId);
  expect(last.input.type).toBe("setModerator");
  expect(last.input.agentKey).toBe("a1");
  expect(last.input.model).toBe("glm-5");
  expect(last.input.promptProfile).toBe("planner");
  expect(state.updateSettings).not.toHaveBeenCalled();
});

it("commits edited capability tags through a setCapabilityTags intent", async () => {
  resetProbe();
  await using screen = await render(<HqRegistrySettingsPanel />);

  await userEvent.fill(screen.getByLabelText("Capability tags a1"), "code, deep-review");
  await userEvent.tab();

  expect(state.send).toHaveBeenCalledOnce();
  const call = state.send.mock.calls[0]?.[0] as {
    environmentId: unknown;
    input: { type: string; agentKey: string; capabilityTags: readonly string[] };
  };
  expect(call.environmentId).toBe(state.environmentId);
  expect(call.input.type).toBe("setCapabilityTags");
  expect(call.input.agentKey).toBe("a1");
  expect(call.input.capabilityTags).toEqual(["code", "deep-review"]);
  expect(state.updateSettings).not.toHaveBeenCalled();
});

it("registers a bring-your-own contact without pasting a seat thread id", async () => {
  resetProbe();
  await using screen = await render(<HqRegistrySettingsPanel />);

  await userEvent.type(screen.getByLabelText("Contact key"), "t-agent");
  await userEvent.type(screen.getByLabelText("Contact display name"), "T Agent");
  const addButton = screen.getByRole("button", { name: "Add", exact: true }).first();
  await expect.element(addButton).toBeEnabled();
  await addButton.click();

  expect(state.send).toHaveBeenCalledOnce();
  const call = state.send.mock.calls[0]?.[0] as {
    environmentId: unknown;
    input: { type: string; agent: { key: string; seatThreadId: string } };
  };
  expect(call.environmentId).toBe(state.environmentId);
  expect(call.input.type).toBe("addAgent");
  expect(call.input.agent.key).toBe("t-agent");
  expect(call.input.agent.seatThreadId).toBe(HQ_UNPROVISIONED_SEAT_THREAD_ID);
  expect(state.updateSettings).not.toHaveBeenCalled();
});

it("registers an acp contact and surfaces the visible phase-2 dispatch hint", async () => {
  resetProbe();
  await using screen = await render(<HqRegistrySettingsPanel />);

  await screen.getByRole("combobox", { name: "Contact transport" }).click();
  await screen.getByRole("option", { name: "acp" }).click();
  // AC-12: the phase-2 limitation is shown immediately, not silently swallowed later.
  await expect
    .element(
      screen.getByText(
        "acp, cli-bridge and http contacts speak in rooms through their seat; headless dispatch for them is phase 2, so HQ shows an unsupported-transport notice instead of dispatching silently.",
      ),
    )
    .toBeVisible();
  await userEvent.type(screen.getByLabelText("Contact key"), "t-acp");
  await userEvent.type(screen.getByLabelText("Contact display name"), "T ACP");
  await screen.getByRole("button", { name: "Add", exact: true }).first().click();

  expect(state.send).toHaveBeenCalledOnce();
  const call = state.send.mock.calls[0]?.[0] as {
    environmentId: unknown;
    input: { type: string; agent: { key: string; transport: string } };
  };
  expect(call.environmentId).toBe(state.environmentId);
  expect(call.input.type).toBe("addAgent");
  expect(call.input.agent.key).toBe("t-acp");
  expect(call.input.agent.transport).toBe("acp");
  expect(state.updateSettings).not.toHaveBeenCalled();
});

it("reflects a fixture seat thread as a provisioned moderator seat", async () => {
  resetProbe();
  state.settings = { hqRegistry: { ...fixture, moderator: { agentKey: "a1" } } };
  await using screen = await render(<HqRegistrySettingsPanel />);

  await expect.element(screen.getByText("Seat thread thread-a1")).toBeVisible();
  const row = screen.getByText("Moderator seat").element().closest("[data-moderator-seat]");
  expect(row?.getAttribute("data-moderator-seat")).toBe("provisioned");
});

it("reflects an unprovisioned moderator seat as auto-bootstrap", async () => {
  resetProbe();
  const unprovisioned: HqAgentSetting = {
    ...agent("a1"),
    seatThreadId: ThreadId.make(HQ_UNPROVISIONED_SEAT_THREAD_ID),
  };
  state.settings = {
    hqRegistry: { ...fixture, agents: [unprovisioned], moderator: { agentKey: "a1" } },
  };
  await using screen = await render(<HqRegistrySettingsPanel />);

  await expect
    .element(screen.getByText("Seat auto-provisions on first use; no manual thread id needed."))
    .toBeVisible();
  const row = screen.getByText("Moderator seat").element().closest("[data-moderator-seat]");
  expect(row?.getAttribute("data-moderator-seat")).toBe("auto");
});

it("falls back to the host seat and its auto-provisioning when no moderator is set", async () => {
  resetProbe();
  await using screen = await render(<HqRegistrySettingsPanel />);

  await expect
    .element(
      screen.getByText(
        "The host seat moderates by default; HQ provisions moderator seats automatically.",
      ),
    )
    .toBeVisible();
  const row = screen.getByText("Moderator seat").element().closest("[data-moderator-seat]");
  expect(row?.getAttribute("data-moderator-seat")).toBe("host");
});
