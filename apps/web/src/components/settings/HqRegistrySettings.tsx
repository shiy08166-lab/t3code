import {
  HQ_UNPROVISIONED_SEAT_THREAD_ID,
  ThreadId,
  type HqAgentTransport,
} from "@t3tools/contracts";
import { msg } from "gt-react";
import { Fragment, useState } from "react";
import { useGT } from "gt-react";

import {
  HQ_TASK_TRANSITIONS,
  hqAgentCapabilities,
  hqAgentCapabilityTags,
  hqAgentTransport,
  hqInternalMessagesForAgent,
  hqMembershipRequestsForRoom,
  hqRoomParentOptions,
  hqRoomRole,
  hqRoomTree,
} from "../../hq/registry";
import { useHqRegistryWrite } from "../../hooks/useHqRegistryWrite";
import { usePrimaryEnvironmentId } from "../../state/environments";
import type {
  HqAgent,
  HqContext,
  HqInternalMessage,
  HqMembershipRequest,
  HqRoom,
  HqTask,
} from "../../hq/registry";
import { m } from "../../i18n/messages";
import { randomUUID } from "../../lib/utils";
import { HqMachineSelect } from "../hq/HqMachineSelect";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";

// Module scope: impure id/timestamp generation stays out of the component
// render scope (react purity rule).
const buildInternalMessage = (
  agentKey: string,
  fromContextId: string,
  toContextId: string | undefined,
  kind: HqInternalMessage["kind"],
  body: string,
): HqInternalMessage => ({
  id: randomUUID(),
  agentKey,
  fromContextId,
  ...(toContextId === undefined ? {} : { toContextId }),
  kind,
  body,
  ts: Date.now(),
});

const TOP_LEVEL = "";
const ROOM_ONLY = "";
const NO_PARENT = msg("Top level");
const NO_AGENT = msg("Room only");
const NO_MODERATOR = msg("Host seat");
// Step 17: the add-contact form offers every contract transport; mcp-seat is the only
// one with headless dispatch today (the rest are visible phase-2 placeholders).
const HQ_AGENT_TRANSPORTS: readonly HqAgentTransport[] = ["mcp-seat", "acp", "cli-bridge", "http"];

/**
 * C2: an invitation is filed by the user from the settings page, so the requester is
 * always "user" here; agent-originated requests would arrive through the seat.
 */
const buildMembershipRequest = (roomId: string, agentKey: string): HqMembershipRequest => ({
  id: randomUUID(),
  roomId,
  agentKey,
  requestedBy: "user",
  state: "pending",
  ts: Date.now(),
});

/**
 * C2: a subgroup starts without a native thread; the placeholder id keeps the room
 * model total and is replaced by the real thread once the room is used.
 */
const buildSubroom = (
  name: string,
  parentRoomId: string | undefined,
  memberKeys: readonly string[],
): HqRoom => ({
  id: name,
  kind: "group",
  name,
  threadId: ThreadId.make("mcp:" + randomUUID()),
  ...(parentRoomId === undefined ? {} : { parentRoomId }),
  memberKeys: [...memberKeys],
});
const TASK_STATUS_LABELS: Readonly<Record<HqTask["status"], string>> = {
  proposed: msg("Proposed"),
  approved: msg("Approved"),
  running: msg("Running"),
  waiting_approval: msg("Waiting approval"),
  blocked: msg("Blocked"),
  done: msg("Done"),
  failed: msg("Failed"),
  cancelled: msg("Cancelled"),
};
const CONTEXT_STATUS_LABELS: Readonly<Record<HqContext["status"], string>> = {
  idle: msg("Idle"),
  running: msg("Running"),
  stopped: msg("Stopped"),
};
const INTERNAL_KIND_LABELS: Readonly<Record<HqInternalMessage["kind"], string>> = {
  message: msg("Message"),
  delegation: msg("Delegation"),
  result: msg("Result"),
};
const BUS_BROADCAST = msg("Broadcast");
const BUS_NO_FROM = msg("Pick a sender");

function NameField({
  value,
  label,
  onCommit,
}: {
  value: string;
  label: string;
  onCommit: (next: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  const commit = () => {
    const next = draft.trim();
    if (next.length === 0) {
      setDraft(value);
      return;
    }
    if (next !== value) onCommit(next);
  };
  return (
    <Input
      aria-label={label}
      className="w-52"
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") commit();
        if (event.key === "Escape") setDraft(value);
      }}
    />
  );
}

/**
 * A1: the field starts from the contact's effective tags (the built-in per-provider
 * default when the user set none) and commits a comma-separated edit; clearing it
 * stores an explicit empty list, which is a real state the capability matcher sees.
 */
function TagsField({
  value,
  label,
  onCommit,
}: {
  value: readonly string[];
  label: string;
  onCommit: (next: readonly string[]) => void;
}) {
  const joined = value.join(", ");
  const [draft, setDraft] = useState(joined);
  const commit = () => {
    const next = draft
      .split(",")
      .map((tag) => tag.trim())
      .filter((tag) => tag.length > 0);
    if (next.join(", ") !== joined) onCommit(next);
  };
  return (
    <Input
      aria-label={label}
      className="w-44"
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") commit();
        if (event.key === "Escape") setDraft(joined);
      }}
    />
  );
}

/**
 * C2/C3: the HQ contact registry lives in host settings, so a user can rename or remove
 * contacts and rooms, and nest rooms into a tree, without editing JSON. The built-in four
 * contacts stay the fallback.
 */
export function HqRegistrySettingsPanel() {
  const gt = useGT();
  // Step 5: every edit queues one intent (settings keep replace-the-built-in semantics,
  // so no materializeBuiltIn here). `editable` stays the raw registry + queued writes.
  const {
    editable: registry,
    error: writeError,
    submitIntent,
  } = useHqRegistryWrite(usePrimaryEnvironmentId());
  const tree = hqRoomTree(registry.rooms);
  const [newAgentKey, setNewAgentKey] = useState("");
  const [newAgentName, setNewAgentName] = useState("");
  const [newAgentThread, setNewAgentThread] = useState("");
  const [newAgentTransport, setNewAgentTransport] = useState<HqAgentTransport>("mcp-seat");
  const addAgent = () => {
    const key = newAgentKey.trim();
    const name = newAgentName.trim();
    if (key.length === 0 || name.length === 0) return;
    const thread = newAgentThread.trim();
    const agent: HqAgent = {
      key,
      name,
      shortName: name.slice(0, 1).toUpperCase(),
      // Step 17: the seat thread is optional — a blank field registers the contact as
      // unprovisioned and HQ bootstraps its seat automatically on first dispatch.
      seatThreadId: ThreadId.make(thread.length > 0 ? thread : HQ_UNPROVISIONED_SEAT_THREAD_ID),
      model: "",
      color: "#4a7ba7",
      transport: newAgentTransport,
      admission: "admitted",
    };
    submitIntent({ type: "addAgent", agent });
    setNewAgentKey("");
    setNewAgentName("");
    setNewAgentThread("");
    setNewAgentTransport("mcp-seat");
  };
  const [newTaskTitle, setNewTaskTitle] = useState("");
  const [newTaskRoomId, setNewTaskRoomId] = useState(registry.rooms[0]?.id ?? "");
  const [newTaskAgentKey, setNewTaskAgentKey] = useState(ROOM_ONLY);
  // Per-task dispatch refs typed before picking "running": running is only real
  // with a dispatch record, so the state machine rejects the move without one.
  const [taskDispatchRefs, setTaskDispatchRefs] = useState<Readonly<Record<string, string>>>({});
  const addTask = () => {
    const title = newTaskTitle.trim();
    if (title.length === 0 || newTaskRoomId.length === 0) return;
    const task: HqTask = {
      id: randomUUID(),
      title,
      roomId: newTaskRoomId,
      status: "proposed",
      ...(newTaskAgentKey.length > 0 ? { agentKey: newTaskAgentKey } : {}),
    };
    submitIntent({ type: "upsertTask", task });
    setNewTaskTitle("");
  };
  const [newContextAgentKey, setNewContextAgentKey] = useState(registry.agents[0]?.key ?? "");
  const [newContextName, setNewContextName] = useState("");
  const [newContextThread, setNewContextThread] = useState("");
  const [newContextWorkdir, setNewContextWorkdir] = useState("");
  const [newContextBranch, setNewContextBranch] = useState("");
  const addContext = () => {
    const name = newContextName.trim();
    const thread = newContextThread.trim();
    if (name.length === 0 || thread.length === 0 || newContextAgentKey.length === 0) return;
    const workdir = newContextWorkdir.trim();
    const branch = newContextBranch.trim();
    // The instance name is its id (spec §5): human-readable, unique per registry.
    const context: HqContext = {
      id: name,
      agentKey: newContextAgentKey,
      threadId: ThreadId.make(thread),
      status: "idle",
      ...(workdir.length > 0 ? { workdir } : {}),
      ...(branch.length > 0 ? { branch } : {}),
    };
    submitIntent({ type: "upsertContext", context });
    setNewContextName("");
    setNewContextThread("");
    setNewContextWorkdir("");
    setNewContextBranch("");
  };
  const [newRoomName, setNewRoomName] = useState("");
  const [newRoomParent, setNewRoomParent] = useState(TOP_LEVEL);
  const [newRoomMembers, setNewRoomMembers] = useState<readonly string[]>([]);
  const newRoomId = newRoomName.trim();
  // Creating must never silently overwrite an existing room with the same id.
  const newRoomIdTaken = registry.rooms.some((room) => room.id === newRoomId);
  const addRoom = () => {
    if (newRoomId.length === 0 || newRoomIdTaken) return;
    submitIntent({
      type: "createRoom",
      room: buildSubroom(
        newRoomId,
        newRoomParent === TOP_LEVEL ? undefined : newRoomParent,
        newRoomMembers,
      ),
    });
    setNewRoomName("");
    setNewRoomParent(TOP_LEVEL);
    setNewRoomMembers([]);
  };
  const [invitePick, setInvitePick] = useState<Record<string, string>>({});
  const invite = (roomId: string) => {
    const agentKey = invitePick[roomId];
    if (!agentKey) return;
    submitIntent({
      type: "requestRoomMembership",
      request: buildMembershipRequest(roomId, agentKey),
    });
    setInvitePick((current) => ({ ...current, [roomId]: "" }));
  };
  const [busFromId, setBusFromId] = useState("");
  const [busToId, setBusToId] = useState("");
  const [busKind, setBusKind] = useState<HqInternalMessage["kind"]>("message");
  const [busBody, setBusBody] = useState("");
  const busFrom = registry.contexts.find((context) => context.id === busFromId);
  // Recipients stay inside the sender's identity: the bus never crosses identities.
  const busTargets = busFrom
    ? registry.contexts.filter(
        (context) => context.agentKey === busFrom.agentKey && context.id !== busFrom.id,
      )
    : [];
  const sendInternal = () => {
    const body = busBody.trim();
    if (!busFrom || body.length === 0) return;
    const message = buildInternalMessage(
      busFrom.agentKey,
      busFrom.id,
      busToId.length > 0 ? busToId : undefined,
      busKind,
      body,
    );
    submitIntent({ type: "appendInternalMessage", message });
    setBusBody("");
  };
  const busFeed = busFrom
    ? hqInternalMessagesForAgent(registry.internalMessages, busFrom.agentKey)
    : registry.internalMessages.slice().sort((left, right) => right.ts - left.ts);

  // A5: model/profile overrides tune one contact's moderating, so picking a new moderator
  // resets them (the fields remount from the saved record); the whole triple always
  // commits as a single setModerator intent because the record is replaced, not merged.
  const moderatorAgentKey = registry.moderator?.agentKey ?? "";
  const moderatorAgent = registry.agents.find((agent) => agent.key === moderatorAgentKey);
  const moderatorSeatState =
    moderatorAgent === undefined
      ? "host"
      : moderatorAgent.seatThreadId === HQ_UNPROVISIONED_SEAT_THREAD_ID
        ? "auto"
        : "provisioned";
  const [moderatorModelDraft, setModeratorModelDraft] = useState(registry.moderator?.model ?? "");
  const [moderatorPromptProfileDraft, setModeratorPromptProfileDraft] = useState(
    registry.moderator?.promptProfile ?? "",
  );
  const commitModeratorFields = () => {
    if (moderatorAgentKey.length === 0) return;
    const model = moderatorModelDraft.trim();
    const promptProfile = moderatorPromptProfileDraft.trim();
    if (
      model === (registry.moderator?.model ?? "") &&
      promptProfile === (registry.moderator?.promptProfile ?? "")
    ) {
      return;
    }
    submitIntent({
      type: "setModerator",
      agentKey: moderatorAgentKey,
      ...(model.length > 0 ? { model } : {}),
      ...(promptProfile.length > 0 ? { promptProfile } : {}),
    });
  };
  const selectModerator = (agentKey: string | null) => {
    if (agentKey === (registry.moderator?.agentKey ?? null)) return;
    submitIntent({ type: "setModerator", agentKey });
  };

  return (
    <SettingsPageContainer>
      {writeError !== null ? (
        <div
          role="alert"
          data-hq-write-error
          className="border-b border-destructive/30 bg-destructive/10 px-4 py-2 text-xs text-destructive"
        >
          {gt("A contact or room change failed to save")}: {writeError}
        </div>
      ) : null}
      <SettingsSection id="hq-contacts" title={gt("Contacts")}>
        {registry.agents.length === 0 ? (
          <SettingsRow
            title={gt("No contacts")}
            description={gt(
              "HQ shows its built-in contacts until at least one contact is added back.",
            )}
          />
        ) : (
          registry.agents.map((agent) => (
            <SettingsRow
              key={agent.key}
              title={agent.name}
              description={
                (agent.model || gt("No model set")) +
                " · " +
                hqAgentTransport(agent) +
                " · " +
                (hqAgentCapabilities(agent).approvals ? gt("Approvals") : gt("No approvals")) +
                " · " +
                (hqAgentCapabilities(agent).selfEdit === "harness-native"
                  ? gt("Self-edit")
                  : gt("No self-edit")) +
                (agent.seatThreadId === HQ_UNPROVISIONED_SEAT_THREAD_ID
                  ? " · " + gt("Seat auto-provisions")
                  : "")
              }
              control={
                <div className="flex items-center gap-2">
                  <NameField
                    label={gt("Contact name") + " " + agent.key}
                    value={agent.name}
                    onCommit={(name) =>
                      submitIntent({ type: "addAgent", agent: { ...agent, name } })
                    }
                  />
                  <TagsField
                    label={gt("Capability tags") + " " + agent.key}
                    value={hqAgentCapabilityTags(agent)}
                    onCommit={(capabilityTags) =>
                      submitIntent({
                        type: "setCapabilityTags",
                        agentKey: agent.key,
                        capabilityTags: [...capabilityTags],
                      })
                    }
                  />
                  <HqMachineSelect
                    label={gt("Machine") + " " + agent.key}
                    value={agent.environmentId}
                    onChange={(environmentId) => {
                      const { environmentId: _previous, ...rest } = agent;
                      submitIntent({
                        type: "addAgent",
                        agent: environmentId === undefined ? rest : { ...rest, environmentId },
                      });
                    }}
                  />
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost-destructive"
                    aria-label={gt("Remove") + " " + agent.name}
                    onClick={() => submitIntent({ type: "removeAgent", agentKey: agent.key })}
                  >
                    {gt("Remove")}
                  </Button>
                </div>
              }
            />
          ))
        )}
        <SettingsRow
          title={gt("Add contact")}
          description={gt(
            "Register an agent without restarting: pick a transport and it joins every group room. Provider-instance-backed contacts are dispatchable next round; the seat thread is provisioned automatically.",
          )}
          control={
            <div className="flex items-center gap-2">
              <Input
                aria-label={gt("Contact key")}
                className="w-24"
                placeholder={gt("Key")}
                value={newAgentKey}
                onChange={(event) => setNewAgentKey(event.target.value)}
              />
              <Input
                aria-label={gt("Contact display name")}
                className="w-32"
                placeholder={gt("Name")}
                value={newAgentName}
                onChange={(event) => setNewAgentName(event.target.value)}
              />
              <Select
                value={newAgentTransport}
                onValueChange={(value) => setNewAgentTransport(value as HqAgentTransport)}
              >
                <SelectTrigger size="sm" className="w-28" aria-label={gt("Contact transport")}>
                  <SelectValue>
                    {(value: HqAgentTransport | null) => value ?? "mcp-seat"}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  {HQ_AGENT_TRANSPORTS.map((transport) => (
                    <SelectItem key={transport} value={transport}>
                      {transport}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              <Input
                aria-label={gt("Contact thread id")}
                className="w-56"
                placeholder={gt("Auto-provisioned if blank")}
                value={newAgentThread}
                onChange={(event) => setNewAgentThread(event.target.value)}
              />
              <Button
                type="button"
                size="xs"
                variant="secondary"
                disabled={newAgentKey.trim().length === 0 || newAgentName.trim().length === 0}
                onClick={addAgent}
              >
                {gt("Add")}
              </Button>
            </div>
          }
        >
          {newAgentTransport !== "mcp-seat" ? (
            <p className="text-xs text-muted-foreground" data-phase2-hint>
              {gt(
                "acp, cli-bridge and http contacts speak in rooms through their seat; headless dispatch for them is phase 2, so HQ shows an unsupported-transport notice instead of dispatching silently.",
              )}
            </p>
          ) : null}
        </SettingsRow>
      </SettingsSection>

      <SettingsSection id="hq-moderator" title={gt("Moderator")}>
        <SettingsRow
          title={gt("Moderator contact")}
          description={gt(
            "Changing the moderator affects future rounds only; rounds already running keep theirs.",
          )}
          control={
            <div className="flex items-center gap-2">
              <Select
                value={moderatorAgentKey}
                onValueChange={(value) =>
                  selectModerator(typeof value === "string" && value.length > 0 ? value : null)
                }
              >
                <SelectTrigger size="sm" className="w-44" aria-label={gt("Moderator contact")}>
                  <SelectValue>
                    {(value: string | null) =>
                      !value
                        ? m(NO_MODERATOR)
                        : (registry.agents.find((agent) => agent.key === value)?.name ??
                          m(NO_MODERATOR))
                    }
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  <SelectItem value={TOP_LEVEL}>{m(NO_MODERATOR)}</SelectItem>
                  {registry.agents.map((agent) => (
                    <SelectItem key={agent.key} value={agent.key}>
                      {agent.name}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              <Input
                key={"moderator-model:" + moderatorAgentKey}
                aria-label={gt("Moderator model")}
                className="w-36"
                placeholder={gt("Model override")}
                disabled={moderatorAgent === undefined}
                value={moderatorModelDraft}
                onChange={(event) => setModeratorModelDraft(event.target.value)}
                onBlur={commitModeratorFields}
                onKeyDown={(event) => {
                  if (event.key === "Enter") commitModeratorFields();
                }}
              />
              <Input
                key={"moderator-profile:" + moderatorAgentKey}
                aria-label={gt("Moderator prompt profile")}
                className="w-36"
                placeholder={gt("Prompt profile")}
                disabled={moderatorAgent === undefined}
                value={moderatorPromptProfileDraft}
                onChange={(event) => setModeratorPromptProfileDraft(event.target.value)}
                onBlur={commitModeratorFields}
                onKeyDown={(event) => {
                  if (event.key === "Enter") commitModeratorFields();
                }}
              />
            </div>
          }
        />
        <SettingsRow
          title={gt("Moderator seat")}
          data-moderator-seat={moderatorSeatState}
          description={
            moderatorAgent === undefined
              ? gt(
                  "The host seat moderates by default; HQ provisions moderator seats automatically.",
                )
              : moderatorSeatState === "provisioned"
                ? gt("Seat thread") + " " + moderatorAgent.seatThreadId
                : gt("Seat auto-provisions on first use; no manual thread id needed.")
          }
        />
      </SettingsSection>

      <SettingsSection id="hq-rooms" title={gt("Rooms")}>
        {tree.map(({ room, depth }) => {
          const parentRoomId = room.parentRoomId ?? TOP_LEVEL;
          const parentOptions = hqRoomParentOptions(registry.rooms, room.id);
          const requests = hqMembershipRequestsForRoom(registry.membershipRequests, room.id);
          const invitable =
            room.kind === "group"
              ? registry.agents.filter(
                  (agent) =>
                    !room.memberKeys.includes(agent.key) &&
                    !requests.some(
                      (entry) => entry.state === "pending" && entry.agentKey === agent.key,
                    ),
                )
              : [];
          const invitePickKey = invitePick[room.id] ?? "";
          const memberNames =
            room.kind === "group"
              ? [...room.memberKeys, ...(room.observerKeys ?? [])]
                  .map((key) => {
                    const agent = registry.agents.find((candidate) => candidate.key === key);
                    const name = agent?.name ?? key;
                    const role = hqRoomRole(room, key);
                    if (role === "owner") return name + " (" + gt("Owner") + ")";
                    if (role === "observer") return name + " (" + gt("Observer") + ")";
                    return name;
                  })
                  .join(", ")
              : "";
          return (
            <Fragment key={room.id}>
              <SettingsRow
                title={(depth > 0 ? "↳ ".repeat(depth) : "") + room.name}
                description={
                  (room.kind === "group" ? gt("Group chat") : gt("Direct chat")) +
                  (room.parentRoomId ? " · " + gt("Nested room") : "")
                }
                control={
                  <div className="flex items-center gap-2">
                    <Select
                      value={parentRoomId}
                      onValueChange={(value) => {
                        const nextParent =
                          typeof value === "string" && value.length > 0 ? value : null;
                        submitIntent({
                          type: "setRoomParent",
                          roomId: room.id,
                          parentRoomId: nextParent,
                        });
                      }}
                    >
                      <SelectTrigger
                        size="sm"
                        className="w-44"
                        aria-label={gt("Parent room") + " " + room.id}
                      >
                        <SelectValue>
                          {(value: string | null) =>
                            !value
                              ? m(NO_PARENT)
                              : (registry.rooms.find((candidate) => candidate.id === value)?.name ??
                                m(NO_PARENT))
                          }
                        </SelectValue>
                      </SelectTrigger>
                      <SelectPopup align="end" alignItemWithTrigger={false}>
                        <SelectItem value={TOP_LEVEL}>{m(NO_PARENT)}</SelectItem>
                        {hqRoomTree(parentOptions).map(({ room: option, depth: optionDepth }) => (
                          <SelectItem key={option.id} value={option.id}>
                            {"· ".repeat(optionDepth) + option.name}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                    <NameField
                      label={gt("Room name") + " " + room.id}
                      value={room.name}
                      onCommit={(name) =>
                        submitIntent({ type: "renameRoom", roomId: room.id, name })
                      }
                    />
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost-destructive"
                      aria-label={gt("Remove") + " " + room.name}
                      onClick={() => submitIntent({ type: "removeRoom", roomId: room.id })}
                    >
                      {gt("Remove")}
                    </Button>
                  </div>
                }
              />
              {room.kind === "group" ? (
                <>
                  <SettingsRow
                    title={gt("Members") + " · " + room.name}
                    description={
                      memberNames.length > 0
                        ? memberNames
                        : gt("No members yet; invite a contact below.")
                    }
                    control={
                      <div className="flex items-center gap-2">
                        <Select
                          value={invitePickKey}
                          onValueChange={(value) =>
                            setInvitePick((current) => ({
                              ...current,
                              [room.id]: typeof value === "string" ? value : "",
                            }))
                          }
                        >
                          <SelectTrigger
                            size="sm"
                            className="w-40"
                            aria-label={gt("Invite a contact") + " " + room.id}
                          >
                            <SelectValue>
                              {(value: string | null) => {
                                const agent = registry.agents.find(
                                  (candidate) => candidate.key === value,
                                );
                                return agent ? agent.name : gt("Invite a contact");
                              }}
                            </SelectValue>
                          </SelectTrigger>
                          <SelectPopup align="end" alignItemWithTrigger={false}>
                            {invitable.map((agent) => (
                              <SelectItem key={agent.key} value={agent.key}>
                                {agent.name}
                              </SelectItem>
                            ))}
                          </SelectPopup>
                        </Select>
                        <Button
                          type="button"
                          size="xs"
                          disabled={invitePickKey.length === 0}
                          onClick={() => invite(room.id)}
                        >
                          {gt("Invite")}
                        </Button>
                      </div>
                    }
                  />
                  {requests.map((entry) => {
                    const invitee =
                      registry.agents.find((agent) => agent.key === entry.agentKey)?.name ??
                      entry.agentKey;
                    const requester =
                      registry.agents.find((agent) => agent.key === entry.requestedBy)?.name ??
                      entry.requestedBy;
                    return (
                      <SettingsRow
                        key={entry.id}
                        title={invitee + " → " + room.name}
                        description={
                          gt("Requested by") +
                          " " +
                          requester +
                          " · " +
                          (entry.state === "pending"
                            ? gt("Waiting for approval; members stay unchanged until you decide.")
                            : entry.state === "approved"
                              ? gt("Approved")
                              : gt("Rejected"))
                        }
                        control={
                          entry.state === "pending" ? (
                            <div className="flex items-center gap-2">
                              <Button
                                type="button"
                                size="xs"
                                aria-label={gt("Approve") + " " + invitee + " " + room.id}
                                onClick={() =>
                                  submitIntent({
                                    type: "decideRoomMembership",
                                    requestId: entry.id,
                                    state: "approved",
                                    at: Date.now(),
                                  })
                                }
                              >
                                {gt("Approve")}
                              </Button>
                              <Button
                                type="button"
                                size="xs"
                                variant="ghost-destructive"
                                aria-label={gt("Reject") + " " + invitee + " " + room.id}
                                onClick={() =>
                                  submitIntent({
                                    type: "decideRoomMembership",
                                    requestId: entry.id,
                                    state: "rejected",
                                    at: Date.now(),
                                  })
                                }
                              >
                                {gt("Reject")}
                              </Button>
                            </div>
                          ) : undefined
                        }
                      />
                    );
                  })}
                </>
              ) : null}
            </Fragment>
          );
        })}
        <SettingsRow
          title={gt("New subgroup")}
          description={gt(
            "Members are picked explicitly; a subgroup never inherits its parent's members.",
          )}
          control={
            <div className="flex flex-col items-end gap-2">
              <div className="flex items-center gap-2">
                <Input
                  aria-label={gt("New room name")}
                  className="w-40"
                  value={newRoomName}
                  onChange={(event) => setNewRoomName(event.target.value)}
                />
                <Select
                  value={newRoomParent}
                  onValueChange={(value) =>
                    setNewRoomParent(
                      typeof value === "string" && value.length > 0 ? value : TOP_LEVEL,
                    )
                  }
                >
                  <SelectTrigger size="sm" className="w-36" aria-label={gt("New room parent")}>
                    <SelectValue>
                      {(value: string | null) =>
                        !value
                          ? m(NO_PARENT)
                          : (registry.rooms.find((candidate) => candidate.id === value)?.name ??
                            m(NO_PARENT))
                      }
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="end" alignItemWithTrigger={false}>
                    <SelectItem value={TOP_LEVEL}>{m(NO_PARENT)}</SelectItem>
                    {hqRoomTree(registry.rooms).map(({ room: option, depth: optionDepth }) => (
                      <SelectItem key={option.id} value={option.id}>
                        {"· ".repeat(optionDepth) + option.name}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
              <div className="flex flex-wrap items-center justify-end gap-1">
                {registry.agents.map((agent) => {
                  const picked = newRoomMembers.includes(agent.key);
                  return (
                    <Button
                      key={agent.key}
                      type="button"
                      size="xs"
                      variant={picked ? "default" : "outline"}
                      aria-pressed={picked}
                      aria-label={gt("Member") + " " + agent.name}
                      onClick={() =>
                        setNewRoomMembers(
                          picked
                            ? newRoomMembers.filter((key) => key !== agent.key)
                            : [...newRoomMembers, agent.key],
                        )
                      }
                    >
                      {agent.name}
                    </Button>
                  );
                })}
              </div>
              <Button
                type="button"
                size="xs"
                disabled={newRoomId.length === 0 || newRoomIdTaken}
                onClick={addRoom}
              >
                {newRoomIdTaken ? gt("Room id already exists") : gt("Add room")}
              </Button>
            </div>
          }
        />
      </SettingsSection>

      <SettingsSection id="hq-tasks" title={gt("Tasks")}>
        {registry.tasks.length === 0 ? (
          <SettingsRow
            title={gt("No task branches")}
            description={gt(
              "A task is a branch of work discussed in one room and executed by one contact.",
            )}
          />
        ) : (
          registry.tasks.map((task) => {
            const roomName =
              registry.rooms.find((candidate) => candidate.id === task.roomId)?.name ?? task.roomId;
            const agentName = registry.agents.find((agent) => agent.key === task.agentKey)?.name;
            const creator =
              task.createdBy === undefined || task.createdBy === "user"
                ? undefined
                : (registry.agents.find((agent) => agent.key === task.createdBy)?.name ??
                  task.createdBy);
            return (
              <SettingsRow
                key={task.id}
                title={task.title}
                description={
                  roomName +
                  (agentName ? " · " + agentName : " · " + gt("Room only")) +
                  (task.branch ? " · " + task.branch : "") +
                  (creator ? " · " + gt("raised by") + " " + creator : "")
                }
                control={
                  <div className="flex items-center gap-2">
                    {HQ_TASK_TRANSITIONS[task.status].includes("running") && !task.providerRef ? (
                      <Input
                        className="w-36"
                        aria-label={"Dispatch ref " + task.title}
                        placeholder={gt("mcp: thread ref")}
                        value={taskDispatchRefs[task.id] ?? ""}
                        onChange={(event) =>
                          setTaskDispatchRefs({
                            ...taskDispatchRefs,
                            [task.id]: event.target.value,
                          })
                        }
                      />
                    ) : null}
                    <Select
                      value={task.status}
                      disabled={HQ_TASK_TRANSITIONS[task.status].length === 0}
                      onValueChange={(value) => {
                        const dispatchRef = taskDispatchRefs[task.id]?.trim();
                        submitIntent({
                          type: "taskAction",
                          taskId: task.id,
                          status: value as HqTask["status"],
                          at: Date.now(),
                          ...(dispatchRef ? { providerRef: dispatchRef } : {}),
                        });
                      }}
                    >
                      <SelectTrigger
                        size="sm"
                        className="w-32"
                        aria-label={gt("Task status") + " " + task.title}
                      >
                        <SelectValue>
                          {(value: HqTask["status"] | null) =>
                            m(TASK_STATUS_LABELS[value ?? task.status])
                          }
                        </SelectValue>
                      </SelectTrigger>
                      <SelectPopup align="end" alignItemWithTrigger={false}>
                        {HQ_TASK_TRANSITIONS[task.status].map((status) => (
                          <SelectItem key={status} value={status}>
                            {m(TASK_STATUS_LABELS[status])}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost-destructive"
                      aria-label={gt("Remove") + " " + task.title}
                      onClick={() => submitIntent({ type: "removeTask", taskId: task.id })}
                    >
                      {gt("Remove")}
                    </Button>
                  </div>
                }
              />
            );
          })
        )}
        <SettingsRow
          title={gt("New task")}
          description={gt("Title it here, then start it from the room it belongs to.")}
          control={
            <div className="flex items-center gap-2">
              <Input
                aria-label={gt("Task title")}
                className="w-44"
                value={newTaskTitle}
                placeholder={gt("Task title")}
                onChange={(event) => setNewTaskTitle(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") addTask();
                }}
              />
              <Select
                value={newTaskRoomId}
                onValueChange={(value) => setNewTaskRoomId(String(value))}
              >
                <SelectTrigger size="sm" className="w-36" aria-label={gt("Task room")}>
                  <SelectValue>
                    {(value: string | null) =>
                      registry.rooms.find((candidate) => candidate.id === value)?.name ??
                      m(NO_PARENT)
                    }
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  {tree.map(({ room, depth }) => (
                    <SelectItem key={room.id} value={room.id}>
                      {"· ".repeat(depth) + room.name}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              <Select
                value={newTaskAgentKey}
                onValueChange={(value) => setNewTaskAgentKey(String(value))}
              >
                <SelectTrigger size="sm" className="w-36" aria-label={gt("Task contact")}>
                  <SelectValue>
                    {(value: string | null) =>
                      !value
                        ? m(NO_AGENT)
                        : (registry.agents.find((agent) => agent.key === value)?.name ??
                          m(NO_AGENT))
                    }
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  <SelectItem value={ROOM_ONLY}>{m(NO_AGENT)}</SelectItem>
                  {registry.agents.map((agent) => (
                    <SelectItem key={agent.key} value={agent.key}>
                      {agent.name}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              <Button
                type="button"
                size="xs"
                variant="secondary"
                disabled={newTaskTitle.trim().length === 0 || newTaskRoomId.length === 0}
                onClick={addTask}
              >
                {gt("Add")}
              </Button>
            </div>
          }
        />
      </SettingsSection>
      <SettingsSection id="hq-instances" title={gt("Instances")}>
        {registry.contexts.length === 0 ? (
          <SettingsRow
            title={gt("No instances")}
            description={gt(
              "An instance is one running session of a contact, e.g. a second worktree. Internal traffic stays out of rooms.",
            )}
          />
        ) : (
          registry.contexts.map((context) => {
            const agentName =
              registry.agents.find((agent) => agent.key === context.agentKey)?.name ??
              context.agentKey;
            return (
              <SettingsRow
                key={context.id}
                title={context.id}
                description={
                  agentName +
                  (context.workdir ? " · " + context.workdir : "") +
                  (context.branch ? " · " + context.branch : "")
                }
                control={
                  <div className="flex items-center gap-2">
                    <Select
                      value={context.status}
                      onValueChange={(value) =>
                        submitIntent({
                          type: "setContextStatus",
                          contextId: context.id,
                          status: value as HqContext["status"],
                        })
                      }
                    >
                      <SelectTrigger
                        size="sm"
                        className="w-32"
                        aria-label={gt("Instance status") + " " + context.id}
                      >
                        <SelectValue>
                          {(value: HqContext["status"] | null) =>
                            m(CONTEXT_STATUS_LABELS[value ?? context.status])
                          }
                        </SelectValue>
                      </SelectTrigger>
                      <SelectPopup align="end" alignItemWithTrigger={false}>
                        {(Object.keys(CONTEXT_STATUS_LABELS) as HqContext["status"][]).map(
                          (status) => (
                            <SelectItem key={status} value={status}>
                              {m(CONTEXT_STATUS_LABELS[status])}
                            </SelectItem>
                          ),
                        )}
                      </SelectPopup>
                    </Select>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost-destructive"
                      aria-label={gt("Remove") + " " + context.id}
                      onClick={() => submitIntent({ type: "removeContext", contextId: context.id })}
                    >
                      {gt("Remove")}
                    </Button>
                  </div>
                }
              />
            );
          })
        )}
        <SettingsRow
          title={gt("New instance")}
          description={gt("Point one running session of a contact into HQ.")}
        >
          <div className="flex flex-wrap items-center gap-2">
            <Select
              value={newContextAgentKey}
              onValueChange={(value) => setNewContextAgentKey(String(value))}
            >
              <SelectTrigger size="sm" className="w-36" aria-label={gt("Instance contact")}>
                <SelectValue>
                  {(value: string | null) =>
                    registry.agents.find((agent) => agent.key === value)?.name ?? m(NO_AGENT)
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {registry.agents.map((agent) => (
                  <SelectItem key={agent.key} value={agent.key}>
                    {agent.name}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            <Input
              aria-label={gt("Instance name")}
              className="w-36"
              value={newContextName}
              placeholder={gt("Instance name")}
              onChange={(event) => setNewContextName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") addContext();
              }}
            />
            <Input
              aria-label={gt("Instance thread id")}
              className="w-44"
              value={newContextThread}
              placeholder={gt("Instance thread id")}
              onChange={(event) => setNewContextThread(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") addContext();
              }}
            />
            <Input
              aria-label={gt("Instance workdir")}
              className="w-36"
              value={newContextWorkdir}
              placeholder={gt("Instance workdir")}
              onChange={(event) => setNewContextWorkdir(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") addContext();
              }}
            />
            <Input
              aria-label={gt("Instance branch")}
              className="w-32"
              value={newContextBranch}
              placeholder={gt("Instance branch")}
              onChange={(event) => setNewContextBranch(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") addContext();
              }}
            />
            <Button
              type="button"
              size="xs"
              variant="secondary"
              disabled={
                newContextName.trim().length === 0 ||
                newContextThread.trim().length === 0 ||
                newContextAgentKey.length === 0
              }
              onClick={addContext}
            >
              {gt("Add")}
            </Button>
          </div>
        </SettingsRow>
      </SettingsSection>
      <SettingsSection id="hq-internal-bus" title={gt("Internal bus")}>
        {registry.contexts.length === 0 ? (
          <SettingsRow
            title={gt("No instances yet")}
            description={gt(
              "The internal bus carries instance-to-instance traffic of one contact identity; rooms never see it.",
            )}
          />
        ) : (
          busFeed.map((entry) => {
            const from = registry.contexts.find((c) => c.id === entry.fromContextId);
            const to = entry.toContextId
              ? registry.contexts.find((c) => c.id === entry.toContextId)
              : undefined;
            const agentName =
              registry.agents.find((agent) => agent.key === entry.agentKey)?.name ?? entry.agentKey;
            return (
              <SettingsRow
                key={entry.id}
                title={`${from?.id ?? entry.fromContextId} → ${to?.id ?? gt("Broadcast")}`}
                description={
                  agentName + " · " + m(INTERNAL_KIND_LABELS[entry.kind]) + " · " + entry.body
                }
              />
            );
          })
        )}
        <SettingsRow
          title={gt("Send internal")}
          description={gt(
            "Message, delegate or report between instances of the same contact identity; cross-identity sends are refused.",
          )}
        >
          <div className="flex flex-wrap items-center gap-2">
            <Select
              value={busFromId}
              onValueChange={(value) => {
                setBusFromId(String(value));
                setBusToId("");
              }}
            >
              <SelectTrigger size="sm" className="w-36" aria-label={gt("Bus sender")}>
                <SelectValue>
                  {(value: string | null) =>
                    registry.contexts.find((c) => c.id === value)?.id ?? m(BUS_NO_FROM)
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {registry.contexts.map((context) => (
                  <SelectItem key={context.id} value={context.id}>
                    {context.id}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            <Select value={busToId} onValueChange={(value) => setBusToId(String(value))}>
              <SelectTrigger size="sm" className="w-36" aria-label={gt("Bus recipient")}>
                <SelectValue>
                  {(value: string | null) =>
                    value === null || value.length === 0
                      ? m(BUS_BROADCAST)
                      : (registry.contexts.find((c) => c.id === value)?.id ?? m(BUS_BROADCAST))
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                <SelectItem value="">{m(BUS_BROADCAST)}</SelectItem>
                {busTargets.map((context) => (
                  <SelectItem key={context.id} value={context.id}>
                    {context.id}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            <Select
              value={busKind}
              onValueChange={(value) => setBusKind(value as HqInternalMessage["kind"])}
            >
              <SelectTrigger size="sm" className="w-28" aria-label={gt("Bus kind")}>
                <SelectValue>
                  {(value: HqInternalMessage["kind"] | null) =>
                    m(INTERNAL_KIND_LABELS[value ?? busKind])
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {(Object.keys(INTERNAL_KIND_LABELS) as HqInternalMessage["kind"][]).map((kind) => (
                  <SelectItem key={kind} value={kind}>
                    {m(INTERNAL_KIND_LABELS[kind])}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            <Input
              aria-label={gt("Bus body")}
              className="w-44"
              value={busBody}
              placeholder={gt("What to pass along")}
              onChange={(event) => setBusBody(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") sendInternal();
              }}
            />
            <Button
              type="button"
              size="xs"
              variant="secondary"
              disabled={!busFrom || busBody.trim().length === 0}
              onClick={sendInternal}
            >
              {gt("Send")}
            </Button>
            <Button
              type="button"
              size="xs"
              variant="ghost-destructive"
              disabled={!busFrom}
              aria-label={gt("Clear internal")}
              onClick={() => {
                if (busFrom)
                  submitIntent({ type: "clearInternalMessages", agentKey: busFrom.agentKey });
              }}
            >
              {gt("Clear")}
            </Button>
          </div>
        </SettingsRow>
      </SettingsSection>
      <SettingsSection id="hq-reset" title={gt("Reset")}>
        <SettingsRow
          title={gt("Use the built-in contacts")}
          description={gt(
            "Clears the saved contacts and rooms so HQ falls back to DSH, Claude Code, OpenCode and Codex.",
          )}
          control={
            <Button
              type="button"
              size="xs"
              variant="secondary"
              onClick={() => submitIntent({ type: "resetRegistry" })}
            >
              {gt("Reset")}
            </Button>
          }
        />
      </SettingsSection>
    </SettingsPageContainer>
  );
}
