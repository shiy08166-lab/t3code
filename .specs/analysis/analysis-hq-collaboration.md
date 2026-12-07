# Codebase Impact Analysis — HQ Heterogeneous-Agent Group Collaboration (Flagship)

Task: `.specs/tasks/draft/add-hq-room-command-center-linkage.feature.md`
Analyst: agent-1 (codebase impact analyst) · Repo: `E:/aI-work/t3code-dev`
Every claim below is grounded in files read during this analysis; line numbers are current HEAD.

---

## 1. Current-state architecture (what exists, what is missing)

### 1.1 HQ registry & room log — DONE (t5/t6, commit 568991e887)

- `packages/contracts/src/hqRegistry.ts` defines the whole registry: `HqAgentSetting` (:34–50, incl. `transport` :10 `["mcp-seat","acp","cli-bridge","http"]`, `capabilities` :20–27 `HqAgentCapabilities{nativeSession,resume,importSession,streaming,approvals,selfEdit}`, `admission`, `environmentId`), `HqRoomSetting` (:66–82, group/direct, `threadId` resident seat), `HqTaskSetting` (:120–139, **already reserves `providerRef`, `branch`, `worktreePath`, `resultRef`, `parentContextId`**), 8-state `HqTaskStatus` (:108–117) with `HQ_TASK_TRANSITIONS` (:509–520, terminal states have no outgoing edges; retry = NEW task), `HqMessageSetting` (:245–269, `authorKey`/`authorThreadId`/`kind`/`delivery`/`attention`/`action`/`retractsId`), `HqContextSetting` (:150–162), `HqInternalMessageSetting` (:172–184, per-identity bus, kinds `message|delegation|result`), `HqEventSetting` (:195–208), `HqRegistry` (:279–306).
- Helpers already implement the plumbing the task file asks for: `hqRegistrySetTaskStatus` (:547, **running requires `providerRef`**, stamps dispatch/completion events), `HQ_MESSAGE_CAP_PER_ROOM=2000` (:592) + `hqMessagesBeyondCap` (:635) + `hqRegistryDropMessages` (:645), `HQ_MUTE_WINDOW_MS=10min` (:595) + `hqRoomMutedAgentKeys` (:756), `hqRegistryRetractAction` (:779), `hqRoomDispatchTargets` (:809), `hqRoomModeratorKey` (:723, room owner → registry.moderator → "host"), `hqRegistryAppendInternalMessage` (:712 area).
- Server writes: `apps/server/src/mcp/toolkits/hq/handlers.ts` — every mutation runs under `executor.withLock(HQ_REGISTRY_LOCK, …)` (`HQ_REGISTRY_LOCK="hq-registry" as ThreadId` :72) via `ThreadCommandExecutor`, then `persistRegistryChange` (:88) = append rows → `archiveBeyondCap` → `settings.updateSettings({hqRegistry})`. Archive is crash-safe JSONL (`apps/server/src/mcp/toolkits/hq/messageArchive.ts`, `<stateDir>/hq-archive/<room>-<YYYY-MM>.jsonl`, append BEFORE drop).
- `apps/server/src/mcp/toolkits/hq/moderator.ts` is a **deterministic rule engine, NOT an LLM**: `runModerator(registry, input, now, options)` handles `membership-requested | dispatch | task-failed | moderator-offline`; `HQ_TASK_RETRY_LIMIT=2` (:20); records auto-approve/assign/retry/escalate/fallback. The flagship moderator-AGENT brain must layer ABOVE this; the rule engine stays as the system fallback (task §F).
- 7 MCP tools today (`tools.ts` :358 `HqToolkit`): `t3_hq_read`, `t3_hq_post` (seat-only, flood→auto-mute), `t3_hq_threads`, `t3_hq_thread_memory`, `t3_hq_membership_request`, `t3_hq_task_update` (**only the owning seat may move its own task**, handlers.ts :617; on failed calls `runModerator` with **`attempt:1` hardcoded** :689 — retry counting is NOT persisted), `t3_hq_observe_write`. **There is no task-create tool and no dispatch tool.**
- `onlineSeatKeys()` (handlers.ts :52) returns an EMPTY set — the server has no presence signal; all contacts read "offline" server-side.

### 1.2 Room timeline today — client-side merge, NO server mirror

- `apps/web/src/components/hq/HqRoomSession.tsx` (:31–64): room timeline = `useEnvironmentThread(environmentId, room.threadId)` projection → `toHqTimeline(projection.messages, …)`. "HQ never owns a second message store."
- `apps/web/src/hq/chat.ts` `mergeRoomStream` (:427–443): ledger rows + resident-thread transcript entries not already covered by a ledger row (dedupe: same author + trimmed body + ±5 min, :30).
- **Consequence:** only the room's RESIDENT thread (host seat) is visible. Child threads spawned for subtasks have their own transcripts; nothing mirrors them into the room log. The flagship mirror bridge is genuinely new server code.
- User send path: `apps/web/src/components/hq/HqPage.tsx` `dispatchText` (:209–239) → `orchestrationEnvironment.v2.dispatchCommand` `{type:"message.dispatch", threadId:room.threadId, dispatchMode:{type:"start_immediately"}, createdBy:"user", creationSource:"web"}`; ledger row written client-side via `buildUserMessage` (chat.ts :162) + whole-registry `updateSettings({hqRegistry})` (:355).
- Task-card → thread jump ALREADY EXISTS: `HqPage.tsx` `openTask` (:388) navigates to `/$environmentId/$threadId` with `threadId = task.providerRef` when set.

### 1.3 Delegation & worktree isolation — DONE for MCP callers, NOT for server-side headless dispatch

- `apps/server/src/mcp/OrchestratorMcpService.ts` `delegateTask` (:2679–2835): requires an **active parent run owned by the calling MCP provider session** (:2706–2718 `parent_not_active`). `isolation:"worktree"` (:2743–2770) resolves parent HEAD via `gitDriver.resolveCommit`, guards cross-repo parents, builds `workspaceStrategy={type:"worktree", baseRef, startFromOrigin:false}`; dispatches `delegated_task.request` through `threadManagement.dispatch`; then `threadLaunch.prepareRun({commandId, threadId, runId})` when the child run carries `workspacePreparation` (:2820–2830, `ThreadLaunchService` from `orchestration-v2/ThreadLaunchService.ts`).
- **The server can create threads headlessly without an MCP parent**: `OrchestrationV2Command` `thread.create` (`packages/contracts/src/orchestrationV2.ts` :3102–3144) accepts `initialMessage{messageId,text,attachments,workspaceStrategy,…}` — "The thread and its first run commit together… The run waits for `workspaceStrategy` when given one" — plus `createdBy:"system"`, `creationSource:"server"` (`OrchestrationV2Actor` :91, `OrchestrationV2CreationSource` :94–100). `OrchestrationV2ThreadLaunchWorkspaceStrategy` (:709–727) = `root | existing_worktree | worktree{baseRef,branch?,startFromOrigin?}`.
- Server-side dispatch precedent: `DelegatedTaskQuestionReactor.wakeParent` (`apps/server/src/orchestration-v2/DelegatedTaskQuestionReactor.ts` :46–61) dispatches `message.dispatch` with `createdBy:"agent", creationSource:"server"`, `dispatchMode:{type:"queue_after_active"}`, deterministic `commandId`/`messageId` (`server:delegated-task-question:<key>`).

### 1.4 Reactor pattern — the exact template for the mirror bridge

- `OrchestratorV2.streamDomainEvents` (`apps/server/src/orchestration-v2/Orchestrator.ts` :553) is the server-wide domain event stream. Consumers: `DelegatedTaskQuestionReactor`, `PullRequestSyncReactor`, `PullRequestWatchReactor`, `IdleCompactionService`, `ThreadSettlementService`, `UsageLimitRecoveryWorker`, `DelegatedTaskAnalytics`, `AgentAwarenessRelay`.
- Canonical shape (DelegatedTaskQuestionReactor.ts): `Context.Service` with `{start, handle}`; `start` = `KeyedLock.makeRunner<ThreadId>()` + `forkParked(Stream.runForEach(engine.streamDomainEvents, …))` (:250–275); per-event `handle` filters then acts; every failure caught with `Effect.logWarning` (never crashes the stream).
- Wiring: `apps/server/src/server.ts` :723–728 — `Layer.effectDiscard(service.start()).pipe(Layer.provide(Reactor.layer), Layer.provide(ProjectionStoreV2.layer))` inside `layerRuntimeCoreDependenciesBase`.
- Domain events available for mirroring (`orchestrationV2.ts` :1990–2114): `message.updated` (payload `OrchestrationV2ConversationMessage`), `turn-item.updated` (`OrchestrationV2TurnItem`), `run.created`/`run.updated` (`OrchestrationV2Run`, statuses incl. completed/failed/waiting), `runtime-request.updated` (`OrchestrationV2RuntimeRequest`, kind `user_input`, status `pending`, `responseCapability`), `subagent.updated`, `provider-session.attached/updated/detached` (usable as a server presence signal).

### 1.5 Settings transport & the concurrency gap

- `apps/server/src/serverSettings.ts` `ServerSettingsService` (:255–290): `getSettings`, `updateSettings(patch)`, `streamChanges`, `subscribeChanges`. Web reads via `usePrimarySettings(s=>s.hqRegistry)` and writes whole-registry patches via `useUpdatePrimarySettings` (HqPage.tsx :333–355, HqRegistrySettings.tsx :165–167/:290–291).
- **Client registry writes are read-modify-write WITHOUT the server `HQ_REGISTRY_LOCK`.** Today server HQ writes are rare (seat posts). Once the mirror bridge + moderator reactor write ledger rows continuously, client whole-registry commits will clobber server rows (lost updates). This is the single biggest structural risk (§6 R1).

### 1.6 Heterogeneity surface

- Provider drivers exist: `apps/server/src/provider/Drivers/{ClaudeDriver,CodexDriver,AntigravityDriver,CodexManagedProvider}.ts`, `acp/` (AcpJsonRpcConnection…), `AcpRegistrySessions.ts`, Grok/Kiro providers, `ProviderInstanceRegistry.ts`, `ProviderHostLive.ts`.
- Target resolution for delegation: `OrchestratorMcpService.resolveTargetRechecking` (:1545) + `resolveRuntimeMode`/`resolveInteractionMode`; provider capabilities contract in `packages/contracts/src/orchestratorMcp.ts` (:640–708).
- `HqAgent.transport` values `acp|cli-bridge|http` have **no headless thread-creation path today** — only provider-instance-backed threads (mcp-seat style) can be launched by `thread.create`. Custom-ACP dispatch is phase-2 (§6 R4).
- Seat creation today is manual: `HqRegistrySettings.tsx` `addAgent` (:172–191) takes a pasted `seatThreadId`; built-in fallback registry hardcodes four `mcp:` seat ids (`apps/web/src/hq/registry.ts` :61–113).

---

## 2. Affected Files

### 2.1 Modify

| #   | File                                                                                                                                                                                                                            | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Task §  |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| M1  | `packages/contracts/src/hqRegistry.ts`                                                                                                                                                                                          | Extend `HqTaskSetting`: `attempt?: number`, `retryOf?: string` (task id), `dependsOn?: ReadonlyArray<string>` (task ids), `dispatchOrigin?: "moderator"                                                                                                                                                                                                                                                                                                                                                                 | "user"  | "system"`. Extend `HqMessageKind`with`"activity"`(compact tool-action card) and`"result"`(pinned task result) — or reuse`"task"`/`"system"`+`action`metadata (decision D2). Add`HqRegistry.moderator` config fields (`model?`, `promptProfile?`) alongside existing `agentKey`. Add `HqDispatchRecord`-style fields only if needed; `providerRef/branch/worktreePath/resultRef`already exist. Bump`HQ_TASK_TRANSITIONS`only if new edges required (none planned: retry stays a NEW task with`retryOf`). | A,D,F |
| M2  | `apps/server/src/mcp/toolkits/hq/handlers.ts`                                                                                                                                                                                   | (a) Extract `persistRegistryChange` + lock into shared module (C3) so reactors reuse it. (b) `t3_hq_task_update`: allow the room moderator seat to move ANY task in rooms it moderates; persist real `attempt` (fix hardcoded `attempt:1` :689); accept `resultRef` on done/failed. (c) Add handlers for new tools (M3): `t3_hq_task_create`, `t3_hq_dispatch`, `t3_hq_scoop`. (d) Replace `onlineSeatKeys()` stub with a real presence read (provider-session projection) or drop online-gating for headless dispatch. | A,B,D,F |
| M3  | `apps/server/src/mcp/toolkits/hq/tools.ts`                                                                                                                                                                                      | Add tool schemas to `HqToolkit` (:358): `t3_hq_task_create` (moderator creates proposed/approved tasks with `dependsOn`), `t3_hq_dispatch` (moderator approves+launches a task → headless child thread; returns `providerRef/worktreePath/branch`), `t3_hq_scoop` (bounded prior-contribution excerpt for brainstorm rounds). Same `effect/ai` `Tool.make` idiom, `failure: OrchestratorMcpFailure`, `failureMode:"return"`.                                                                                            | A,B     |
| M4  | `apps/server/src/mcp/toolkits/hq/moderator.ts`                                                                                                                                                                                  | Keep rule engine as fallback. `task-failed` input now carries persisted `attempt`; add `moderator-stuck` event (watchdog timeout, distinct from `moderator-offline`) → fallback record + `attention:true`. No LLM logic here.                                                                                                                                                                                                                                                                                           | F       |
| M5  | `apps/server/src/mcp/McpHttpServer.ts`                                                                                                                                                                                          | `layerHqToolkit` (:1322–1326): provide new dispatch/capabilities layers (C4/C5) + `ThreadLaunchService`/`ThreadManagementService` deps as needed.                                                                                                                                                                                                                                                                                                                                                                       | A,D     |
| M6  | `apps/server/src/server.ts`                                                                                                                                                                                                     | Wire `HqMirrorBridge` (C1) and `HqModeratorReactor` (C2) into `layerRuntimeCoreDependenciesBase` exactly like `DelegatedTaskQuestionReactor` (:723–728).                                                                                                                                                                                                                                                                                                                                                                | A,D,F   |
| M7  | `apps/server/src/serverSettings.ts`                                                                                                                                                                                             | **Conditional (R1 mitigation option B):** add revision/CAS guard for `hqRegistry` patches (reject stale whole-registry writes) OR a dedicated server RPC for registry mutation. Option A (move all HQ mutations server-side) needs no change here.                                                                                                                                                                                                                                                                      | D       |
| M8  | `apps/web/src/components/hq/HqPage.tsx`                                                                                                                                                                                         | Dispatch triggers: direct room → any user message auto-dispatches to moderator; group → only `@moderator`/`@agent` mention or explicit 派活 action (parse via existing `parseMentions`). Route registry mutations through server RPC if R1 option A chosen. `openTask` (:388) already jumps via `providerRef`; add worktree/branch label + steering entry.                                                                                                                                                              | D,F     |
| M9  | `apps/web/src/hq/chat.ts`                                                                                                                                                                                                       | `mergeRoomStream`: mirrored child rows now arrive as ledger rows — keep dedupe but key on `authorThreadId`+message id when present (stronger than body±5min). Add helpers: activity-card collapse, result-pin ordering, signed-contribution label (`authorKey`+`authorThreadId`).                                                                                                                                                                                                                                       | D,F     |
| M10 | `apps/web/src/hq/registry.ts`                                                                                                                                                                                                   | Editable helpers + `resolveHqRegistry` defaults for new task/message fields; `hqRegistryUpsertTask` carries `attempt/retryOf/dependsOn`.                                                                                                                                                                                                                                                                                                                                                                                | D       |
| M11 | `apps/web/src/components/hq/HqStreamPane.tsx`                                                                                                                                                                                   | Render new row kinds (activity card, result bubble, status card); keep attention banner; flood mute UI already exists via retract.                                                                                                                                                                                                                                                                                                                                                                                      | F       |
| M12 | `apps/web/src/components/hq/HqMessageRow.tsx`                                                                                                                                                                                   | Activity/result/status card variants; contribution signature (agent avatar + name + thread link); `onOpenTask` already a prop (:80).                                                                                                                                                                                                                                                                                                                                                                                    | C,F     |
| M13 | `apps/web/src/components/hq/HqDetailsPane.tsx`                                                                                                                                                                                  | Tasks tab: dependency tree (`dependsOn`), per-task `attempt`, retry/reassign/escalate actions (new props alongside `onPickTask`/`onOpenBranch` :93–94), worktree/branch labels.                                                                                                                                                                                                                                                                                                                                         | B,F     |
| M14 | `apps/web/src/components/settings/HqRegistrySettings.tsx`                                                                                                                                                                       | Moderator configuration (agent + model), capability editing per contact, bring-your-own agent registration (transport + endpoint), task dispatch refs UI already exists (:195–197).                                                                                                                                                                                                                                                                                                                                     | A,C     |
| M15 | `apps/web/src/hq/model.ts`                                                                                                                                                                                                      | `toHqTimeline`/`hqRoomHealth` awareness of mirrored rows (avoid double-counting resident transcript vs ledger).                                                                                                                                                                                                                                                                                                                                                                                                         | D       |
| M16 | `apps/web/src/hq/model.test.ts`, `apps/web/src/hq/registry.test.ts`, `apps/server/src/mcp/toolkits/hq/handlers.test.ts`, `apps/server/src/mcp/toolkits/hq/moderator.test.ts`, `apps/server/src/mcp/toolkits/hq/roomLog.test.ts` | Extend for new fields, moderator authority, attempt persistence, new row kinds.                                                                                                                                                                                                                                                                                                                                                                                                                                         | F       |

### 2.2 Create

| #   | File                                                          | Purpose                                                                                                                                                                                       | Task § |
| --- | ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| C1  | `apps/server/src/orchestration-v2/HqMirrorBridge.ts`          | Reactor: child-thread domain events → room ledger rows + task lifecycle. The mirror bridge (§3.1).                                                                                            | D,E    |
| C2  | `apps/server/src/orchestration-v2/HqModeratorReactor.ts`      | Reactor: dispatch triggers (user msg → moderator seat), child-terminal → moderator synthesis wake, moderator watchdog → system fallback (§3.2).                                               | A,B,F  |
| C3  | `apps/server/src/mcp/toolkits/hq/registryWrite.ts`            | Shared locked registry write path extracted from handlers.ts (`withLock(HQ_REGISTRY_LOCK)` + append + archive + updateSettings), usable WITHOUT `McpInvocationContext` so reactors can write. | D      |
| C4  | `apps/server/src/mcp/toolkits/hq/dispatch.ts`                 | Headless dispatch service: scoped prompt → `thread.create` + worktree strategy + `prepareRun` → task `running{providerRef}` (§3.3).                                                           | A,D,E  |
| C5  | `apps/server/src/mcp/toolkits/hq/capabilities.ts`             | Capability-aware target resolution: `HqAgentSetting` → `{providerInstanceId, modelSelection}` with fallback chain (§3.4).                                                                     | C      |
| C6  | `apps/server/src/mcp/toolkits/hq/brainstorm.ts`               | Controlled bidirectional bridge: bounded scoop selection + internal-bus bookkeeping (§3.5).                                                                                                   | B,E    |
| C7  | `apps/server/src/orchestration-v2/HqMirrorBridge.test.ts`     | Event→row mapping, dedupe, archive cap, lock serialization, isolation (no raw token stream).                                                                                                  | F      |
| C8  | `apps/server/src/orchestration-v2/HqModeratorReactor.test.ts` | Trigger rules (direct vs group@), synthesis wake, watchdog fallback, retry≤2/reassign/escalate.                                                                                               | F      |
| C9  | `apps/server/src/mcp/toolkits/hq/dispatch.test.ts`            | Worktree strategy, prepareRun, lifecycle stamps, failure→failed+resultRef.                                                                                                                    | F      |
| C10 | `apps/server/src/mcp/toolkits/hq/capabilities.test.ts`        | Capability matching, fallback, unsupported transport rejection.                                                                                                                               | F      |
| C11 | `apps/server/src/mcp/toolkits/hq/brainstorm.test.ts`          | Scoop bounds, round bookkeeping, no cross-agent leak beyond scoop.                                                                                                                            | F      |

### 2.3 Delete

None. `moderator.ts` rule engine is retained as the system fallback (task §F explicitly wants it).

**Totals: 16 modify entries (M16 groups 5 test files → 20 physical files), 11 create, 0 delete.**

---

## 3. Interfaces & Signatures (proposed, Effect/Schema idiom)

### 3.1 Mirror bridge — `HqMirrorBridge` (C1)

```ts
export class HqMirrorBridge extends Context.Service<HqMirrorBridge, {
  readonly start: () => Effect.Effect<void, never, Scope.Scope>;
  readonly handle: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
}>()("t3/orchestration-v2/HqMirrorBridge") {}
export const layer: Layer.Layer<HqMirrorBridge, never,
  Orchestrator.OrchestratorV2 | ProjectionStore.ProjectionStoreV2 |
  ServerSettingsService | ThreadCommandExecutor | ServerConfig>;
```

- **Participant index** `Map<ThreadId, {roomId, agentKey, taskId?}>` built from registry: every `HqTaskSetting.providerRef` (child threads) + moderator seat threads + room resident threads. Rebuilt on `ServerSettingsService.streamChanges` (serverSettings.ts :280). Events for unindexed threads return immediately (same early-return discipline as DelegatedTaskQuestionReactor :96–99).
- **Event → ledger mapping** (verified event names, orchestrationV2.ts :1990–2114):

| Domain event                | Condition                                                                | Room artifact                                                                                                                                          |
| --------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `message.updated`           | assistant message, `streaming:false` (final reply), indexed child thread | `HqMessageSetting{kind:"text", authorKey:task.agentKey, authorThreadId:childThreadId, body:full reply}` — full reply, NOT per-token (task §D 回流粒度) |
| `turn-item.updated`         | tool-action item                                                         | compact activity card row (`kind:"activity"` or `"system"`+action metadata, decision D2); coalesce bursts per run                                      |
| `run.updated`               | status `completed`/`failed` on indexed child                             | `hqRegistrySetTaskStatus(done/failed, {resultRef, at})` + status card row; `resultRef` = child thread id / result context transfer id                  |
| `runtime-request.updated`   | kind `user_input`/approval, status `pending`                             | task → `waiting_approval` + `attention:true` row (reuse wake semantics of DelegatedTaskQuestionReactor but route to ROOM, not parent thread)           |
| `provider-session.detached` | indexed seat                                                             | presence update / `moderator-offline` input to rule engine                                                                                             |

- **Write path:** all rows go through C3 `persistRegistryChange` under `HQ_REGISTRY_LOCK`; `KeyedLock.makeRunner<ThreadId>()` keyed by **roomId** (serializes per room, mirrors the parent-keyed runner in DelegatedTaskQuestionReactor :253). Archive cap enforced automatically (messageArchive.ts).
- **Isolation guarantee (task §E):** bridge reads child projections and writes ledger rows ONLY. It never injects room content into child threads. Raw token stream stays in the child thread (only final `message.updated` mirrors).

### 3.2 Moderator orchestration loop — `HqModeratorReactor` (C2)

```ts
export class HqModeratorReactor extends Context.Service<
  HqModeratorReactor,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly handle: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
  }
>()("t3/orchestration-v2/HqModeratorReactor") {}
```

Three responsibilities, all via `engine.dispatch` `message.dispatch` with `creationSource:"server"` (exact precedent: DelegatedTaskQuestionReactor.wakeParent :46–61):

1. **Dispatch trigger.** On `message.updated` (role user, final) or `run.created` on a room resident thread: direct room → always; group → only when `parseMentions` hits the moderator/agent key or an explicit 派活 action row exists. Forward a **scoped moderator prompt** to `moderatorSeatThreadId` (= `hqRoomModeratorKey` → agent.seatThreadId): room goal + bounded recent ledger excerpt + task board (`HqTaskSetting[]` for room) + member capability cards. Deterministic ids: `server:hq-moderator-trigger:<roomId>:<messageId>`.
2. **Synthesis wake.** On child terminal (same filter as mirror bridge `run.updated`), wake the moderator seat with the result summary (`queue_after_active`), so the moderator posts the synthesis bubble and decides next dependent task (`dependsOn` ordering). The moderator does the thinking; the reactor only delivers facts.
3. **Watchdog / fallback.** Moderator seat run `failed`, or no moderator run within a configured timeout after a trigger → `runModerator(registry, {type:"moderator-offline"|"moderator-stuck", …})` → system fallback record + `attention:true` (task §F). Retry/reassign/escalate for failed SUBTASKS stays in moderator.ts rule engine, now fed with persisted `attempt`.

### 3.3 Headless dispatch — `HqDispatchService` (C4)

```ts
export class HqDispatchService extends Context.Service<
  HqDispatchService,
  {
    readonly dispatchTask: (input: {
      readonly registry: HqRegistry;
      readonly task: HqTaskSetting; // approved, agentKey set
      readonly agent: HqAgentSetting;
      readonly prompt: string; // scoped: goal + deps' results ONLY
      readonly projectId: ProjectId;
      readonly baseRef?: string; // default: project HEAD
    }) => Effect.Effect<
      {
        readonly childThreadId: ThreadId;
        readonly runId: RunId;
        readonly worktreePath: string | null;
        readonly branch: string | null;
      },
      HqDispatchError
    >;
  }
>()("t3/mcp/toolkits/hq/HqDispatchService") {}
```

Implementation sequence (all precedents verified):

1. `capabilities.resolveDispatchTarget(agent)` (C5) → `{providerInstanceId, modelSelection}`.
2. `gitDriver.resolveCommit({cwd: project.workspaceRoot, revision:"HEAD"})` for `baseRef` (OrchestratorMcpService :2745–2754 pattern).
3. `threadManagement.dispatch({type:"thread.create", commandId: stableCommandId(...), threadId, projectId, title:task.title, modelSelection, runtimeMode, interactionMode, branch:null, worktreePath:null, createdBy:"system", creationSource:"server", initialMessage:{messageId, text:prompt, attachments:[], workspaceStrategy:{type:"worktree", baseRef, startFromOrigin:false}}})` (orchestrationV2.ts :3102–3144).
4. If child run carries `workspacePreparation` → `threadLaunch.prepareRun({commandId, threadId, runId})` (OrchestratorMcpService :2820–2830).
5. Under `HQ_REGISTRY_LOCK`: `hqRegistrySetTaskStatus(registry, task.id, "running", {providerRef: childThreadId, at})` + stamp `branch/worktreePath` + dispatch system row.

- **Why not reuse `delegateTask` directly:** it requires an active MCP-parent run (`parent_not_active`, :2706–2718) and MCP caller scope; server-side orchestration has neither. `thread.create`+`initialMessage` is the supported headless path.
- **Isolation (task §E):** child is created with `creationSource:"server"`, NO `seatThreadId`, NO HQ MCP credential — it cannot `t3_hq_read`/`t3_hq_post`. Its only room contact is the scoped prompt (in) and the mirror bridge (out).

### 3.4 Capability-aware dispatch — `capabilities.ts` (C5)

```ts
export const resolveDispatchTarget: (
  agent: HqAgentSetting,
  instances: ProviderInstanceRegistrySnapshot,   // ProviderInstanceRegistry.ts
) => Effect.Effect<{ providerInstanceId: ProviderInstanceId; modelSelection: ModelSelection },
  HqDispatchError>;  // code:"unsupported_transport" | "no_capable_provider" | "provider_disabled"
```

- Match on `agent.transport` + `agent.capabilities` (streaming/approvals/resume) + `agent.model` against installed provider instances; reuse `OrchestratorMcpService.resolveTargetRechecking` semantics (:1545) incl. project enablement filter (`assertProviderInstanceEnabled`, ThreadManagementService :465–473).
- Fallback chain: preferred model → same-driver default → another capable driver (moderator is told which fallback fired, via dispatch system row). `acp|cli-bridge|http` transports → `unsupported_transport` in MVP (R4).

### 3.5 Controlled bidirectional brainstorm bridge — `brainstorm.ts` (C6)

```ts
export const scoopForRound: (input: {
  readonly registry: HqRegistry;
  readonly roomId: string;
  readonly participantKeys: readonly string[];
  readonly maxRowsPerParticipant?: number;   // default bounded, e.g. 5
  readonly maxChars?: number;                // token-budget guard
}) => ReadonlyArray<{ agentKey: string; excerpt: string }>;
```

- Selection is **moderator-mediated** (task §B2): the moderator calls `t3_hq_scoop` (M3) to fetch bounded prior signed contributions, then composes each participant's next-round prompt via `t3_hq_dispatch`. System enforces bounds; agent chooses relevance. "One scoop, not the flood."
- Bookkeeping reuses `hqRegistryAppendInternalMessage` (kind `delegation`/`result`, contracts :172–184) per identity; round counter lives on the brainstorm task (`HqTaskSetting` + `attempt`-like field or observation rows). No agent↔agent direct channel is created — all flow is moderator → scoped prompt → child → mirror → moderator.

### 3.6 Contract additions (M1) — Schema shape

```ts
// HqTaskSetting additions (all Schema.optional, decoding defaults preserve old rows)
attempt: Schema.optional(Schema.Number),          // persisted retry count (fixes handlers.ts:689)
retryOf: Schema.optional(Schema.String),          // predecessor task id; retry = NEW task
dependsOn: Schema.optional(Schema.Array(Schema.String)),
dispatchOrigin: Schema.optional(Schema.Literals(["moderator","user","system"])),
// HqMessageKind: add "activity" | "result" (decision D2) OR keep 4 kinds + action metadata
```

---

## 4. Integration Points

1. **Reactor wiring** — `server.ts` :723–728 pattern; both new reactors join `layerRuntimeCoreDependenciesBase` (:690–767). Dependencies available there: `layerOrchestrationApplication`, `ProjectionStoreV2`, `layerServerSettings`, `ThreadCommandExecutor` (via HQ toolkit layer).
2. **HQ toolkit registration** — `McpHttpServer.ts` `layerHqToolkit` :1322–1326, merged into `layerTools` :1387–1399. New tools appear automatically in the advertised set (note: `AgentContextBudget.test.ts` measures tool surface — budget test will need updating).
3. **Locked registry writes** — C3 must be the SINGLE write path for handlers AND reactors; `HQ_REGISTRY_LOCK` (handlers.ts :72) via `ThreadCommandExecutor.withLock`. Archive (`messageArchive.ts`) and cap (:592) ride along.
4. **Settings → web sync** — `ServerSettingsService.streamChanges` (:280) already pushes `hqRegistry` to `usePrimarySettings`; mirrored rows reach the UI with NO new transport. Web render path: `resolveHqRegistry` → `mergeRoomStream` → `HqStreamPane`.
5. **Thread launch** — `ThreadManagementService.dispatch` (ThreadManagementService.ts :399–404) is the chokepoint incl. enablement checks + receipt replay (`hasReceipt` :475); `ThreadLaunchService.prepareRun` for worktree preparation; `gitDriver.resolveCommit` for baseRef.
6. **Task-card navigation** — `HqPage.openTask` :388 already routes `providerRef` → thread view; worktree/branch labels come from M1 fields.
7. **Presence** — replace `onlineSeatKeys()` stub (handlers.ts :52) with `provider-session.attached/updated/detached` projection reads; affects `hqRoomDispatchTargets` (:809) and offline hints (chat.ts :374).
8. **Moderator identity** — `hqRoomModeratorKey` (contracts :723) + `registry.moderator.agentKey` + `HqManageSection.onSetModerator` (web) already exist; M14 adds model/profile config.

## 5. Reusable Patterns (do NOT reinvent)

| Need                                        | Existing pattern                                                                                  | Location                                                  |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| Event-driven server reaction                | `DelegatedTaskQuestionReactor` (streamDomainEvents + KeyedLock + forkParked + catchCause logging) | orchestration-v2/DelegatedTaskQuestionReactor.ts :250–275 |
| Server→thread wake with scoped text         | `wakeParent` message.dispatch, deterministic command/message ids, `queue_after_active`            | same file :46–61                                          |
| Worktree-isolated child launch              | `delegateTask` workspaceStrategy + prepareRun                                                     | OrchestratorMcpService.ts :2743–2830                      |
| Headless thread+run creation                | `thread.create` `initialMessage` (server-only field)                                              | orchestrationV2.ts :3102–3144                             |
| Locked registry read-modify-write + archive | `persistRegistryChange` + `HQ_REGISTRY_LOCK`                                                      | hq/handlers.ts :72,:88; messageArchive.ts                 |
| Task lifecycle + events                     | `hqRegistrySetTaskStatus` (running requires providerRef)                                          | contracts/hqRegistry.ts :547                              |
| Retry/escalate/fallback rules               | `runModerator` rule engine                                                                        | hq/moderator.ts                                           |
| Flood control + mute + retract              | flood window handlers.ts :42–43; `hqRoomMutedAgentKeys`; `hqRegistryRetractAction`                | contracts :595,:756,:779                                  |
| Ledger+transcript merge/dedupe              | `mergeRoomStream`                                                                                 | web/hq/chat.ts :427                                       |
| @mention parsing                            | `parseMentions`/`mentionSpans`                                                                    | web/hq/chat.ts :80–124                                    |
| Attention banner / unread                   | `unreadAttention`, `nextReadMark`                                                                 | web/hq/chat.ts :253–276                                   |
| Internal per-identity bus                   | `HqInternalMessageSetting` + `hqRegistryAppendInternalMessage`                                    | contracts :172; web/hq/registry.ts :712                   |
| MCP tool schema/handler idiom               | `Tool.make` + `McpToolAccess.writesEnvironment/actsAsCaller` + `Toolkit.make`                     | hq/tools.ts, hq/handlers.ts                               |

## 6. Risk Assessment

| #   | Risk                                                                                                                                                                                                                            | Severity | Mitigation                                                                                                                                                                                                                                             |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| R1  | **Lost-update race:** web whole-registry `updateSettings` (HqPage :355) is NOT under `HQ_REGISTRY_LOCK`; continuous server mirror writes will be clobbered by client commits (readMarks, renames, user rows).                   | **HIGH** | Option A (preferred): move ALL HQ registry mutations to server RPC/tools; web sends intents, server applies under lock. Option B: revision/CAS on `hqRegistry` patch (M7) + client retry. Decide in /plan-task; do not ship mirror bridge without one. |
| R2  | **Moderator loop runaway:** synthesis wake ↔ moderator dispatch ↔ child terminal can ping-pong; deterministic commandIds prevent duplicate wakes but not semantic loops.                                                        | HIGH     | Bound rounds per task (brainstorm max rounds, retry≤2 already), watchdog timeout, per-room dispatch rate cap (reuse flood window), moderator budget guard.                                                                                             |
| R3  | **Worktree base mismatch:** `delegateTask` guards cross-repo parents (:2758–2768); headless dispatch from project root must apply the same guard or child prep fails (`workspace_preparation_failed`, orchestrationV2.ts :729). | MED      | C4 reuses resolveCommit guard; surface failure as task `failed` + resultRef + escalate row.                                                                                                                                                            |
| R4  | **Heterogeneity gap:** `acp/cli-bridge/http` transports have no headless launch path; promising bring-your-own dispatch in MVP overreaches.                                                                                     | MED      | MVP dispatch only provider-instance-backed agents; C5 returns `unsupported_transport`; custom ACP via AcpRegistrySessions is phase-2. Contacts of those transports still participate via mcp-seat posts.                                               |
| R5  | **Presence stub:** `onlineSeatKeys()` empty → dispatch targets/moderator-offline detection wrong server-side.                                                                                                                   | MED      | Wire provider-session projection (integration point 7) before enabling auto-triggers; watchdog keys off run events, not presence, as interim.                                                                                                          |
| R6  | **Isolation leak:** if a child thread ever receives HQ MCP credentials it can read the whole room (t3_hq_read), violating §E.                                                                                                   | MED      | C4 creates children with no seat binding; keep `t3_hq_post` seat-only; scope `t3_hq_read` to caller's rooms; test C7 asserts child has no HQ tool access.                                                                                              |
| R7  | **Ledger flood/cap pressure:** mirroring every tool action could hit 2000-row cap fast, archiving real conversation.                                                                                                            | MED      | Activity cards coalesced per run; only final replies mirror as text; archive already crash-safe; per-room row budget for activity kind.                                                                                                                |
| R8  | **Retry counting today is fake** (`attempt:1` hardcoded handlers.ts :689) — retry≤2/escalate logic cannot work until persisted.                                                                                                 | MED      | M1 `attempt` + M2 fix land BEFORE moderator reactor retry logic (dependency order in plan).                                                                                                                                                            |
| R9  | **Tool-surface budget:** new HQ tools increase MCP context budget (`AgentContextBudget.test.ts`).                                                                                                                               | LOW      | Keep new tools ≤3, compact schemas; update budget test.                                                                                                                                                                                                |
| R10 | **Dual moderator confusion:** rule-engine moderator vs agent moderator both posting.                                                                                                                                            | LOW      | Rule engine only fires on fallback events (offline/stuck) or when no agent moderator configured; agent moderator owns normal flow; records carry `action` for retract.                                                                                 |

**Overall risk: HIGH** — driven by R1 (concurrency model change) and R2 (autonomous loop). Both are design-level, solvable with the mitigations above; no blocking unknowns remain in the codebase.

## 7. Decisions to confirm in /plan-task

- **D1 (R1):** server-RPC-for-all-mutations (A) vs CAS revision (B). Recommendation: A for HQ ledger/task writes; keep client commits only for readMarks via a dedicated lightweight RPC.
- **D2:** new `HqMessageKind` values `"activity"|"result"` vs reusing `"task"/"system"` + metadata. Recommendation: add kinds (cleaner rendering, schema-evolution safe with decoding defaults).
- **D3:** moderator seat = room resident thread vs separate seat + forwarding reactor. Recommendation: separate seat + forwarding (C2), keeps host/user channel intact and matches "moderator is a room member".
- **D4:** brainstorm round state location: task field vs observation rows. Recommendation: observation rows (`hqRegistryAppendObservation` exists) + task `attempt`-style counter.
- **D5:** MVP transport scope (R4): provider-instance-backed only. Recommendation: yes; phase-2 custom ACP.

## 8. Suggested implementation order (dependencies)

1. M1 contracts + C3 shared write path + M2 attempt fix (R8) — foundation, no behavior change.
2. R1 mitigation (D1) — MUST precede continuous server writes.
3. C4 dispatch + C5 capabilities + M3 tools (`t3_hq_task_create/dispatch`) — manual moderator-driven dispatch works end-to-end.
4. C1 mirror bridge + M6 wiring — room shows child output.
5. C2 moderator reactor (triggers + synthesis + watchdog) + M4 fallback — autonomous loop.
6. C6 brainstorm + `t3_hq_scoop` — B2 workflow.
7. Web M8–M15 (cards, tree, steering, settings) + tests M16/C7–C11.
