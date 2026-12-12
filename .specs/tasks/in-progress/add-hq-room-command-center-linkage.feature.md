# HQ agent-collaboration flagship（异构 agent 群聊协作 · 旗舰）

## Initial User Prompt

> 我思考了一下我最初的想法是 agent 合作，我不要去当那个信使，而且不是 vs code 出身的，我更喜欢像是我们拉个群相互交流可以共同完成任务，或者给我分配的任务，我可以让很多异构的 agent 拆解任务，然后逐个击破，或者主要很难的问题，可以集思广益。（m06899）
> 而且我很喜欢用异构的 agent 一起解决问题，这个是我个人的爱好吧。（m06921）
> 其实也可以在里面切换 agent 去干活，这样就可以不用打开那么多的桌面端软件占内存了。（m06787）

**定位（用户拍板）**：协作模式是 Binturong 的**旗舰**（用户的初心/「为什么」），coding 多线程模式是服务同事习惯的**辅助**。核心是**异构 agent 群聊协作**，用户**不当信使**——拉个群，一群异构 agent 自己交流、共同干活；接到任务能拆解→分派→逐个击破；遇到难题能集思广益。**异构是用户的热爱，必须做成一等公民。**

### Requirements

#### A. 编排者：主持人 agent 当大脑 + 系统管 plumbing（「不当信使」的命门）

- **主持人 agent（大脑，可配置，默认 Binturong/DSH）**：收到任务→拆解成子任务→按各家所长决定分派给哪些异构 agent→收集+综合结果；难题时组织集思广益。它本身也是群成员，发言进群聊。
- **系统（plumbing）**：为每个子任务起独立线程+worktree（隔离），用 provider driver 无头驱动 agent，把输出镜像进群聊，管状态/权限/消息桥。可靠性细节主持人不碰。
- **闭环**：用户派活 → 主持人拆解+分派 → 系统起隔离线程跑 → agent 输出镜像进群 → 主持人综合 → 群里呈现 → 用户拍板/追加。**全程用户不传话**，协调是主持人的活。
- 相对 t18 增量：主持人从「路由员」升级成「会拆解/综合/引导讨论的大脑」；新增 agent↔agent 互通（集思广益要看见彼此想法）。

#### B. 两种工作流

- **B1 拆解 + 逐个击破**（接到任务）：用户派任务 → 主持人拆解成子任务树、按能力分派（claude 推理 / codex 写码 / dsh 编排…）→ 系统起隔离线程+worktree 无头驱动；有依赖就排序（B 等 A，主持人把 A 产出喂进 B 的 scoped prompt）→ agent 并行干活、输出镜像进群（活动卡+任务卡 pending/working/done/failed）→ 主持人收集+综合 → 群里呈现拆解树+进度+结论。用户可改派/加子任务/拍板。
- **B2 集思广益**（难题）：用户抛难题 → 主持人多轮引导：第 1 轮各 agent 独立出想法 → 主持人归纳主题 → 第 2 轮各 agent 在彼此想法上补充/质疑 → 主持人综合出建议。agent 要看见彼此想法才能接力 → 桥**双向但受控**：主持人把「相关前序想法」舀进每个 agent 上下文（一勺，不是整条洪水）。群里呈现想法流+轮次+综合；用户可 steering（「聚焦 X」「再来一轮」）。
- **贯穿原则**：agent 之间**不直接私聊**，全部由**主持人中介**——agent 发言进群，主持人决定每个 agent 下一轮看见什么。既「不当信使」（中介是主持人不是用户），又守隔离（每个 agent 只拿到舀好的一勺）。

#### C. 异构一等公民（用户的热爱）

- 随手混搭不同 agent（claude/codex/dsh/grok/opencode…+ 自定义本地 ACP 实例 / ACP Registry）进群。
- 主持人**按各家所长分派**（capability-aware dispatch）。
- 群里看得出**谁贡献了什么**（署名气泡+各家身份/头像）。
- 用户能把自己喜欢的 agent 随时拉进群（bring-your-own）。

#### D. 联通管道（plumbing 地基，沿用 t18 已确认设计）

- **房间=指挥台**（room → thread → room）：房间消息派活 → 真实线程干活 → 产出自动回流房间。
- **驱动方=服务端编排**：Binturong spawn 真实线程、provider driver 驱动、镜像输出回房间。
- **省内存靠 provider-driver 无头模式**（`claude`/`codex`/`dsh --profile acp`），不开 agent 自己的 GUI；MCP-seat 只做自主参与可选补充。
- **触发**：直聊用户发消息即派给该联系人；群聊 @某联系人或点「派活」才开线程；闲聊不触发。
- **数据流**（复用现有契约）：触发→写 `HqTaskSetting`（proposed→approved→running，落定 roomId/agentKey，按需 branch/worktreePath）→ provider driver spawn 真实线程、引用写 `providerRef` → 镜像桥写 room log → 线程结束 `resultRef` 落定→done/failed→结果卡。
- **回流粒度**：agent 完整回复→气泡（非逐 token）；工具动作→紧凑活动卡；状态切换→状态卡；结果钉任务卡。原始 token 流留线程，点任务卡跳进去看细节。

#### E. 上下文隔离原则（整个设计的地基）

- **线程=agent 工作上下文，天生隔离**：每任务一条新线程+独立 worktree，任务 A 的 agent 看不到任务 B 的线程。
- **房间=给人看的共享时间线，不是 agent 上下文**：执行镜像桥单向输出（agent→房间）；集思广益时由主持人受控双向舀入（见 B2）。
- **污染只发生在「把整个房间历史塞进某 agent 上下文」**；无头派活给干净任务 prompt，比 MCP-seat（会 t3_hq_read 读房间）更隔离。
- **过滤由编排者做，不靠 agent 自己过滤**：人能在洪水里挑着看，agent 会把上下文窗口全吃进去喂越多越笨。主持人/服务端只注入相关那几条。一句话：房间是人的洪水，线程是 agent 的隔离杯，桥只倒该倒的那一勺。

#### F. 房间 UI（复用已落地三栏）+ 错误处理 + 测试

- **UI**：中栏呈现协作全过程——用户任务→主持人拆解卡（子任务树+分派）→各 agent 署名贡献气泡+工具活动卡→任务卡（点进去跳隔离线程）→主持人综合卡；集思广益加轮次标记+想法流。右栏成员/任务树/记录。用户动作只有派活/@/改派/拍板/steering/跳线程；协调动作都是主持人在做，用户看得见但不接手。
- **两层模型必须讲清（UX 硬要求）**：任务卡标「独立线程/worktree」；房间显示摘要/活动卡非全量上下文；派活可见注入了哪一勺 scoped 上下文；文案「群聊是给人看的公告板，agent 在独立小隔间里干活，互不污染」。
- **错误处理**：子任务失败→任务卡 failed→主持人重试≤2/改派别的 agent/升级给用户；主持人自己卡住→系统兜底 surfaced 给用户（用户只在异常出手，不当日常信使）；agent 刷屏/冲突→主持人禁言 10min；房间日志 2000 条归档；依赖死锁→主持人检测重排或问用户。
- **测试**：拆解树+分派（mock 主持人）、隔离+scoped prompt、镜像（输出进群/原始流留线程）、集思广益受控双向桥+轮次、失败重试/改派/升级、UI 拆解树渲染+任务卡导航+steering。

## Description

### What & Why

把 HQ 房间从「聊天板」升级为**异构 agent 协作指挥台**：用户拉群派活，主持人 agent（大脑）拆解任务、按各家所长分派、组织集思广益、综合结果；系统（plumbing）起隔离线程+worktree、无头驱动 provider、镜像输出回流、管状态/权限/消息桥。**用户全程不当信使**——协调是主持人的活，用户只派活/@/改派/拍板/steering/跳线程。这是 Binturong 的旗舰定位（用户初心 m06899/m06921/m06787）：异构 agent 像拉群一样直接协作，拆解逐个击破、难题集思广益，且省掉多桌面端 GUI 的内存。

### Who

- **用户**（异构爱好者/产品主人）：派活、看署名贡献、拍板/steering、随时 bring-your-own agent 进群。
- **主持人 agent**（每房一个，默认 Binturong/DSH，可配置）：拆解/分派/综合/引导；本身是群成员，发言进群。
- **成员 agent**（claude/codex/dsh/grok/opencode/自定义 ACP…）：在隔离线程里拿干净的 scoped prompt 干活。

### Constraints（硬约束）

1. **隔离原则（E 节，地基）**：线程=agent 隔离工作上下文；房间=给人看的时间线，不是 agent 上下文；任何 agent 不得被自动注入全量房间历史；入站上下文只有主持人受控舀入的一勺。
2. **主持人中介**：agent 之间不直接私聊；每个 agent 下一轮看见什么由主持人决定。
3. **无头驱动**：provider driver（`claude`/`codex`/`dsh --profile acp`）不开 agent GUI；MCP-seat 仅可选补充。
4. **契约复用**：沿用 `HqTaskSetting` 8 态状态机（proposed/approved/running/waiting_approval/blocked/done/failed/cancelled；running 需 providerRef，done/failed 落 resultRef）、`HqContextSetting`、room log、三栏 UI；Effect/Schema 风格，不另起平行数据模型。
5. **有界可靠性**：重试≤2；主持人卡住由系统兜底 surfaced，不依赖主持人自觉。

### Scope Included

- 两种工作流：B1 拆解+分派+依赖排序+隔离执行+综合；B2 多轮集思广益+受控双向桥+steering。
- 触发规则：直聊自动派活；群聊 @/「派活」才开线程；闲聊不触发。
- 异构一等公民：多 provider 混群、capability-aware 分派（内置默认+用户可编辑能力标签）、署名贡献、bring-your-own（自定义本地 ACP / ACP Registry）随时进群。
- 镜像桥回流粒度：完整回复→气泡、工具→活动卡、状态→状态卡、结果钉任务卡；原始流留线程，任务卡可跳转。
- 用户动作面：改派/加子任务/取消/拍板/steering/跳线程。
- 错误处理：失败重试≤2→改派→升级；主持人 stall 兜底；禁言 10min；日志 2000 条归档；依赖死锁检测；线程 pending question/approval → waiting_approval surfaced。
- 两层模型 UX 硬要求（任务卡标注、scoped 上下文可见、解释文案）。

### Scope Excluded

- coding 模式 R1 状态总览与 Orca 吸收（t20，辅助快赢，另行）；双模式选择开关（t19）。
- agent↔agent 直接私聊（永不做，违背中介原则）；把房间历史整段注入 agent 上下文（永不做，违背隔离原则）。
- 逐 token 镜像进群；启动 agent 自己的 GUI。
- MCP-seat 自主参与（仅可选补充，不在旗舰验收面）；能力自动探测（用标签，不做探测）。
- 多用户/多租户房间、跨机器编排扩展（t11 席位绑机器之外）。
- 主持人 prompt/协议、镜像桥订阅机制、@ 解析等**实现细节**——留 /plan-task 阶段。

### User Scenarios

**Primary**

- **S1 拆解+逐个击破（B1）**：用户群里 @主持人派「加功能+写测试+审一遍」→ 主持人拆 3 子任务按能力分派 → 3 条隔离线程+worktree 并行/按依赖跑 → 署名气泡+活动卡+任务卡进群 → 全终态后综合卡 → 用户拍板。全程零传话。
- **S2 集思广益（B2）**：用户抛难题 → 第 1 轮各 agent 独立出想法（轮次标记）→ 主持人归纳主题 → 第 2 轮各 agent 只拿主持人舀的相关前序想法补充/质疑 → 综合建议卡 → 用户 steering「聚焦 X，再来一轮」。

**Alternative**

- **S3 改派/加子任务**：用户改派子任务给另一成员（旧线程取消、新成员拿 scoped prompt 重跑）或追加子任务。
- **S4 bring-your-own**：协作中途拉自定义 ACP agent 进群，下一轮即可分派，无需重启。
- **S5 直聊派活**：直聊房间发消息直接派给该联系人，无需 @。
- **S6 跳线程**：点任务卡进隔离线程看原始流/工具细节。
- **S7 拍板/追加**：综合卡后用户采纳或追加要求，主持人继续闭环。

**Error**

- **S8 子任务失败**：failed 卡 → 重试≤2 → 改派 → 无可用成员则升级用户。
- **S9 主持人卡住**：系统兜底卡 surfaced（重试/换主持人/手动接管）；在跑成员线程不受影响。
- **S10 刷屏/冲突**：主持人禁言 10min（镜像折叠+停派新活），群里可见，自动解除。
- **S11 依赖死锁**：主持人检测循环依赖 → 重排或问用户，不允许无声卡死。
- **S12 线程等待**：pendingApproval/hasPendingQuestion → waiting_approval 卡 → 回应后回 running。
- **S13 日志归档**：2000 条后旧条目归档可回查，任务卡/线程导航不失效。

### NEEDS-CLARIFICATION（≤3，未决项以默认假设写成可测行为）

- **NC1 派活批准门**：每子任务显式用户批准，还是拆解卡展示后自动跑？默认假设：用户发起的任务拆解卡展示后子任务自动 approved→running（保「不当信使」），用户可随时取消/改派，仅破坏性/对外动作需显式拍板。需用户拍板。
- **NC2 B2 线程连续性**：每轮全新隔离上下文+受控舀入，还是每 agent 跨轮持久线程？默认假设：每轮全新隔离+舀入（含该 agent 自己上轮想法），隔离原则优先。需确认。
- **NC3 主持人 stall 阈值**：默认 120s 无协调进展触发兜底（可配置）；driver 显式失败立即兜底。数值需确认。

## Acceptance Criteria

> 编号 AC-01…AC-27；每条 Given/When/Then 可测。契约词汇（HqTaskSetting 状态/字段）为领域语言；实现机制留 /plan-task。NC1/NC2/NC3 相关行为按默认假设验收，拍板后若改假设则同步改对应 AC。

### B1 拆解 + 分派 + 隔离 + 综合

- **AC-01 拆解落卡**：Given 群房间含主持人与 ≥2 异构成员，When 用户 @主持人派一个可拆任务，Then 主持人在群里发拆解卡，列 ≥2 个子任务、每个含分派对象与理由；每个子任务持久化为 `HqTaskSetting`（roomId+agentKey 落定，初始 proposed）。
- **AC-02 能力分派**：Given 成员能力标签不同（如 codex=写码、claude=推理/审查），When 主持人拆解含写码与分析两类子任务，Then 写码子任务分派给写码标签成员、分析子任务分派给推理标签成员，且拆解卡上每个分派附能力理由。
- **AC-03 隔离执行**：When 子任务进入 running，Then 系统为其 spawn 专属线程+worktree，任务记录落 providerRef/branch/worktreePath；两个并发子任务的 providerRef 与 worktreePath 互不相同。
- **AC-04 依赖排序**：Given 子任务 B 显式依赖 A，When A 未 done，Then B 不进入 running；When A done，Then 主持人把 A 的产出摘要舀进 B 的派活 prompt，且该 scoped 注入在派活记录中可审查。
- **AC-05 综合卡**：When 一次派活的所有子任务到达终态（done/failed/cancelled），Then 主持人发综合卡：逐子任务结论+署名+总结论；群里呈现拆解树与每子任务最终状态。
- **AC-06 用户改派/追加/取消**：Given 子任务未终态，When 用户改派给另一成员，Then proposed/approved 任务直接换 agentKey，running 任务旧线程置 cancelled 并以新成员新线程重跑；When 用户追加子任务或取消子任务，Then 拆解树与任务卡同步更新。

### B2 集思广益 + 受控双向桥

- **AC-07 第 1 轮独立**：When 用户发起集思广益，Then 主持人开第 1 轮，每个参与 agent 的注入上下文不含其他 agent 的第 1 轮想法；群里想法以署名气泡呈现并带「轮次 1」标记。
- **AC-08 受控舀入**：When 进入第 2 轮，Then 每个 agent 的注入上下文只含主持人选定的相关前序想法（带出处署名），不含全量房间日志；注入内容在派活/轮次记录中可审查（一勺可见）。
- **AC-09 归纳+综合+steering**：Then 每轮结束主持人发轮次归纳，最终发综合建议卡；When 用户 steering「聚焦 X」或「再来一轮」，Then 下一轮注入与引导体现该约束/轮次标记 +1。

### 异构一等公民

- **AC-10 多 provider 混群（MVP 口径，D5 已决）**：Given 一个房间含 ≥2 种不同 **provider-instance-backed** driver 的成员（如 claude + codex，均为内置无头 driver），When B1 任务分派到两种 provider，Then 各自线程由各自 driver 无头驱动完成，全程不启动任何 agent GUI。**自定义 ACP（`acp|cli-bridge|http` transport）的无头派活明确为 phase-2**（经 `AcpRegistrySessions`，见 KD5/D5 与 Notes 跟进任务），不在 MVP 验收面；MVP 内此类 transport 派活返回 `unsupported_transport`，不静默成功。异构一等公民在 MVP 由「多内置 provider 混群无头协作」兑现，不因收窄而削弱。
- **AC-11 署名归属**：Then 每条镜像气泡/活动卡/结果卡显示贡献成员的身份（名称/头像/provider）；综合卡逐子任务归属到具体 agent。
- **AC-12 bring-your-own（MVP 口径，D5 已决）**：When 用户在协作中途添加自定义本地 ACP（或 ACP Registry）agent 为联系人并邀入群，Then 无需重启应用，该成员即刻在群里可见并可经 mcp-seat 发言参与；**provider-instance-backed 的 bring-your-own 成员**下一次拆解/集思广益轮次即可无头分派。自定义 ACP transport 的无头分派为 phase-2（同 AC-10）；MVP 对这类成员的分派尝试给出可见的 `unsupported_transport` 提示而非无声失败。

### 不当信使

- **AC-13 零传话闭环**：Given 脚本化 happy-path（S1），When 从用户派活到综合卡呈现，Then 期间所有协调消息（拆解/分派/追问/喂上下文/综合）的作者均为主持人或系统，必需的用户消息数 = 1（初始派活）；系统不出现任何要求用户复制/转述 agent 内容的提示。

### 镜像回流粒度

- **AC-14 粒度映射**：When agent 线程产出完整回复/工具动作/状态切换/最终结果，Then 房间分别收到：1 条署名气泡（非逐 token）/紧凑活动卡/状态卡/钉在任务卡的结果；原始 token 流不出现在房间日志中。
- **AC-15 任务卡跳转**：When 用户点任务卡，Then 打开该任务 providerRef 对应的隔离线程视图，可见完整原始转录与工具细节。

### 隔离原则

- **AC-16 干净派活**：When 新子任务派活，Then 其 prompt 只含任务描述+主持人选定的 scoped 上下文，不含无关房间历史；任务 A 的线程上下文中不含任务 B 线程的内容。
- **AC-17 单向镜像**：Then agent 执行只通过镜像桥向房间写；房间消息（含其他 agent 气泡）不自动追加进任何在跑 agent 的上下文；唯一入站路径是主持人在派活/轮次边界的受控舀入。

### 主持人失败兜底

- **AC-18 系统兜底**：When 主持人 120s（默认，可配置）无协调进展或其 driver 显式失败，Then 系统发兜底卡 surfaced 给用户，含重试主持人/更换主持人/手动接管动作；在跑成员线程不受影响；正常运行期间用户无需任何兜底操作。「无协调进展」按 KD8 定义：trigger/wake 转发给主持人 seat 后，该 seat 线程 120s 内无 `run.created`/`run.updated`/`message.updated`/`turn-item.updated` 事件；等待子任务终态且无 pending 协调义务时不计时。（NC3）

### 错误处理

- **AC-19 有界重试→改派→升级**：When 子任务 failed，Then 主持人最多重试 2 次（共 3 次尝试）；重试耗尽后改派给另一具备相应能力的成员，或无可用成员时升级用户（failed 任务卡+升级消息）；不出现无限重试。
- **AC-20 禁言**：When agent 刷屏或冲突、主持人执行禁言，Then 10 分钟内该 agent 的新镜像折叠为一条「已禁言」活动卡且不派新子任务；禁言事件群里可见；10 分钟后自动解除。
- **AC-21 归档**：When 房间日志达到 2000 条，Then 旧条目归档存储、时间线仍可浏览、归档条目可回查；任务卡与线程导航不失效。
- **AC-22 死锁检测**：Given 子任务依赖成环（A 等 B、B 等 A），When 主持人编排依赖，Then 在派活前检测出环并重排/打断或向用户提问；不出现无声永久 blocked。
- **AC-23 等待信号**：When 在跑线程上报 pendingApproval 或 hasPendingQuestion，Then 任务转 waiting_approval 并在群里 surfaced 等待卡；主持人或用户回应后任务回 running。

### 触发规则

- **AC-24 直聊自动派活**：When 用户在直聊房间发消息，Then 自动为该联系人创建任务并 spawn 线程，无需 @。
- **AC-25 群聊显式触发**：When 群房间消息 @某联系人或用户点「派活」，Then 才创建任务/开线程；When 群内闲聊（无 @ 无派活动作），Then 不创建任何任务或线程。

### 状态机与两层 UX

- **AC-26 状态机合规**：Then 任务状态迁移只走合法迁移表；进入 running 必有 providerRef；done/failed 必落 resultRef；非法迁移被拒绝且记录可查。
- **AC-27 两层模型讲清**：Then 任务卡带「独立线程/worktree」标注；派活时可见注入的 scoped 上下文（哪一勺）；房间含解释文案「群聊是给人看的公告板，agent 在独立小隔间里干活，互不污染」；房间视图不渲染任何 agent 的全量上下文。

### Traceability

AC-01…06↔FR2-5/7/9·A/B1/D·S1/S3/S7；AC-07…09↔FR8·B2·S2；AC-10…12↔FR10·C·S4；AC-13↔FR11·A 闭环·S1；AC-14…15↔FR6·D 回流粒度·S6；AC-16…17↔NFR1·E；AC-18↔FR12·F·S9；AC-19…23↔FR12/13·F·S8/S10/S11/S12/S13；AC-24…25↔FR1·D 触发·S5；AC-26↔NFR3·D 数据流；AC-27↔FR14·F UX 硬要求。
分析底稿：`.specs/scratchpad/business-hq-collaboration.md`（FR/NFR 全表、概念→契约锚点、假设 A1–A5、NC1–NC3）。

## Architecture Overview

> 依据：代码影响分析 [analysis-hq-collaboration.md](../../analysis/analysis-hq-collaboration.md)（`E:/aI-work/t3code-dev/.specs/analysis/analysis-hq-collaboration.md`，文件级 M1–M16/C1–C11、风险 R1–R10、待决 D1–D5）；业务底稿 [business-hq-collaboration.md](../../scratchpad/business-hq-collaboration.md)（`E:/aI-work/t3code-dev/.specs/scratchpad/business-hq-collaboration.md`，FR1–14/NFR1–7、假设 A1–A5、NC1–NC3）。本节给方案策略与关键决策；主持人 prompt 协议、镜像订阅接线（订阅/索引重建时机等实现细节）、@ 解析等仍留实现阶段。KD2 的事件→行映射是**契约级接口**（语义契约，非实现细节），在本节锁定。

### Solution strategy（两层：大脑 + plumbing）

- **大脑层 = 主持人 agent（LLM）**：跑在独立 moderator seat 线程上（D3：独立 seat + 转发 reactor，不复用房间 resident thread），通过新增 HQ MCP 工具（`t3_hq_task_create`/`t3_hq_dispatch`/`t3_hq_scoop`）做全部语义决策：拆解、能力分派、依赖排序、舀上下文、归纳综合、引导轮次。它本身是群成员，发言经既有 seat 通道进群。
- **plumbing 层 = 服务端 Effect 服务/reactor**：`HqModeratorReactor`（触发/综合唤醒/看门狗）、`HqDispatchService`（无头起隔离线程+worktree）、`HqMirrorBridge`（输出单向镜像回房间）、`registryWrite`（唯一锁写路径）、`capabilities`（目标解析）、`brainstorm`（受控舀入边界）。可靠性（隔离、状态机、锁、归档、兜底、限流）全在 plumbing，不依赖主持人自觉（NFR3）。
- **既有 `moderator.ts` 规则引擎保留为系统兜底**：只在 moderator-offline/moderator-stuck/未配置 agent 主持人时触发，正常流程归 agent 主持人，避免双主持人抢话（R10）。
- 闭环（AC-13 零传话）：用户派活 → reactor 转 scoped prompt 给主持人 seat → 主持人拆解+调 dispatch 工具 → 系统起隔离线程跑 → 镜像桥回流 → 子任务终态唤醒主持人综合 → 综合卡进群 → 用户拍板/steering。必需用户消息数 = 1。

### Key decisions（理由 + 取舍）

- **KD1 大脑/plumbing 切分，主持人=独立 seat 上的 LLM，reactor 只递事实不做思考。**
  理由：拆解/综合/引导是语义判断，规则引擎做不了；而可靠性细节若交给 LLM 自觉则不可验收（NFR3）。独立 seat + 转发（D3）保住 host/用户 resident 通道完整，且主持人天然有署名身份进群。
  取舍：多一跳 reactor→seat 转发与主持人 token 成本；换来「主持人是群成员」与兜底可独立测试。规则引擎与 agent 主持人并存需明确分工（R10：规则引擎仅兜底事件开火，记录带 `action` 可 retract）。

- **KD2 镜像桥 = 服务端 reactor，严格单向（agent→房间）。**
  新建 `HqMirrorBridge`（C1）订阅 `OrchestratorV2.streamDomainEvents`，照 `DelegatedTaskQuestionReactor` 既有形状（`KeyedLock.makeRunner` 按 roomId 串行 + `forkParked` + 全失败 `Effect.logWarning` 不断流）。事件→房间映射（**契约级接口**：锁定事件→行语义；订阅接线与索引重建时机等实现细节仍留实现阶段）：`message.updated`(assistant, `streaming:false`)→署名气泡（完整回复，非逐 token）；`turn-item.updated`(工具)→紧凑活动卡（按 run 合并防洪，R7）；`run.updated`(completed/failed)→`hqRegistrySetTaskStatus(done/failed,{resultRef})`+状态卡；`runtime-request.updated`(pending user_input/approval)→`waiting_approval`+attention 卡（AC-23）；`provider-session.detached`→presence/兜底输入。
  理由：现状房间时间线是客户端 merge（`mergeRoomStream`），只能看见 resident thread 转录——子线程输出没有任何回流路径，镜像桥必须是真新增服务端代码；原始 token 流留线程（AC-14/15）。参与者索引 `Map<ThreadId,{roomId,agentKey,taskId}>` 由 registry 构建、随 `ServerSettingsService.streamChanges` 重建，未索引线程事件立即返回。
  取舍：持续服务端写放大 R1 丢失更新竞态 → **必须先落 KD7 缓解再开镜像桥**；活动卡合并牺牲部分工具细节可见性（点任务卡跳线程看全量）。

- **KD3 无头派活用 `thread.create`+`initialMessage`，不直接调 `delegateTask`。**
  `HqDispatchService`（C4）：capabilities 解析目标 → `gitDriver.resolveCommit` 定 baseRef（复用 delegateTask 的跨仓 guard 模式，R3）→ `threadManagement.dispatch({type:"thread.create", createdBy:"system", creationSource:"server", initialMessage:{text:scopedPrompt, workspaceStrategy:{type:"worktree", baseRef, startFromOrigin:false}}})` → 子 run 带 `workspacePreparation` 时 `threadLaunch.prepareRun` → 锁内 `hqRegistrySetTaskStatus(running,{providerRef})`+落 branch/worktreePath。
  理由：`delegateTask` 要求调用方 MCP session 持有 active parent run（`parent_not_active`，OrchestratorMcpService.ts:2706–2718），服务端编排没有这个父；`thread.create` 是契约支持的无头路径（orchestrationV2.ts:3102–3144）。**隔离是结构性的**：子线程无 seatThreadId、无 HQ MCP 凭证 → 不能 `t3_hq_read`/`t3_hq_post`；唯一入站=scoped prompt，唯一出站=镜像桥（§E、AC-16/17、R6）。
  取舍：绕开 delegateTask 的 receipt 包装 → C4 用确定性 commandId 防重放（`ThreadManagementService.hasReceipt` 幂等已在 chokepoint）；worktree 准备失败须落 `failed`+resultRef+升级行，不无声卡死。

- **KD4 集思广益双向桥 = 主持人中介的受控 scoop，每轮全新隔离上下文。**
  `brainstorm.ts`（C6）+ `t3_hq_scoop`：系统强制边界（`maxRowsPerParticipant` 默认 5 + `maxChars` token 预算），主持人选相关性并把选中前序想法（带出处署名）编进每个参与者下一轮 prompt，经 `t3_hq_dispatch` 派活。每轮每 agent 全新线程（NC2 默认假设），舀入含该 agent 自己上轮想法；轮次状态用 observation rows + 任务计数（D4），内部记账复用 `hqRegistryAppendInternalMessage`。**不建任何 agent↔agent 直通道**——全部流向是 主持人→scoped prompt→子线程→镜像→主持人。
  理由：agent 要看见彼此想法才能接力（§B2），但整段房间注入违背 §E；「主持人决定每个 agent 下一轮看见什么」同时满足中介原则与隔离原则，且一勺可审查（AC-08）。
  取舍：每轮全新上下文失去自然记忆，主持人须显式舀「自己上轮想法」（额外协调开销）；换来隔离可测试、可审计。B1 依赖喂入（AC-04）与 B2 共用同一 scoop 机制，不另造桥。

- **KD5 能力分派 = 标签 + provider 实例解析，MVP 只派 provider-instance-backed 成员。**
  `capabilities.ts`（C5）`resolveDispatchTarget(agent, instances)`：按 `HqAgentSetting.transport/capabilities/model` 匹配 `ProviderInstanceRegistry`，复用 `resolveTargetRechecking` 语义 + project enablement 过滤；fallback 链：preferred model→同 driver 默认→另一 capable driver，fallback 结果写 dispatch 系统行让主持人可见。能力标签=内置 per-provider 默认+用户可编辑（A1），不做自动探测。
  取舍（D5/R4，**已决：MVP 收窄，AC-10/AC-12 已按此口径改写**）：`acp|cli-bridge|http` transport 今天没有无头线程创建路径。MVP 对这类 transport 返回 `unsupported_transport`（可见提示，不静默成功），自定义 ACP 无头派活走 phase-2（经 `AcpRegistrySessions`，Notes 跟进任务）；此类联系人仍可 mcp-seat 进群发言。AC-10 改为「≥2 个 provider-instance-backed driver（如 claude+codex）混群无头」；AC-12 保留「无重启入群 + mcp-seat 即刻参与」，无头派活限 provider-instance-backed 成员。**异构一等公民不因此削弱**：多内置 provider 混群无头协作 + 能力分派 + 署名归属在 MVP 全量交付；自定义 ACP 无头是显式 phase-2 承诺，非静默缩水。理由：补 ACP 无头路径是大型新增（新 launch 路径 + 会话生命周期），塞进 MVP 会放大 R4 之外的全部风险面。

- **KD6 契约复用、增量扩展，不加状态机新边。**
  `HqTaskSetting` 增 optional `attempt`/`retryOf`/`dependsOn`/`dispatchOrigin`；`HqMessageKind` 增 `"activity"|"result"`（D2：新 kind 渲染更干净，decoding defaults 兼容旧行）；重试=新任务+`retryOf`（`HQ_TASK_TRANSITIONS` 不动，终态无出边）；`attempt` 持久化修复 handlers.ts:689 硬编码 `attempt:1`（R8，**必须先于重试逻辑落地**；行号已核实：:657 是 `hqRegistrySetTaskStatus` 调用处，硬编码在 :689）。
  理由：NFR6 不另起平行数据模型；8 态状态机 + `hqRegistrySetTaskStatus` guard（running 需 providerRef、done/failed 落 resultRef）已满足 AC-26；2000 条归档、10min 禁言、retract 均已有 helper，直接复用。

- **KD7 单一锁写路径 + 客户端写收口（R1，最高风险，先行项）。**
  抽 `registryWrite.ts`（C3）为 handlers 与 reactors 的唯一 registry 写路径（`HQ_REGISTRY_LOCK` via `ThreadCommandExecutor.withLock` + append + archive + `updateSettings`），不依赖 `McpInvocationContext`。推荐 D1 选项 A：HQ registry 变更全部收口到服务端 RPC/工具，web 只发意图（readMarks 走轻量 RPC）。
  理由：web 现状 whole-registry read-modify-write 不走服务端锁（HqPage.tsx:355）；镜像桥+主持人 reactor 持续写后，客户端提交会覆盖服务端行（丢失更新）。**没有 R1 缓解不得上线镜像桥。**
  取舍：A 要改 web 全部写路径（工作量大于 B 的 CAS revision+重试），但 B 保留双写源复杂度与重试风暴风险。**D1 已决 = A**（服务端单一写源最干净，镜像桥上线后客户端不再持有可覆盖的整份 registry）。
  **D1=B 的依赖差量（fallback，若改判才启用）**：Step 4 由「server HQ 写 RPC」改为「M7 `serverSettings.ts` hqRegistry patch 加 revision/CAS 守卫 + 拒绝 stale 整份写」；Step 5 由 Large 缩为 Small「commit 携带 revision + 冲突 re-read 重试 helper」；其余步骤与依赖脊柱不变，R1 门禁（镜像桥不得先于 R1 缓解上线）同样适用。
  **readMarks / intent 轻量 RPC 面（A 必需；B 可保留客户端 CAS）**：`hq.submitIntent`（discriminated union：postUserMessage/createRoom/renameRoom/addAgent/removeAgent/setRoomMembership/setModerator/setCapabilityTags/upsertTask/taskAction/retractAction）+ `hq.markRead {roomId,messageId,at}`→服务端在 `HQ_REGISTRY_LOCK` 内经 C3 merge `registry.readMarks[roomId]`（latest-wins）→`{accepted}`，无整份 payload，客户端合并连续 mark 只发最新。method 常量 + Schema 置 `packages/contracts/src/hqRegistry.ts`（仿 `ORCHESTRATION_V2_WS_METHODS` orchestrationV2.ts:3851）；handler 注册 `apps/server/src/ws.ts`(:1996 模式)；鉴权 `apps/server/src/auth/RpcAuthorization.ts`(:43 模式)；埋点 `apps/server/src/observability/RpcInstrumentation.ts`(:15 模式)；web client 仿 `apps/web/src/state/orchestration.ts`。

- **KD8 自治循环有界 + 兜底不靠 presence。**
  确定性 commandId/messageId（`server:hq-moderator-trigger:<roomId>:<messageId>`）防重复唤醒；语义 ping-pong（R2）靠轮次上限、重试≤2、每房派活限速（复用 flood window）、主持人预算 guard 约束。看门狗（NC3 默认 120s 无协调进展，可配置；driver 显式失败立即触发）键 off run 事件而非 presence——`onlineSeatKeys()` 现为空 stub（R5），presence 接 `provider-session.*` 投影是并行修复项。主持人 stuck → `runModerator({type:"moderator-stuck"})` → attention 兜底卡（重试/换主持人/手动接管），在跑成员线程不受影响（AC-18）。
  **「协调进展」定义（AC-18 可测口径）**：计时器在 reactor 把 trigger/wake 转发给主持人 seat（产生一个协调义务）时启动；主持人 seat 线程上任何 `run.created` / `run.updated`(status 变化) / `message.updated`(assistant，含 streaming) / `turn-item.updated`(工具调用) 域事件都重置计时器；义务完成（综合卡已发，或全部子任务终态且无 pending wake）清除计时器；**等待子任务终态且无 pending 协调义务时不计时**；主持人 seat `run.updated` failed → 立即兜底，不等 120s。

### Components

| 组件                           | 位置                                                     | 职责                                                                                                      |
| ------------------------------ | -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `HqMirrorBridge`（C1，新）     | `apps/server/src/orchestration-v2/HqMirrorBridge.ts`     | 子线程域事件→房间 ledger 行 + 任务生命周期；单向，KD2                                                     |
| `HqModeratorReactor`（C2，新） | `apps/server/src/orchestration-v2/HqModeratorReactor.ts` | 派活触发（直聊自动/群聊@或派活）、子任务终态→综合唤醒、看门狗兜底；KD1/KD8                                |
| `registryWrite`（C3，新）      | `apps/server/src/mcp/toolkits/hq/registryWrite.ts`       | 唯一锁写路径（handlers+reactors 共用）；KD7                                                               |
| `HqDispatchService`（C4，新）  | `apps/server/src/mcp/toolkits/hq/dispatch.ts`            | scoped prompt→`thread.create`+worktree+`prepareRun`→running{providerRef}；KD3                             |
| `capabilities`（C5，新）       | `apps/server/src/mcp/toolkits/hq/capabilities.ts`        | 能力标签→provider 实例解析+fallback 链；KD5                                                               |
| `brainstorm`（C6，新）         | `apps/server/src/mcp/toolkits/hq/brainstorm.ts`          | 受控 scoop 边界+轮次记账；KD4                                                                             |
| HQ MCP 工具扩展（M2/M3）       | `apps/server/src/mcp/toolkits/hq/{tools,handlers}.ts`    | 新工具 `t3_hq_task_create`/`t3_hq_dispatch`/`t3_hq_scoop`；主持人 seat 可移动本房任意任务；attempt 持久化 |
| 契约扩展（M1）                 | `packages/contracts/src/hqRegistry.ts`                   | KD6 字段/kind/主持人配置；状态机不变                                                                      |
| Web 协作 UI（M8–M15）          | `apps/web/src/components/hq/*`、`apps/web/src/hq/*`      | 触发路由、拆解树/活动卡/结果卡/轮次标记/署名、steering、两层 UX 标注、写路径收口                          |

接线：两个 reactor 按 `DelegatedTaskQuestionReactor` 模式进 `apps/server/src/server.ts` `layerRuntimeCoreDependenciesBase`（:723–728 同款）；新服务经 `McpHttpServer.ts` `layerHqToolkit`（:1322–1326）注入；镜像行经既有 `ServerSettingsService.streamChanges`→`usePrimarySettings` 到 web，**无新传输**。

### Data flow

**B1 房间→线程→房间（拆解+逐个击破）**

1. 用户在房间发消息 → web 经服务端 RPC 写 ledger（KD7）；直聊自动触发，群聊需 @主持人/成员或「派活」动作（AC-24/25）。
2. `HqModeratorReactor` 命中触发 → `message.dispatch`（`creationSource:"server"`，`queue_after_active`）向主持人 seat 递 scoped prompt：房间目标 + 有界近期 ledger 摘录 + 任务板（本房 `HqTaskSetting[]`）+ 成员能力卡。
3. 主持人拆解 → `t3_hq_task_create` 落子任务（proposed，roomId/agentKey/dependsOn）→ 群里拆解卡；NC1 默认：展示后自动 approved。
4. 主持人按能力调 `t3_hq_dispatch` → C5 解析目标 → C4 `thread.create`+worktree → 锁内 running{providerRef/branch/worktreePath}；依赖任务等前置 done，主持人把前置产出摘要舀进其 prompt（AC-04）。
5. 子线程跑 → `HqMirrorBridge` 按 KD2 映射写署名气泡/活动卡/状态卡；pending question/approval → waiting_approval surfaced（AC-23）。
6. 子任务终态 → 镜像桥落 done/failed+resultRef+结果钉任务卡；reactor 唤醒主持人 → 失败走重试≤2/改派/升级（KD6/KD8），全终态后主持人发综合卡（AC-05）。
7. 用户点任务卡 → `HqPage.openTask`（既有，:388）按 providerRef 跳隔离线程看原始流（AC-15）；拍板/追加 → 回步骤 2。

**B2 集思广益轮次循环**

1. 用户抛难题 → 主持人开轮 N：对每个参与者调 `t3_hq_dispatch`，prompt=难题+（N>1 时）`t3_hq_scoop` 舀回的主持人选定前序想法（带署名，含自己上轮）；每轮全新隔离线程（NC2）。
2. 各 agent 独立产出 → 镜像桥回流署名气泡+「轮次 N」标记；第 1 轮注入互不含彼此想法（AC-07）。
3. 轮内全终态 → reactor 唤醒主持人 → 主持人发轮次归纳；决定下一轮（继续/综合）；用户 steering「聚焦 X/再来一轮」作为新触发进下一轮 prompt（AC-09）。
4. 主持人发综合建议卡 → 用户拍板。循环受轮次上限约束（KD8）。

### Contracts to add/extend（均 Effect/Schema，增量 optional，decoding defaults 兼容旧行）

- `HqTaskSetting`：`attempt?: number`（持久化重试计数）、`retryOf?: string`（重试=新任务）、`dependsOn?: ReadonlyArray<string>`、`dispatchOrigin?: "moderator"|"user"|"system"`；`providerRef/branch/worktreePath/resultRef/parentContextId` 已存在直接用。
- `HqMessageKind`：+`"activity"`（工具活动卡）+`"result"`（钉任务卡结果）（D2）。
- `HqRegistry.moderator`：+`model?`/`promptProfile?`（主持人可配置，A5）。
- `HqAgentSetting`：+用户可编辑能力标签（内置 per-provider 默认，A1；具体字段形状留 /plan-task）。
- 新 MCP 工具契约：`t3_hq_task_create`/`t3_hq_dispatch`/`t3_hq_scoop`（`Tool.make` + `failure: OrchestratorMcpFailure` + `failureMode:"return"` 既有 idiom；工具面预算测试需更新，R9）。
- 服务端 RPC（KD7 选项 A）：HQ registry 变更意图提交 + readMarks 轻量写；`HQ_TASK_TRANSITIONS` 不变。

### Expected changes（与分析 §2 一致）

- **Create（11）**：C1 `HqMirrorBridge.ts`、C2 `HqModeratorReactor.ts`、C3 `registryWrite.ts`、C4 `dispatch.ts`、C5 `capabilities.ts`、C6 `brainstorm.ts` + 测试 C7–C11（镜像映射/触发与兜底/派活生命周期/能力解析/scoop 边界与隔离）。
- **Modify（16 项，20 物理文件）**：M1 契约；M2/M3 HQ handlers+tools（新工具、主持人权限、attempt 修复、presence）；M4 规则引擎兜底（+moderator-stuck）；M5/M6 接线（McpHttpServer/server.ts）；M7 serverSettings（仅 D1 选 B 时）；M8–M15 web（HqPage 触发与写收口、chat.ts 强 dedupe、registry.ts 默认、HqStreamPane/HqMessageRow 新卡种+署名、HqDetailsPane 依赖树+改派、HqRegistrySettings 主持人/能力/bring-your-own、model.ts 镜像感知）；M16 既有 5 测试文件扩展。
- **Delete：无**（规则引擎保留为兜底）。
- **依赖序**（分析 §8）：契约+C3+attempt 修复 → R1 缓解（KD7）→ C4/C5+派活工具 → C1 镜像 → C2 自治循环+兜底 → C6 集思广益 → web+测试。整体风险 HIGH（R1 并发模型变更、R2 自治循环），均有明确缓解，无阻塞性未知。

## Implementation Process

> **依据**：Architecture Overview（KD1–KD8）+ 分析 §8 依赖脊柱：**契约+C3+attempt 修复 → R1 缓解（KD7）→ C4/C5+派活工具 → C1 镜像 → C2 自治循环+兜底 → C6 集思广益 → web+测试**。
> **决策状态（本阶段锁定）**：D1=**A**（全部 HQ 写收口服务端 RPC；B fallback 差量见 KD7，仅替换 Step 4/5 内容与体量）；D2=新 `HqMessageKind` `"activity"|"result"`；D3=主持人独立 seat + 转发 reactor；D4=轮次记账走 observation rows；D5=MVP 只派 provider-instance-backed 成员（**AC-10/AC-12 已按此口径改写**，自定义 ACP 无头 = phase-2 显式承诺）。NC1–NC3 按默认假设接受，若用户变更同步对应 AC。
> **体量**：Small ≤ 半天，Medium ≤ 2 天，Large ≤ 5 天（单人）；无步骤超 Large。分片草稿（AC 覆盖矩阵/风险映射/度量）：`.specs/scratchpad/decomposition-hq-collaboration.md`。
> **写作用域提示（已校正）**：`apps/server/src/mcp/toolkits/hq/handlers.ts` 由 Step 3/6/9/13 共享，**串行合并序 3→6→9→13**（13 的 `t3_hq_scoop` 在 9 之后）。`apps/server/src/orchestration-v2/HqModeratorReactor.ts` 由 Step 11/12/13 共享，**串行合并序 11→12→13**（12 看门狗臂、13 scoop 触发各占不同函数，但同文件须按序合并）。`apps/server/src/server.ts:723–728` 接线区由 Step 10/11 共享，序 10→11。**Step 14/15 共享 `apps/web/src/hq/chat.ts`（原"文件不相交"判断有误，已校正）**：15 改 `mergeRoomStream`(:427)、14 改 `parseMentions`(:114)/触发函数，**chat.ts 串行合并序 15→14**；其余文件（14=HqPage.tsx；15=registry.ts/HqStreamPane/HqMessageRow/model.ts）不相交可并行。`apps/server/src/mcp/toolkits/hq/tools.ts` 由 Step 6/9/13 共享，**串行合并序 6→9→13**（6 offline 文案 :94–95、9 两新工具+post action、13 scoop 工具；G3 补）。`apps/server/src/mcp/McpHttpServer.ts` `layerHqToolkit`（:1322–1326）由 Step 8/13 共享，**序 8→13**（8 注入 C4/C5、13 注入 C6；13 经 11→8 传递保证 8 先合并；G3 补）。行号以函数名为准（行号会漂移）。

### 并行调度（Parallelization）

> **调度口径（earliest-start，G2 已澄清）**：下方波次（Wave）= 拓扑 earliest-start 层级，**仅为报告分组，不是派发屏障**。派发门禁只有两条：① 全部 `Depends on` 已合并+targeted 绿；② 写作用域串行合并序轮到。任一步骤满足这两条即可派发，**不必等待同波其他步骤**；同波就绪步骤一次性并发派发（受容量上限 8 限制）。`Depends on` = 硬前置（须合并+绿）；`Parallel with` = 无写作用域冲突、可时间重叠的步骤。**关键路径深度 = 10 波**，峰值宽度 = 4（Wave 8）。

**文本并行图（∥ = 同波并发）**：

```
Wave 1  ─ [1]
Wave 2  ─ [2]
Wave 3  ─ [3] ∥ [7]
Wave 4  ─ [4] ∥ [6] ∥ [8]
Wave 5  ─ [5] ∥ [9]
Wave 6  ─ [10] ∥ [17]
Wave 7  ─ [11] ∥ [15]
Wave 8  ─ [12] ∥ [13] ∥ [14] ∥ [16]
Wave 9  ─ [18]
Wave 10 ─ [19]
```

**关键路径**：`1→2→3→4→5→10→11→12→18→19`（10 节点 / 9 边）。瓶颈 = R1 门禁（Step 10 镜像写须待 Step 4+5 写路径收口合并）+ Step 11 综合须待 Step 10。此脊柱与分析 §8 一致，**不得为提速而绕过 R1**。

**Agent 选型图例**（rubric：opus 默认/复杂判断，sonnet 简单高体量，haiku 琐碎）：

- **opus**（11 步，复杂/新颖/正确性关键）：3, 4, 5, 8, 9, 10, 11, 12, 13, 15, 18。
- **sonnet**（6 步，规格明确的中等体量机械改动）：2, 6, 7, 14, 16, 17。
- **haiku**（2 步，琐碎验证/文档）：1, 19。
- 选型依据：Large + 新设计 + 隔离/并发/时序正确性 → opus；Medium + 复用既有语义 + 表单/props/文案 → sonnet；纯 grep/跑测试/落盘文档（决策已预先锁定）→ haiku。

**子代理执行指令（Sub-agent Execution Directive — MUST）**：

1. **MUST earliest-start 并发派发（非波次屏障，G2 修复）**：派发门禁只有两条——全部 `Depends on` 已合并+targeted 绿（MUST 2）、写作用域串行合并序轮到（MUST 3）。任一步骤满足这两条即可派发，**不必等待同波其他步骤**；波次仅为拓扑报告层级。同波就绪步骤一次性并发派发（上限 8），不得无故串行化。例：Step 15 依赖 {2,10}，Step 10 合并后即可派发，无需等 Step 17；Step 9 依赖 {3,8}，无需等 Step 5。
2. **MUST 硬前置门禁**：任一步骤开工前，其全部 `Depends on` 步骤须已合并且 targeted 测试绿；未满足不得派发。
3. **MUST 写作用域串行合并**：handlers.ts 序 3→6→9→13；HqModeratorReactor.ts 序 11→12→13；server.ts 接线区序 10→11；chat.ts 序 15→14；tools.ts 序 6→9→13；McpHttpServer.ts layerHqToolkit 序 8→13；HqRegistrySettings.tsx 序 5→17。同文件后序步骤须待前序合并后再合并（即便波次允许时间重叠）。
4. **MUST R1 门禁**：Step 10 镜像桥的写路径在 Step 4+5 合并前**禁用**（feature-flag/守卫）；并发测试须证明客户端 intent 与镜像写交错无丢行。
5. **MUST 按指派模型执行**：每步用其 `Agent` 标注的模型（opus/sonnet/haiku）；不得降级复杂步骤到 sonnet/haiku。
6. **MUST 确定性测试机制**：主持人 E2E（AC-13 scripted S1）用 `apps/server/src/orchestration-v2/testkit/` 的 `ProviderReplayHarness`/`DeterministicRuntime` + ndjson transcript fixtures 脚本化 LLM 工具调用，**禁止 live LLM**；reactor 单测用 `Stream.fromQueue`/`Stream.make` 伪造 `streamDomainEvents`；看门狗用 fake-clock（119s 不触发 / 120s 触发 / failed 立即）。
7. **MUST 浏览器测试机制**：web 步骤（5/14/16/17）用 vite browser 项目（`apps/web/vite.config.ts:144` provider=playwright，setupFiles=`apps/web/test/browserSetup.ts`），命名 `*.browser.test.tsx` 与被测组件同目录；目标路径见各步产出。
8. **MUST 开工前重 grep 锚点**：行号会漂移，以函数名为主引用；每步开工前复核锚点仍在 HEAD。
9. **MUST 体量上限**：无步骤超 Large（≤5 天）；超出须先拆分再派发。
10. **MUST 契约不变量**：`HQ_TASK_TRANSITIONS`（hqRegistry.ts:509–520）逐字不变；新字段一律 `Schema.optional` + 旧行解码默认；旧行 fixture 测试须绿。
11. **MUST E2E 流水线**：场景编写可流水线（S1–S7 待 Step 11、S8–S13 待 Step 12 即可开工），但 Step 18 全套绿门禁须待 Step 11–17 全部合并。
12. **MUST 每步收尾验证**：targeted `vp test run <files>` + typecheck/lint 绿后才标记完成；根 `pnpm test`=`vp run -r test`。
13. **MUST 每步全部产出文件单次原子合并（G3 补）**：一个步骤的所有产出文件（含共享文件与测试）须作为单次原子合并提交，不得把同一步骤拆成多次跨文件合并（避免共享文件半更新态被后序步骤读到）；合并前 targeted 测试+typecheck/lint 须绿（MUST 12）。
14. **MUST 按 Verification 门禁评审（QA）**：每步按其 `Verification` 级别评审——HIGH→Panel（3 独立评审，均分 ≥4.0 且无单项均分 <3.0）、MEDIUM→Single（≥4.0）、LOW→None（机械清单）；未过阈值须返工重评，评审记录汇入 Verification Summary 表。测试策略按各步 `Test Strategy` 的 Test Matrix 与 Test Cases to Cover 执行（每条 AC ≥1 用例，含 BVA 边界）。

**新增风险（rollout / 回滚 / NC 反转）**：

- **R11 版本偏斜 + 在途任务迁移（Med，Step 4/5 写路径切换）**：切换窗内旧客户端（整份 registry commit）与新服务端（intent RPC）可能共存；旧写路径下创建的在途任务不得丢失。缓解：原子切换 + feature-flag；服务端在 intent 路径生效后拒绝 stale 整份 commit（version-skew 守卫）；切换前 drain 在途写；迁移测试（旧行→新 intent 路径无丢行）。
- **R1 门禁事后失败回滚（Step 10 合并后）**：若 R1 并发测试在合并后暴露丢行，回滚程序 = 撤销 Step 5 web 收口（恢复整份 commit 于 flag 后）、保留 Step 4 服务端 intent（增量向后兼容）、按 KD7 D1=B fallback 差量改道（见 Notes）。Step 4 intent 设计须保持可加性以便回滚。
- **NC1/NC2 反转返工影响**：NC1（自动 approve）若反转 → 重开 Step 9 派活审批门（dispatch 须显式 approve，AC-04 守卫改写）；NC2（每轮全新上下文）若反转 → 重开 Step 13 线程生命周期（复用线程而非每轮新建，AC-07/08 隔离口径改写）。二者反转均须同步对应 AC 与测试。

### Setup

#### Step 1 — 基线验证与决策锁定 [DONE]

- **目标**：确认代码锚点在 HEAD 仍有效，锁定 D1–D5，改动前拿到绿色基线。
- **产出**：决策记录（scratchpad §1）；基线测试结果。
- **成功标准**：
  - 既有 **7** 任务相关测试文件在 HEAD 全绿：`apps/server/src/mcp/toolkits/hq/{handlers,moderator,roomLog,messageArchive,threadMemory}.test.ts`（5）、`apps/web/src/hq/{model,registry}.test.ts`（2）（targeted 用 `vp test run <files>`，根 `pnpm test`=`vp run -r test`）。**注**：原"既有 5"漏列 `messageArchive.test.ts`/`threadMemory.test.ts`，而 Step 10 触归档路径，须纳入基线。
  - 锚点复核：`handlers.ts:689` 硬编码 `attempt:1`；`HqPage.tsx:355` 整份 registry commit；`server.ts:723–728` reactor 接线；`McpHttpServer.ts:1322–1326` `layerHqToolkit`；`orchestrationV2.ts:3102–3144` `thread.create`。
  - D1–D5 决策与 NC1–NC3 默认假设记入 scratchpad；AC-10/12 新口径已同步 Acceptance Criteria。
- **子任务**：(1) 跑基线测试；(2) 逐一复核锚点；(3) 记录决策；(4) NC1–NC3 列为待用户确认项（非阻塞，按默认接受）。
- **Depends on**：无。**Parallel with**：无（Wave 1 独占）。**Agent**：haiku（决策已预先锁定，本步纯验证+记录，琐碎）。**Wave**：1。
- **风险+缓解**：锚点漂移（Low）→ 每步开工前重 grep，以函数名而非行号为主引用。
- **体量**：Small。**覆盖**：全部步骤前置；KD5/D5 口径闭环。
- **Verification**：级别 **LOW → None**（纯验证+记录，无新代码/逻辑，Gate 0 SkipAll）。无 rubric；以机械清单核验：① 7 基线测试文件全绿（targeted `vp test run`）；② 5 锚点逐一复核仍在 HEAD（`handlers.ts:689` / `HqPage.tsx:355` / `server.ts:723–728` / `McpHttpServer.ts:1322–1326` / `orchestrationV2.ts:3102–3144`）；③ D1–D5 + NC1–NC3 记入 scratchpad；④ AC-10/12 新口径已同步 Acceptance Criteria。任一基线红 → 阻塞上报，不进入 Step 2。
- **Test Strategy**：Gate 0 SkipAll（本步不新增测试；基线运行本身即核验）。Rejected：unit/integration/component/e2e/contract/smoke/property（无新逻辑产出，仅跑既有套件+grep 锚点）。

### Foundational

#### Step 2 — 契约扩展 + 纯 helper 上移（M1，KD6） [DONE]

- **目标**：增量 optional 字段 + 新行种 + 主持人配置 + 能力标签；把 web-only 纯 helper 上移 contracts 供服务端复用；旧行解码不破。
- **产出**：`packages/contracts/src/hqRegistry.ts`（+契约测试）；`apps/web/src/hq/registry.ts` 改 re-export。
- **成功标准**：
  - `HqTaskSetting` + `attempt?`/`retryOf?`/`dependsOn?`/`dispatchOrigin?`（均 `Schema.optional`）；`HqMessageKind` + `"activity"|"result"`；`HqRegistry.moderator` + `model?`/`promptProfile?`；`HqAgentSetting` + `capabilityTags?: ReadonlyArray<string>`（内置 per-provider 默认置 `resolveHqRegistry`）。
  - **`HqAgentSetting.seatThreadId`（hqRegistry.ts:38）由必填改 `Schema.optional` + 旧行解码默认**：provider-instance-backed 成员（含主持人）可在 seat provisioning 前存在；旧行带 seatThreadId 仍解码不破。**此为主持人独立 seat 自动 bootstrap（Step 11 `ensureModeratorSeat`）与 BYO 免粘贴（Step 17）的契约前提**（修复 judge gap 1：seat 创建今日为手工粘贴，分析 §1.6 L44–45）。
  - `HQ_TASK_TRANSITIONS`（hqRegistry.ts:509–520）逐字不变；旧行 fixture 解码测试通过。
  - `hqRegistryUpsertTask`（现 apps/web/src/hq/registry.ts:627）与 `hqRegistryAppendInternalMessage`（:712）上移 `packages/contracts/src/hqRegistry.ts`（纯函数，仿 `hqRegistryAppendMessage`:614 写法），web re-export，既有 import 不破——**服务端 task_create（Step 9）与 brainstorm（Step 13）依赖此上移**。
- **子任务**：(1) Schema 字段扩展；(2) 新 kind + `HqMessageView` kind 字面量同步预览（tools.ts:75，正式改在 Step 9）；(3) helper 上移 + web re-export；(4) 旧行解码测试；(5) capabilityTags 默认表；(6) seatThreadId 改 optional + 旧行解码默认。
- **Depends on**：Step 1。**Parallel with**：无（Wave 2 独占）。**Agent**：sonnet（规格明确的 Schema 扩展 + helper 上移，高体量机械改动）。**Wave**：2。
- **风险+缓解**：Schema 演进破坏旧持久化行（Med）→ 仅 optional + 解码默认 + 旧行 fixture 测试；helper 上移破坏 web import（Low）→ re-export 保原路径可用。
- **体量**：Medium。**覆盖**：M1/M10（部分）；AC-26 基础、AC-01/04/06/19 字段基础；KD6。
- **Verification**：级别 **HIGH → Panel**（3 独立评审，均分 ≥4.0 且无单项均分 <3.0；契约是全部后续步骤的地基，破坏旧行=系统性故障）。阈值 4.0/5.0。定制 rubric（权重 Σ=1.0）：

  | 准则                          | 权重 | 5/5 标准                                                                          |
  | ----------------------------- | ---- | --------------------------------------------------------------------------------- |
  | 契约不变量                    | 0.35 | `HQ_TASK_TRANSITIONS` 逐字不变；新字段全 `Schema.optional`；旧行 fixture 解码全绿 |
  | helper 上移正确性             | 0.25 | 纯函数语义不变；web re-export 原 import 不破；服务端可调用                        |
  | seatThreadId optional 化      | 0.20 | 必填→optional+解码默认；旧行带值仍解码；bootstrap/BYO 前提成立                    |
  | capability/moderator 字段形状 | 0.10 | capabilityTags 内置默认表 + moderator model?/promptProfile? 符合 KD5/A1/A5        |
  | 测试覆盖                      | 0.10 | 旧行/新字段/transition 表/round-trip 用例齐且绿                                   |

- **Test Strategy**（criticality：HIGH；Gates：0 OFF · 1 unit ON · 2 integration ON（contracts↔web re-export 跨包边界）· 3 OFF（无 UI）· 4 contract OFF（server+web 同仓同部署）· 5 smoke OFF（无部署探针）· 6 property OFF（旧行 fixture 表驱动已覆盖解码不变量，避免新增 fast-check 依赖））：

  **Test Matrix**

  | Rationale                                | Type        | Size  | Framework               | Dependencies                                       | Gate |
  | ---------------------------------------- | ----------- | ----- | ----------------------- | -------------------------------------------------- | ---- |
  | 旧行解码不破+新字段 optional 默认        | unit        | small | vitest（`vp test run`） | 旧行 JSON fixtures（有/无 seatThreadId、无新字段） | 1 ON |
  | transition 表逐字不变+合法/非法迁移      | unit        | small | vitest                  | 表快照+8 态迁移对                                  | 1 ON |
  | helper 上移服务端可用+web re-export 不破 | integration | small | vitest                  | packages/contracts ↔ apps/web re-export            | 2 ON |
  | capabilityTags 默认表+moderator 字段形状 | unit        | small | vitest                  | resolveHqRegistry fixture                          | 1 ON |

  **Rejected**：component/e2e（无 UI）、contract gate（同部署）、smoke（无探针）。**Skipped**：property-based（fixture 表覆盖解码不变量，不引新依赖）。

  **Test Cases to Cover**
  - **AC-26 状态机合规（基础）**：
    - [unit] Given `HQ_TASK_TRANSITIONS`，When 与基线快照逐字比对，Then 完全一致（无新边/删边）。
    - [unit] Given 8 态全部合法迁移对，When 校验，Then 全允许（table-driven）。
    - [unit] Given 非法迁移（终态出边 / running 无 providerRef / done|failed 无 resultRef），When 校验，Then 拒绝（每条非法边各一例，BVA）。
  - **AC-01/04/06/19 字段基础**：
    - [unit] Given 旧行无 attempt/retryOf/dependsOn/dispatchOrigin，When 解码，Then 成功且新字段缺省（不报错）。
    - [unit] Given 新行 attempt=2/retryOf/dependsOn=["A"]/dispatchOrigin="moderator"，When 解码+编码 round-trip，Then 字段保真。
    - [unit] Given dependsOn 数组，When `hqRegistryUpsertTask` 处理，Then 依赖关系保留（纯函数语义不变）。
  - **AC-12 seatThreadId optional（bootstrap/BYO 契约前提）**：
    - [unit] Given 旧行带 seatThreadId，When 解码，Then 原值保留不破。
    - [unit] Given 新行缺 seatThreadId（未 provisioning），When 解码，Then 成功（optional，不强制必填）。
  - **helper 上移**：
    - [integration] Given helper 上移 contracts，When 服务端 import 调用，Then 行为与上移前一致。
    - [integration] Given web 原 import 路径，When re-export 后既有 import，Then 编译+行为不破。
  - **capability/moderator 字段**：
    - [unit] Given 无用户 capabilityTags，When `resolveHqRegistry`，Then 落内置 per-provider 默认表。
    - [unit] Given moderator 带 model?/promptProfile?，When 解码，Then optional 保真、缺省不破。

#### Step 3 — 单一锁写路径 + attempt 持久化（C3 + M2a，KD6/KD7，R8） [DONE]

- **目标**：抽 `registryWrite.ts` 为 handlers 与 reactors 唯一 registry 写路径（不依赖 `McpInvocationContext`）；修假重试计数。
- **产出**：`apps/server/src/mcp/toolkits/hq/registryWrite.ts`；`handlers.ts` 委托它；`handlers.test.ts` 扩展。
- **成功标准**：
  - C3 导出 `persistRegistryChange`（保留 handlers.ts:88 append→`archiveBeyondCap`→`updateSettings` 序列），包在 `ThreadCommandExecutor.withLock(HQ_REGISTRY_LOCK)`；可在纯 Effect 上下文调用（reactor 可用）。
  - 全部 7 个既有工具 handler 经 C3 写；服务端无第二写路径（grep `updateSettings({hqRegistry` 仅出现在 C3 与 serverSettings 自身）。
  - `handlers.ts:689` `attempt:1` → 沿 `retryOf` 链真实计数（`task.attempt`），`runModerator` 收真实 attempt；重试=新任务+`retryOf`，`HQ_TASK_TRANSITIONS` 不变。
  - 新测试：重试链第二次失败报 attempt=2；既有 handlers 测试全绿。
- **子任务**：(1) 抽 C3；(2) handlers 迁移；(3) attempt 持久化 + retryOf 链计数；(4) 测试。
- **Depends on**：Step 2。**Parallel with**：Step 7（Wave 3；3=registryWrite.ts/handlers.ts，7=capabilities.ts，文件不相交）。**Agent**：opus（C3 重构 + attempt 持久化，正确性关键，R8）。**Wave**：3。**写作用域**：handlers.ts 串行序首位（3→6→9→13）。
- **风险+缓解**：重构回归（Med）→ 保函数签名 + 既有套件；残留双写路径（Med）→ grep 门禁。
- **体量**：Medium。**覆盖**：C3/M2（部分）；R8；AC-19/26 基础；KD6/KD7。
- **Verification**：级别 **HIGH → Panel**（3 独立评审，均分 ≥4.0 且无单项均分 <3.0；单一写路径+真实 attempt 是 R1/R8 地基，正确性关键）。阈值 4.0/5.0。定制 rubric（权重 Σ=1.0）：

  | 准则             | 权重 | 5/5 标准                                                                                                            |
  | ---------------- | ---- | ------------------------------------------------------------------------------------------------------------------- |
  | 单一写路径       | 0.35 | grep `updateSettings({hqRegistry` 仅 C3+serverSettings；7 handler 全经 C3；append→archive→updateSettings 锁序列保留 |
  | attempt 真实计数 | 0.30 | 沿 retryOf 链计数；第二次失败 attempt=2；runModerator 收真实值（非硬编码 1）                                        |
  | 纯 Effect 可用   | 0.15 | 无 McpInvocationContext 依赖，reactor 上下文可调用                                                                  |
  | 回归             | 0.20 | 既有 handlers 套件全绿 + 函数签名保持                                                                               |

- **Test Strategy**（criticality：HIGH；Gates：0 OFF · 1 unit ON · 2 integration ON（C3×withLock×settings 边界）· 3 OFF · 4 OFF · 5 OFF · 6 OFF）：

  **Test Matrix**

  | Rationale                      | Type        | Size  | Framework     | Dependencies                                                          | Gate |
  | ------------------------------ | ----------- | ----- | ------------- | --------------------------------------------------------------------- | ---- |
  | 单一写路径+锁内序列            | integration | small | vitest        | C3 + ThreadCommandExecutor.withLock(HQ_REGISTRY_LOCK) + 内存 settings | 2 ON |
  | attempt retryOf 链计数         | unit        | small | vitest        | 任务链 fixtures                                                       | 1 ON |
  | 7 handler 经 C3 + grep 门禁    | unit        | small | vitest + grep | handlers 套件                                                         | 1 ON |
  | 纯 Effect 可用（reactor 调用） | integration | small | vitest        | Effect runtime（无 McpInvocationContext）                             | 2 ON |

  **Rejected**：component/e2e（无 UI）、contract（同部署）、smoke（无探针）、property（链计数有界，fixture 覆盖）。

  **Test Cases to Cover**
  - **AC-19 有界重试（attempt 基础）**：
    - [unit] Given 重试链 task→retryOf→task2，When 第二次失败，Then attempt=2（非硬编码 1）。
    - [unit] Given retryOf 链长 1/2/3，When 计数，Then attempt=1/2/3（BVA 三点）。
    - [unit] Given runModerator 收 task-failed，When 传入，Then attempt 为真实持久化值。
  - **AC-26 状态机（写侧）**：
    - [integration] Given 7 handler 写操作，When 经 C3，Then 全走 append→archiveBeyondCap→updateSettings 锁内序列；非法迁移仍拒绝。
    - [unit] Given grep `updateSettings({hqRegistry`，When 扫描服务端，Then 仅 C3 与 serverSettings 命中（无第二写路径）。
  - **单一写路径并发**：
    - [integration] Given 两个并发 persistRegistryChange，When withLock(HQ_REGISTRY_LOCK)，Then 串行无丢行。
  - **纯 Effect 可用**：
    - [integration] Given reactor 上下文（无 McpInvocationContext），When 调 persistRegistryChange，Then 成功。
  - **回归**：
    - [unit] Given 既有 handlers 套件，When 迁移后跑，Then 全绿、函数签名保持。

#### Step 4 — 服务端 HQ 写 RPC（KD7 选项 A 服务端半，R1） [代码完成 — 收口并入 Step 4b]

- **目标**：全部 HQ registry 变更收口服务端意图（锁内经 C3）；readMarks 轻量 RPC。
- **产出**：`HQ_REGISTRY_WS_METHODS` + `HqRegistryIntent` Schema（packages/contracts/src/hqRegistry.ts）；`apps/server/src/ws.ts` handlers；鉴权/埋点注册；并发测试。
- **成功标准**：
  - method 常量 `hq.submitIntent`/`hq.markRead`（仿 `ORCHESTRATION_V2_WS_METHODS` orchestrationV2.ts:3851）；intent discriminated union 覆盖全部 web 写点（postUserMessage/createRoom/renameRoom/addAgent/removeAgent/setRoomMembership/setModerator/setCapabilityTags/upsertTask/taskAction/retractAction）。
  - `markRead {roomId,messageId,at}` 锁内 merge `registry.readMarks[roomId]`（latest-wins），返 `{accepted}`，无整份 payload。
  - 注册三件套：ws.ts(:1996 模式)、`apps/server/src/auth/RpcAuthorization.ts`(:43 模式)、`apps/server/src/observability/RpcInstrumentation.ts`(:15 模式)。
  - 并发测试：客户端 intent 与模拟镜像写交错，无行丢失。
- **子任务**：(1) 写点清单（HqPage.tsx:355、HqRegistrySettings.tsx:291、registry.ts helpers）；(2) 契约 Schema；(3) ws handlers + C3 接线；(4) 鉴权+埋点；(5) 并发测试。
- **Depends on**：Step 3。**Parallel with**：Step 6/8（Wave 4；4=ws.ts/contracts，6=handlers.ts，8=dispatch.ts，文件不相交）。**Agent**：opus（RPC 设计 + intent union 完整性，R1）。**Wave**：4。
- **风险+缓解**：**R1（High）** 迁移窗丢失更新 → 门禁：Step 10 镜像桥不得在 Step 4+5 合并前启用写；intent union 漏写点（Med）→ 先清单 + grep 门禁。**R11 版本偏斜 + 在途任务迁移（Med，新增 gap 5）**：切换窗旧客户端整份 commit 与新 intent RPC 共存 → 原子切换 + feature-flag；intent 路径生效后服务端拒绝 stale 整份 commit（version-skew 守卫）；切换前 drain 在途写；迁移测试（旧行→intent 无丢行）。intent 设计保持可加性以便 R1 事后回滚（见并行调度节回滚程序）。
- **体量**：Medium。**覆盖**：KD7（A 服务端半）/R1；AC-17/26 写侧基础。
- **Verification**：级别 **HIGH → Panel**（3 独立评审，均分 ≥4.0 且无单项均分 <3.0；R1 最高风险写收口，并发正确性关键）。阈值 4.0/5.0。定制 rubric（权重 Σ=1.0）：

  | 准则                 | 权重 | 5/5 标准                                             |
  | -------------------- | ---- | ---------------------------------------------------- |
  | intent union 完整性  | 0.30 | 覆盖全部 web 写点清单（11 类），grep 无漏            |
  | 并发正确性           | 0.30 | intent×镜像写交错无丢行；锁内经 C3                   |
  | R11 守卫             | 0.20 | stale 整份 commit 拒绝 + drain 在途 + 迁移测试无丢行 |
  | 注册三件套+鉴权/埋点 | 0.10 | ws/auth/instrumentation 模式一致，未授权拒绝         |
  | markRead latest-wins | 0.10 | 无整份 payload，乱序不覆盖较新值                     |

- **Test Strategy**（criticality：HIGH；Gates：0 OFF · 1 unit ON · 2 integration ON（ws×C3×settings 并发边界）· 3 OFF · 4 OFF · 5 OFF · 6 OFF）：

  **Test Matrix**

  | Rationale                 | Type        | Size   | Framework | Dependencies                                  | Gate |
  | ------------------------- | ----------- | ------ | --------- | --------------------------------------------- | ---- |
  | intent union 覆盖+解码    | unit        | small  | vitest    | HqRegistryIntent Schema fixtures              | 1 ON |
  | intent×镜像写并发无丢行   | integration | medium | vitest    | ws handler + C3 + withLock + 模拟镜像写       | 2 ON |
  | R11 stale 拒绝+drain+迁移 | integration | medium | vitest    | 旧整份 commit fixture + intent 路径           | 2 ON |
  | markRead latest-wins      | unit        | small  | vitest    | readMarks merge fixtures                      | 1 ON |
  | 注册三件套+鉴权           | integration | small  | vitest    | ws.ts / RpcAuthorization / RpcInstrumentation | 2 ON |

  **Rejected**：component/e2e（无 UI）、contract（同部署）、smoke（无探针）、property（并发用确定性交错 fixture，非随机）。

  **Test Cases to Cover**
  - **AC-26 状态机（写侧）**：
    - [unit] Given upsertTask/taskAction intent，When 解码+执行，Then 经 HQ_TASK_TRANSITIONS 守卫，非法拒绝。
  - **AC-17 写侧基础（单向写收口/R1）**：
    - [integration] Given 客户端 intent 与模拟镜像写交错，When 并发提交，Then 无行丢失。
  - **intent union 完整性**：
    - [unit] Given 11 类 intent（postUserMessage…retractAction），When 逐一解码，Then 全支持（table-driven）。
    - [unit] Given web 写点清单（HqPage:355 / HqRegistrySettings:291 / registry helpers），When grep 比对，Then union 无漏。
  - **markRead latest-wins**：
    - [unit] Given 连续 markRead（同 roomId），When merge，Then latest-wins、无整份 payload、返 {accepted}。
    - [unit] Given 乱序 at（更旧/相等/更新），When merge，Then 不覆盖较新 readMark（BVA 三点）。
  - **R11 版本偏斜**：
    - [integration] Given intent 生效后旧客户端整份 commit，When 提交，Then 拒绝 stale。
    - [integration] Given 切换前在途写，When drain + 旧行→intent 迁移，Then 无丢行。
  - **注册三件套**：
    - [integration] Given hq.submitIntent/hq.markRead，When 注册，Then ws/auth/observability 三件套齐、未授权拒绝。

- **Fallback（D1=B）**：本步改为 M7 `serverSettings.ts` hqRegistry patch revision/CAS 守卫 + stale 拒绝；Step 5 相应缩小（见 KD7 差量）。

#### Step 4b — 执行器接线修复 + 跨入口共享锁验证（新增，阻塞 Step 5）

- **背景（实测根因）**：
  - (a) `apps/server/src/mcp/McpHttpServer.ts:1323-1330`：`Layer.provide(HqDispatch.layer)` 位于 `Layer.provide(ThreadCommandExecutor.layer)` **之后** → HqDispatch 的 `ThreadCommandExecutor` 需求逃出 `layerHqToolkit`，传播到 `McpHttpServer.layerTools` 的所有组合者（CLI 程序 `binCli.ts:44` 的 layerCliRuntime、`provider/AgentContextBudget.test.ts:121`）→ 根 typecheck 118 错。
  - (b) `apps/server/src/ws.ts`：`serverUpdateSettings` 现调用 `commitWholeRegistry`（需执行器）→ `ws.test.ts` 未提供的测试层 16 错。
  - 合计：根 `pnpm typecheck` EXIT=2 / 134 错（本轮之前为 42/42 绿）。
- **目标**：根 typecheck 恢复绿，且 MCP toolkit 与 WS intent 两条入口解析**同一个** `ThreadCommandExecutor` 实例（R1 共享锁），并用测试证明。
- **产出**：`McpHttpServer.ts` layerHqToolkit 接线调整；组合根部单一执行器提供；`binCli.ts` / `cli/*.test.ts` / `ws.test.ts` 测试层补齐；跨入口并发测试。
- **成功标准**：
  - 不得用「再 provide 一次」制造第二个实例（provide 两次 = 两把锁，R1 失效）。
  - 根 `pnpm typecheck` EXIT 0（42/42）。
  - 新增跨入口并发测试：MCP seat 写（t3_hq_post）× WS `hq.submitIntent` 交错 → 无丢行；现 `registryIntents.test.ts` 只覆盖 intent×intent，未覆盖 R1 真风险面。
  - 既有 74 个 HQ 服务端测试保持绿。
- **子任务**：(1) 定位组合根部唯一执行器来源（`orchestration-v2/runtimeLayer.ts:115/164/207/264` 已有 4 处 provide，需确认 ws.ts 与 MCP toolkit 解析同一实例）；(2) 调整 layerHqToolkit 顺序 / 移除 toolkit 私有实例；(3) CLI 与 ws 测试层补齐；(4) 跨入口并发测试（含负向对照）；(5) 根 typecheck + HQ 测试全绿。
- **Depends on**：Step 4、Step 8。**Blocks**：Step 5、Step 10（R1 门禁）。**Agent**：opus。**Wave**：4.5。
- **风险+缓解**：共享锁配错（High）→ 跨入口并发测试必须做负向对照（故意分离实例时测试必须失败）；CLI 运行时缺服务（Med）→ 补 provide，不得放宽类型。
- **体量**：Small-Medium。**覆盖**：R1（共享锁）、KD7。
- **Verification**：HIGH → 单个对抗评审（阈值 4.0，拒收 5.0 幻觉分）。rubric：共享锁正确性 0.35 / typecheck 绿 0.25 / 跨入口并发测试含负向对照 0.25 / 无第二实例且无放宽类型 0.15。
- **评审欠账（本轮补齐）**：Step 4（HIGH→Panel）、Step 6（MEDIUM）、Step 8（HIGH→Panel）因额度只做了最小实现 + 自审；基础段（Step 1–5）提交前补一次合并对抗评审。

#### Step 4c — MCP 读路径 seat 门禁（R6 隔离补漏，用户已批准） [DONE — d2ab213760]

- **背景（核查实测）**：
  - `apps/server/src/mcp/McpHttpServer.ts:1391-1407` 把 `layerHqToolkit` 挂进 `layerTools`，:1421-1425 注释明确「Calls are never gated」→ 任何 MCP 客户端都能调用 HQ 工具。
  - 写路径已 seat-gated（`handlers.ts:256-268` 的 `t3_hq_post` 对 null/未知 seat 返回 `invalidRequest("caller thread is not an HQ seat")`；:513/:645/:788 同型），但**读路径不是**：`handlers.ts:155` 把 `caller === undefined` 当作用户，返回全量 `registry.rooms`（含私聊直聊房间）。
  - 后果：任何 agent 线程（含 Step 8 派活子线程 `server:hq-dispatch:<taskId>`，无 seatThreadId）都能读全部 HQ 房间，与 R6「子线程无 HQ 凭证」的声明不符。
  - web 不经 MCP 读（`HqPage.tsx` 用 `onCommit` / `hqRegistry*`；`HqPanoramaPage.tsx:247` 读 `settings.hqRegistry`），故改为 seat-only 不影响界面。
- **目标**：MCP 读路径与写路径一致，要求调用者是已登记的 seat；非 seat 一律拒绝。
- **产出**：`handlers.ts` 的 `t3_hq_read` 门禁；`roomLog.test.ts` 中「非 agent 线程读全部」那条固化测试改为期望拒绝，并新增「派活子线程 id 读被拒」用例；工具描述与注释同步（不得再声称用户可经 MCP 读）。
- **成功标准**：
  - 非 seat（含 `server:hq-dispatch:*`、`mcp:user-thread`、null）读全部房间或单房间均被拒。
  - seat 仍只能读 `hqRoomCanRead` 范围内的房间（不放大权限）。
  - 既有 HQ 服务端测试保持绿。
- **子任务**：(1) 读 handler 门禁；(2) 翻转 + 新增测试；(3) 工具描述/注释更新；(4) 回归。
- **Depends on**：Step 4b（同一批文件先修完接线）。**Blocks**：Step 9（MCP 工具扩展）。**Agent**：sonnet。**Wave**：4.6。
- **风险+缓解**：误伤合法读者（Med）→ 先确认无其他非 seat 合法读者（web 走 settings/WS）；后续若需要「用户经 MCP 读」，必须改为显式用户身份，而不是「找不到 seat 就当用户」。
- **体量**：Small。**覆盖**：R6 隔离 / 直聊房间隐私。
- **Verification**：MEDIUM → 单评审（阈值 4.0，拒收 5.0 幻觉分）。rubric：门禁正确性 0.40 / 测试覆盖含派活子线程 id 0.30 / 未误伤 seat 读 0.30。
- **本轮不做（用户决定）**：给派活子线程的 MCP 配置排除 HQ toolkit（纵深防御，留 phase-2）。
- **残口显式接受（用户决定，评审 should-fix）**：`t3_hq_threads`（`handlers.ts:405-486` 全景视图）无 seat 门禁，非 seat（含 `server:hq-dispatch:*`）仍可枚举线程/seatAgentKey/roomId/标题（不含消息正文）；归入 Step 9 / phase-2，与「派活子线程排除 HQ toolkit」一并处理（届时补门禁或显式豁免），不在本步收口。

#### Step 5 — Web 写路径收口（KD7 选项 A web 半，M8 部分，R1） [DONE — 7cd7c641c8，降级已记录：resetRegistry 保留 commitWhole 通道 + revision CAS]

- **目标**：web 只发意图，零整份 registry commit；乐观 UI 保留。
- **范围修订（Step 4 实测）**：Step 4 的 `HqRegistryIntent` 只覆盖 11 类命名写点；delivery/context 类写点仍走「整份 commit + 版本守卫」（`ws.ts` 的 `commitWholeRegistry`）。本步必须补齐这些 intent 以达成「零整份 commit」，或在 DoD 中显式记录接受降级。
- **产出**：`apps/web/src/components/hq/HqPage.tsx`、`apps/web/src/components/settings/HqRegistrySettings.tsx`、`apps/web/src/hq/registry.ts`、RPC client 包装（仿 `apps/web/src/state/orchestration.ts`）；浏览器测试 **`apps/web/src/components/hq/HqPage.browser.test.tsx` + `apps/web/src/components/settings/HqRegistrySettings.browser.test.tsx`**（vite browser 项目，`apps/web/vite.config.ts:144` provider=playwright，setup=`apps/web/test/browserSetup.ts`）。
- **成功标准**：
  - `commit`（HqPage.tsx:355）与 HqRegistrySettings.tsx:291 不再 `updateSettings({hqRegistry})`，改 `hq.submitIntent`；readMarks（HqPage.tsx:204 `nextReadMark`→onCommit）走 `hq.markRead`，客户端合并。
  - grep `updateSettings({ hqRegistry` 于 apps/web/src = 0 命中。
  - 乐观本地视图 + `streamChanges` 对账；浏览器并发测试（同时服务端镜像写 + 用户操作）无丢行。
- **子任务**：(1) RPC client 包装；(2) 写点逐一迁移；(3) 乐观对账；(4) 浏览器并发测试。
- **Depends on**：Step 4。**Parallel with**：Step 9（Wave 5；5=web 文件，9=handlers.ts/tools.ts，不相交）。**Agent**：opus（web 写收口，R1，Large）。**Wave**：5。
- **风险+缓解**：**R1（High）** 漏写点 → grep 门禁 + 测试；UX 延迟（Low）→ 乐观本地 apply。**R1 事后回滚（新增 gap 5）**：若 Step 10 合并后并发测试暴露丢行 → 撤销本步 web 收口（整份 commit 恢复于 flag 后）、保留 Step 4 服务端 intent（向后兼容）、按 KD7 D1=B fallback 改道（见 Notes/并行调度节）。
- **体量**：Large。**覆盖**：M8（部分）/M10（部分）；KD7（A web 半）/R1。
- **Verification**：级别 **HIGH → Panel**（3 独立评审，均分 ≥4.0 且无单项均分 <3.0；web 写收口是 R1 客户端半，漏写点=丢失更新）。阈值 4.0/5.0。定制 rubric（权重 Σ=1.0）：

  | 准则           | 权重 | 5/5 标准                                                               |
  | -------------- | ---- | ---------------------------------------------------------------------- |
  | 零整份 commit  | 0.30 | grep apps/web `updateSettings({ hqRegistry` = 0 命中                   |
  | 写点迁移完整   | 0.25 | HqPage/HqRegistrySettings/registry helpers 全走 intent；readMarks 合并 |
  | 乐观 UI+对账   | 0.20 | streamChanges reconcile 无丢行/无回退闪烁                              |
  | 浏览器并发测试 | 0.15 | 镜像写×用户操作并发无丢行                                              |
  | 回滚可加性     | 0.10 | flag 后整份 commit 可恢复，D1=B 改道可行                               |

- **Test Strategy**（criticality：HIGH；Gates：0 OFF · 1 unit ON · 2 integration ON（client×streamChanges 对账）· 3 component ON（browser HqPage/HqRegistrySettings）· 4 OFF · 5 OFF · 6 OFF）：

  **Test Matrix**

  | Rationale                     | Type        | Size   | Framework                   | Dependencies                                                            | Gate |
  | ----------------------------- | ----------- | ------ | --------------------------- | ----------------------------------------------------------------------- | ---- |
  | 零整份 commit grep 门禁       | unit        | small  | vitest + grep               | apps/web/src 扫描                                                       | 1 ON |
  | RPC client 包装+intent 发送   | unit        | small  | vitest                      | mock RPC client（仿 state/orchestration.ts）                            | 1 ON |
  | 乐观 UI+streamChanges 对账    | integration | medium | vitest                      | client + streamChanges fixture                                          | 2 ON |
  | 浏览器并发（镜像写×用户操作） | component   | medium | vitest browser + playwright | HqPage.browser.test.tsx / HqRegistrySettings.browser.test.tsx，mock RPC | 3 ON |

  **Rejected**：e2e（归 Step 18）、contract（同部署）、smoke（无探针）、property（写点有限，grep+fixture 覆盖）。

  **Test Cases to Cover**
  - **AC-17 写侧（web 零整份 commit）**：
    - [unit] Given grep `updateSettings({ hqRegistry` 于 apps/web/src，When 扫描，Then 0 命中。
    - [unit] Given HqPage:355 commit / HqRegistrySettings:291，When 触发写，Then 发 hq.submitIntent（非整份）。
  - **readMarks 合并**：
    - [unit] Given 连续 nextReadMark（HqPage:204），When 客户端合并，Then 只发最新 hq.markRead。
  - **乐观对账**：
    - [integration] Given 乐观本地 apply + 服务端 streamChanges 回推，When 对账，Then 无丢行、无回退闪烁。
    - [component] Given 服务端镜像写与用户操作并发，When 浏览器渲染，Then 无丢行。
  - **回滚可加性**：
    - [unit] Given feature-flag 关闭收口，When 恢复整份 commit 路径，Then 可加性保留（D1=B 改道可行）。
  - **AC-26 写侧（intent 经守卫）**：
    - [component] Given 非法 taskAction，When UI 提交，Then 服务端拒绝且 UI 呈现错误（不静默）。

- **Fallback（D1=B）**：缩为「commit 携带 revision + 冲突 re-read 重试 helper」（Small）。

#### Step 6 — Presence 投影（M2d，R5） [DONE]

- **目标**：`onlineSeatKeys()` 从空 stub 到真实 presence。
- **产出**：`handlers.ts:52` `onlineSeatKeys` 改读 `provider-session.attached/updated/detached` 投影（ProjectionStoreV2）；`tools.ts:94–95` offline 文案更新；测试。
- **成功标准**：attach→online、detach→offline；`hqRoomDispatchTargets`（hqRegistry.ts:809）与 `t3_hq_read` offlineMembers 反映真实会话；`moderator-offline` 规则输入只在真实 detach 触发。
- **子任务**：(1) 投影读取；(2) handlers 接线；(3) read-tool 文案；(4) 测试。
- **Depends on**：Step 3（共享 handlers.ts，串行合并序 3→6→9→13）。**Parallel with**：Step 4/5/7（文件不相交，可时间重叠）；同波次 Step 4/8。**Agent**：sonnet（presence 投影，Small，规格明确）。**Wave**：4。**写作用域**：handlers.ts 第 2 位（须待 Step 3 合并）。
- **风险+缓解**：presence 抖动（Low）→ 看门狗键 off run 事件而非 presence（KD8），presence 只影响提示与自动派活目标。
- **体量**：Small。**覆盖**：M2（部分）/R5；AC-18 间接（兜底输入可靠性）。
- **Verification**：级别 **MEDIUM → Single**（1 评审，≥4.0；presence 投影规格明确、Small，复用既有 ProjectionStoreV2 语义）。阈值 4.0/5.0。定制 rubric（权重 Σ=1.0）：

  | 准则       | 权重 | 5/5 标准                                                                            |
  | ---------- | ---- | ----------------------------------------------------------------------------------- |
  | 投影正确   | 0.40 | attach→online / detach→offline / updated 保持                                       |
  | 消费端反映 | 0.35 | hqRoomDispatchTargets / t3_hq_read offlineMembers / moderator-offline 仅真实 detach |
  | 文案+测试  | 0.25 | tools.ts offline 文案更新；presence 抖动不影响看门狗                                |

- **Test Strategy**（criticality：MEDIUM；Gates：0 OFF · 1 unit ON · 2 integration ON（projection×handlers 消费端）· 3 OFF · 4 OFF · 5 OFF · 6 OFF）：

  **Test Matrix**

  | Rationale                           | Type        | Size  | Framework | Dependencies                                | Gate |
  | ----------------------------------- | ----------- | ----- | --------- | ------------------------------------------- | ---- |
  | presence 投影 attach/detach/updated | unit        | small | vitest    | ProjectionStoreV2 provider-session fixtures | 1 ON |
  | 消费端反映                          | integration | small | vitest    | handlers + hqRoomDispatchTargets            | 2 ON |
  | offline 文案                        | unit        | small | vitest    | tools.ts:94–95                              | 1 ON |

  **Rejected**：component/e2e（无 UI）、contract（同部署）、smoke（无探针）、property（三态有限，fixture 覆盖）。

  **Test Cases to Cover**
  - **AC-18 间接（兜底输入可靠性）**：
    - [unit] Given provider-session.attached / updated / detached，When onlineSeatKeys，Then online / online / offline（BVA 三态）。
    - [integration] Given 真实 detach，When moderator-offline 规则输入，Then 触发；presence 抖动（updated）不触发。
    - [integration] Given offline seat，When hqRoomDispatchTargets / t3_hq_read offlineMembers，Then 反映真实会话。
    - [unit] Given tools.ts:94–95 offline 文案，When 渲染，Then 与真实 presence 一致（非空 stub 误导）。
    - [unit] Given presence 抖动，When 看门狗（键 off run 事件），Then 不受 presence 影响（KD8）。

### Server Orchestration（服务端编排）

> 相位校正（judge gap 6）：Step 7–13 为服务端编排 plumbing（能力解析/派活/工具/镜像/reactor/看门狗/集思广益），非用户故事；原"User Stories"标签误组，已拆为 Server Orchestration（7–13）与 Web UX（14–17）。

#### Step 7 — 能力解析（C5 + C10，KD5） [DONE]

- **目标**：把联系人解析为可无头派活的 provider 实例 + 模型选择，带 fallback 链与明确错误。
- **产出**：`apps/server/src/mcp/toolkits/hq/capabilities.ts` + `capabilities.test.ts`。
- **成功标准**：
  - `resolveDispatchTarget(agent, instances)`→`{providerInstanceId, modelSelection}`；复用 `resolveTargetRechecking`（OrchestratorMcpService.ts:1545）语义 + project enablement 过滤（ThreadManagementService.ts:465–473）。
  - fallback 链：preferred model→同 driver 默认→另一 capable driver；fallback 结果写 dispatch 审计行让主持人可见。
  - 错误码 `unsupported_transport`（acp|cli-bridge|http）/`no_capable_provider`/`provider_disabled`；MVP 对 unsupported_transport 返可见提示不静默（AC-10/12 口径）。
  - 测试：claude+codex 混群解析成功；acp transport 返 unsupported_transport；无 capable 返 no_capable_provider。
- **子任务**：(1) 实例匹配 + enablement；(2) fallback 链；(3) 错误码；(4) 测试。
- **Depends on**：Step 2。**Parallel with**：Step 3/4/5/6（文件不相交，可时间重叠）；同波次 Step 3。**Agent**：sonnet（能力解析，Medium，复用 resolveTargetRechecking 既有语义）。**Wave**：3。
- **风险+缓解**：R4 异构缺口（Med）→ MVP 明确 provider-instance-backed，phase-2 补 ACP；fallback 静默（Med）→ 审计行强制可见。
- **体量**：Medium。**覆盖**：C5/C10/M10（部分）；AC-02/10 基础；KD5。
- **Verification**：级别 **MEDIUM → Single**（1 评审，≥4.0；复用 resolveTargetRechecking 既有语义，错误码口径明确）。阈值 4.0/5.0。定制 rubric（权重 Σ=1.0）：

  | 准则             | 权重 | 5/5 标准                                                                               |
  | ---------------- | ---- | -------------------------------------------------------------------------------------- |
  | 解析正确         | 0.35 | transport/capabilities/model 匹配 + enablement 过滤；复用 resolveTargetRechecking 语义 |
  | fallback 链+审计 | 0.30 | preferred→同 driver 默认→另一 capable；fallback 写审计行不静默                         |
  | 错误码口径       | 0.25 | unsupported_transport / no_capable_provider / provider_disabled；MVP 可见提示          |
  | 测试             | 0.10 | claude+codex 混群 / acp 拒绝 / 无 capable 用例齐                                       |

- **Test Strategy**（criticality：MEDIUM；Gates：0 OFF · 1 unit ON · 2 integration ON（capabilities×registry×enablement）· 3 OFF · 4 OFF · 5 OFF · 6 OFF）：

  **Test Matrix**

  | Rationale                | Type        | Size  | Framework | Dependencies                              | Gate |
  | ------------------------ | ----------- | ----- | --------- | ----------------------------------------- | ---- |
  | 实例匹配+enablement      | unit        | small | vitest    | ProviderInstanceRegistry fixtures         | 1 ON |
  | fallback 链+审计行       | unit        | small | vitest    | 多 driver fixtures                        | 1 ON |
  | 错误码                   | unit        | small | vitest    | transport fixtures（acp/cli-bridge/http） | 1 ON |
  | 混群解析（claude+codex） | integration | small | vitest    | capabilities + registry + enablement      | 2 ON |

  **Rejected**：component/e2e（无 UI）、contract（同部署）、smoke（无探针）、property（标签/实例有限，table-driven 覆盖）。

  **Test Cases to Cover**
  - **AC-02 能力分派**：
    - [unit] Given codex=写码 / claude=推理标签，When resolveDispatchTarget，Then 写码→codex、推理→claude，附能力理由。
    - [integration] Given claude+codex 混群，When 解析两类子任务，Then 各命中正确 provider 实例。
  - **AC-10 多 provider（MVP 口径）**：
    - [unit] Given transport=acp / cli-bridge / http，When resolve，Then unsupported_transport（可见不静默；table-driven 三 transport）。
    - [unit] Given 无 capable 实例，When resolve，Then no_capable_provider。
    - [unit] Given 实例被 enablement 禁用，When resolve，Then provider_disabled。
  - **fallback 链**：
    - [unit] Given preferred model 不可用，When fallback，Then 同 driver 默认→另一 capable driver（逐 rung，BVA 每 rung 命中/耗尽）。
    - [unit] Given fallback 发生，When 写 dispatch 审计行，Then 主持人可见（不静默）。
  - **enablement**：
    - [integration] Given project enablement 过滤（ThreadManagementService:465–473），When resolve，Then 禁用实例不入选。

#### Step 8 — 无头派活生命周期（C4 + C9 + M5 依赖，KD3） [DONE — 接线缺陷并入 Step 4b]

- **目标**：scoped prompt→`thread.create`+worktree+`prepareRun`→running{providerRef}，子线程无 seat/无 HQ 凭证，幂等。
- **产出**：`apps/server/src/mcp/toolkits/hq/dispatch.ts` + `dispatch.test.ts`；`McpHttpServer.ts:1322–1326` `layerHqToolkit` 提供 C4/C5 + ThreadLaunch/ThreadManagement/gitDriver。
- **成功标准**：
  - `HqDispatchService.dispatchTask({registry,task,agent,prompt,projectId,baseRef?})`→`{childThreadId,runId,worktreePath,branch}`；序列：resolve（C5）→gitDriver.resolveCommit baseRef 跨仓守卫（:2745–2754 模式）→`thread.create`（orchestrationV2.ts:3102–3144）createdBy:"system" creationSource:"server" initialMessage.workspaceStrategy worktree→workspacePreparation 后 threadLaunch.prepareRun→锁内 running{providerRef}+branch/worktreePath。
  - 确定性 commandId，`hasReceipt`（ThreadManagementService.ts:475）重放 no-op；子线程无 seatThreadId/无 HQ MCP 凭证（R6 测试）。
  - 并发派活产生不同 providerRef + worktreePath（AC-03）；prep 失败→failed+resultRef+escalate（R3）。
  - dispatch 审计行持久化完整 scoped prompt + fallback 注记（AC-04/08/27 一勺可见）。
- **子任务**：(1) resolve+git 守卫；(2) thread.create+worktree；(3) prepareRun+running 落库；(4) 幂等 commandId；(5) 隔离测试（无 seat/无凭证）；(6) layerHqToolkit 接线。
- **Depends on**：Step 3、Step 7。**Parallel with**：Step 4/6（Wave 4；8=dispatch.ts/McpHttpServer.ts，4=ws.ts，6=handlers.ts，不相交）。**Agent**：opus（无头派活生命周期，Large，新颖，隔离 R6/幂等）。**Wave**：4。
- **风险+缓解**：R3 worktree base（Med）→ 跨仓守卫 + prep 失败升级；R6 隔离泄漏（Med）→ 子线程凭证/seat 负向测试；幂等（Med）→ hasReceipt 重放测试。
- **体量**：Large。**覆盖**：C4/C9/M5（部分）；AC-01/02/03/16/17；KD3。
- **Verification**：级别 **HIGH → Panel**（3 独立评审，均分 ≥4.0 且无单项均分 <3.0；无头派活生命周期新颖，隔离 R6/幂等/并发正确性关键）。阈值 4.0/5.0。定制 rubric（权重 Σ=1.0）：

  | 准则         | 权重 | 5/5 标准                                                                                         |
  | ------------ | ---- | ------------------------------------------------------------------------------------------------ |
  | 生命周期序列 | 0.30 | resolve→git 守卫→thread.create worktree→prepareRun→锁内 running{providerRef,branch,worktreePath} |
  | 隔离结构性   | 0.25 | 子线程无 seatThreadId/无 HQ 凭证；R6 负向测试                                                    |
  | 幂等+并发    | 0.20 | 确定性 commandId hasReceipt 重放 no-op；并发 providerRef/worktree 互异（AC-03）                  |
  | 失败路径     | 0.15 | prep 失败→failed+resultRef+升级，不无声卡死（R3）                                                |
  | 审计行       | 0.10 | 完整 scoped prompt+fallback 注记，一勺可见（AC-04/08/27）                                        |

- **Test Strategy**（criticality：HIGH；Gates：0 OFF · 1 unit ON · 2 integration ON（dispatch×ThreadManagement×gitDriver×C3）· 3 OFF（无 UI；E2E 归 18）· 4 OFF · 5 OFF · 6 OFF）：

  **Test Matrix**

  | Rationale              | Type        | Size   | Framework        | Dependencies                                                    | Gate |
  | ---------------------- | ----------- | ------ | ---------------- | --------------------------------------------------------------- | ---- |
  | 生命周期序列           | integration | medium | vitest + testkit | dispatch + ThreadManagement fake receipts + gitDriver fake + C3 | 2 ON |
  | 隔离（无 seat/无凭证） | unit        | small  | vitest           | thread.create payload 断言                                      | 1 ON |
  | 幂等 commandId 重放    | integration | small  | vitest           | hasReceipt fake                                                 | 2 ON |
  | 并发派活互异           | integration | medium | vitest           | 两并发 dispatchTask                                             | 2 ON |
  | prep 失败升级          | integration | small  | vitest           | gitDriver/prepareRun 失败 fake                                  | 2 ON |
  | 审计行                 | unit        | small  | vitest           | dispatch 记录 fixture                                           | 1 ON |

  **Rejected**：component（无 UI）、e2e（归 18）、contract（同部署）、smoke（无探针）、property（序列确定，fixture 覆盖）。

  **Test Cases to Cover**
  - **AC-03 隔离执行**：
    - [integration] Given 子任务进 running，When dispatchTask，Then spawn 专属线程+worktree，落 providerRef/branch/worktreePath。
    - [integration] Given 两个并发子任务，When dispatch，Then providerRef 与 worktreePath 互不相同。
  - **AC-16 干净派活**：
    - [unit] Given scoped prompt，When thread.create initialMessage，Then 只含任务描述+选定上下文，无无关房间历史。
  - **AC-17 单向（隔离结构性）**：
    - [unit] Given 子线程创建 payload，When 断言，Then 无 seatThreadId、无 HQ MCP 凭证（R6 负向：不能 t3_hq_read/post）。
  - **AC-01 拆解落卡（派活侧）**：
    - [integration] Given proposed 子任务，When dispatch，Then 经 C3 锁内落 running{providerRef}。
  - **AC-02 能力分派（派活侧）**：
    - [integration] Given C5 解析目标，When dispatch，Then 用解析的 providerInstanceId/modelSelection。
  - **幂等**：
    - [integration] Given 确定性 commandId 重放，When hasReceipt，Then no-op（不重复 spawn）。
  - **失败路径（R3）**：
    - [integration] Given worktree prep 失败，When dispatch，Then failed+resultRef+升级行（不无声卡死）。
    - [integration] Given 跨仓 baseRef，When gitDriver.resolveCommit 守卫，Then 拒绝/升级（:2745–2754 模式）。
  - **审计行（AC-04/08/27 一勺可见）**：
    - [unit] Given dispatch 完成，When 审计行持久化，Then 含完整 scoped prompt + fallback 注记。

#### Step 9 — MCP 工具扩展（M2/M3，KD6） [DONE — 6eb78cf444，9a+9b 含 reassign]

- **目标**：主持人可建任务/派活/移动任意任务/禁言；依赖环拒绝；工具预算≤3 新增。
- **产出**：`handlers.ts` + `tools.ts` 扩展；`handlers.test.ts`；`AgentContextBudget.test.ts` 更新。
- **成功标准（拆为 9a 工具面 / 9b reassign 两个子步，缓解 judge gap 4 过载；9b 可独立合并）**：
  - **9a 工具面（本步新增 2 工具：task_create/dispatch）**：
    - `t3_hq_task_create`（moderator-only）建 proposed 任务 + dependsOn，创建时拒绝依赖环（AC-22）+ 发拆解卡。
    - `t3_hq_dispatch` 拒绝未满足 dependsOn（AC-04 守卫）+ 禁言目标（hqRoomMutedAgentKeys）；NC1 自动 approve。
    - `t3_hq_task_update` 主持人在其 moderated 房间可移动任意任务（放宽 :639 ownership 仅限主持人）。
    - `t3_hq_post` + moderator-only optional `action:"mute"|"retract"` + `targetKey`（不新增工具，R9 安全）。
    - 本步新增工具≤2；`AgentContextBudget.test.ts` 更新并通过（R9，**此时仅 2 新工具；第 3 个 `t3_hq_scoop` 的预算更新在 Step 13**）。
  - **9b reassign 语义 A4（独立子步，依赖 9a + Step 8 C4）**：running=取消旧线程（cancel）+ 新派活（C4 re-dispatch，新 providerRef/worktree）；proposed/approved=换 agentKey（AC-06）；负向测试：running reassign 不留孤儿线程、proposed reassign 不触发派活。
- **子任务**：9a —(1) task_create+环检测；(2) dispatch 守卫；(3) task_update 主持人放宽；(4) post action 扩展；(5) 预算测试（2 工具）。9b —(6) reassign A4 running=cancel+re-dispatch；(7) proposed/approved 换 agentKey；(8) reassign 负向测试。
- **Depends on**：Step 3、Step 8（共享 handlers.ts，串行序 3→6→9→13）；9b 另需 Step 8 C4。**Parallel with**：Step 5（Wave 5；9=handlers.ts/tools.ts，5=web，不相交）。**Agent**：opus（工具面 + 权限守卫 + reassign 语义，Large）。**Wave**：5。**写作用域**：handlers.ts 第 3 位（须待 Step 6 合并）。
- **风险+缓解**：R9 工具预算（Low）→ ≤3 新增 + 预算测试；权限放宽误用（Med）→ moderator-only 守卫 + 测试。
- **体量**：Large。**覆盖**：M2/M3；AC-01/04/06/19/20/22；KD6。
- **Verification**：级别 **HIGH → Panel**（3 独立评审，均分 ≥4.0 且无单项均分 <3.0；权限守卫+环检测+reassign 语义正确性关键；9a/9b 作为 rubric 子项分别评分）。阈值 4.0/5.0。定制 rubric（权重 Σ=1.0）：

  | 准则             | 权重 | 5/5 标准                                                                                                         |
  | ---------------- | ---- | ---------------------------------------------------------------------------------------------------------------- |
  | 9a 工具面+守卫   | 0.35 | task_create moderator-only/环拒绝；dispatch dependsOn+禁言守卫；task_update 主持人放宽；post action mute/retract |
  | 9b reassign 语义 | 0.30 | running=cancel+re-dispatch 新 providerRef/worktree 无孤儿；proposed/approved=换 agentKey 不派活                  |
  | 权限边界         | 0.15 | moderator-only 不可被普通 seat 滥用；跨房拒绝                                                                    |
  | 预算             | 0.10 | 本步新增≤2 工具；AgentContextBudget 绿                                                                           |
  | 负向测试         | 0.10 | 环/未满足依赖/禁言目标/越权用例齐                                                                                |

- **Test Strategy**（criticality：HIGH；Gates：0 OFF · 1 unit ON · 2 integration ON（9b tools×C4×C3）· 3 OFF · 4 OFF · 5 OFF · 6 OFF）：

  **Test Matrix**

  | Rationale                       | Type        | Size   | Framework | Dependencies                     | Gate |
  | ------------------------------- | ----------- | ------ | --------- | -------------------------------- | ---- |
  | 9a 工具面+守卫                  | unit        | small  | vitest    | handlers fixtures                | 1 ON |
  | 9b reassign（running/proposed） | integration | medium | vitest    | handlers + C4 dispatch fake + C3 | 2 ON |
  | 权限边界（moderator-only/跨房） | unit        | small  | vitest    | seat 身份 fixtures               | 1 ON |
  | 工具预算≤2                      | unit        | small  | vitest    | AgentContextBudget.test.ts       | 1 ON |
  | 环检测                          | unit        | small  | vitest    | dependsOn 图 fixtures            | 1 ON |

  **Rejected**：component/e2e（无 UI；E2E 归 18）、contract（同部署）、smoke（无探针）、property（图/状态有限，table-driven 覆盖）。

  **Test Cases to Cover**
  - **AC-01 拆解落卡**：
    - [unit] Given moderator 调 t3_hq_task_create，When 建任务，Then proposed + roomId/agentKey 落定 + 拆解卡（≥2 子任务）。
    - [unit] Given 非 moderator seat 调 task_create，When 执行，Then 拒绝（moderator-only）。
  - **AC-04 依赖排序（守卫）**：
    - [unit] Given B dependsOn A 且 A 未 done，When dispatch B，Then 拒绝（不进 running）。
    - [unit] Given A done，When dispatch B，Then 允许（舀入由 Step 13 机制）。
  - **AC-22 死锁检测**：
    - [unit] Given 自环 A→A / 2-环 A→B→A / 3-环，When task_create，Then 创建时拒绝；DAG 通过（BVA）。
  - **AC-20 禁言（守卫）**：
    - [unit] Given 目标在 hqRoomMutedAgentKeys，When dispatch，Then 拒绝派新子任务。
    - [unit] Given moderator 调 post action:"mute"/"retract"+targetKey，When 执行，Then 落定+群里可见；非 moderator 拒绝。
  - **AC-06 改派（9b）**：
    - [integration] Given running 任务 reassign，When 执行，Then 旧线程 cancel + C4 re-dispatch 新 providerRef/worktree（无孤儿）。
    - [integration] Given proposed/approved reassign，When 执行，Then 换 agentKey，不触发派活（负向）。
  - **AC-19 有界重试（task_update 侧）**：
    - [unit] Given moderator 在其 moderated 房间，When task_update 移动任意任务，Then 允许（放宽 :639 仅限主持人）。
    - [unit] Given 非 moderator / 跨房，When task_update 他人任务，Then 拒绝。
  - **NC1 自动 approve**：
    - [unit] Given 拆解卡展示后，When dispatch，Then 子任务自动 approved→running（无显式批准门）。
  - **预算（R9）**：
    - [unit] Given 本步新增 2 工具，When AgentContextBudget.test.ts，Then 通过（第 3 工具 scoop 留 Step 13）。

#### Step 10 — 单向镜像桥（C1 + C7 + M6，KD2） [DONE — HqMirrorBridge.ts，R1 交错测试+AC-17 负向+AC-20 折叠]

- **目标**：子线程域事件→房间 ledger 行 + 任务生命周期；严格单向；禁言折叠；归档。
- **产出**：`apps/server/src/orchestration-v2/HqMirrorBridge.ts` + `HqMirrorBridge.test.ts`；`server.ts:723–728` 接线。
- **成功标准**：
  - KD2 契约映射：`message.updated`(assistant,streaming:false)→署名气泡；`turn-item.updated`(tool)→合并活动卡；`run.updated`(completed/failed)→`hqRegistrySetTaskStatus`(done/failed,{resultRef})+状态卡；`runtime-request.updated`(pending)→waiting_approval+attention；`provider-session.detached`→presence/兜底。
  - participant 索引 `Map<ThreadId,{roomId,agentKey,taskId}>` 经 `ServerSettingsService.streamChanges`（serverSettings.ts:280）重建；`KeyedLock.makeRunner` roomId + forkParked + logWarning（仿 DelegatedTaskQuestionReactor.ts:250–275）。
  - 写经 C3；禁言折叠为一条活动卡（A2/AC-20）；无原始 token 行（AC-14）；绝不写进子线程（AC-17）。
  - 2000 条归档 ride-along `HQ_MESSAGE_CAP_PER_ROOM`（hqRegistry.ts:592）+ messageArchive.ts（AC-21）。
- **子任务**：(1) 事件→行映射；(2) 索引重建；(3) KeyedLock+forkParked；(4) C3 写+禁言折叠；(5) 归档；(6) server.ts 接线。
- **Depends on**：Step 4、Step 5（**R1 门禁**）、Step 3。**不依赖 8/9（G4 注记）**：participant 索引与镜像映射单测可由 registry/settings fixture 构建，无需真实派活/工具面；真实派活→镜像端到端在 Step 18 核验。**Parallel with**：Step 17（Wave 6；10=HqMirrorBridge.ts/server.ts，17=HqRegistrySettings.tsx，不相交）。**Agent**：opus（镜像桥，Large，KD2 契约映射，R1/R7）。**Wave**：6。**写作用域**：server.ts:723–728 接线区序 10→11（须先于 Step 11 合并）。
- **风险+缓解**：**R1（High）** 丢失更新 → 门禁 Step 4+5 先合并；R7 ledger 洪水（Med）→ 活动卡合并 + 归档 cap；单向泄漏（Med）→ AC-17 负向测试。
- **体量**：Large。**覆盖**：C1/C7/M6；AC-11/14/16/17/20/21；KD2。
- **Verification**：级别 **HIGH → Panel**（3 独立评审，均分 ≥4.0 且无单项均分 <3.0；KD2 契约映射+单向隔离+R1 门禁，正确性关键）。阈值 4.0/5.0。定制 rubric（权重 Σ=1.0）：

  | 准则            | 权重 | 5/5 标准                                                                          |
  | --------------- | ---- | --------------------------------------------------------------------------------- |
  | KD2 映射契约    | 0.35 | 5 类事件→行语义逐一正确；streaming:false 才镜像；无原始 token 行                  |
  | 单向隔离        | 0.20 | 绝不写子线程；房间消息不注入 agent 上下文（AC-17 负向）                           |
  | 索引+并发形状   | 0.15 | participant index 重建；未索引早退；KeyedLock roomId+forkParked+logWarning 不断流 |
  | R1 门禁+写经 C3 | 0.15 | 4+5 先合并；flag 守卫；intent×镜像交错无丢行                                      |
  | 禁言折叠+归档   | 0.15 | 一条活动卡；2000 cap ride-along                                                   |

- **Test Strategy**（criticality：HIGH；Gates：0 OFF · 1 unit ON · 2 integration ON（bridge×streamDomainEvents×C3×streamChanges）· 3 OFF · 4 OFF · 5 OFF · 6 OFF）：

  **Test Matrix**

  | Rationale                       | Type        | Size   | Framework | Dependencies                         | Gate |
  | ------------------------------- | ----------- | ------ | --------- | ------------------------------------ | ---- |
  | KD2 事件→行映射                 | unit        | small  | vitest    | Stream.fromQueue 伪造域事件 fixtures | 1 ON |
  | 索引重建+未索引早退             | integration | small  | vitest    | streamChanges fixture + registry     | 2 ON |
  | KeyedLock+forkParked+logWarning | integration | medium | vitest    | roomId 并发 + 失败注入               | 2 ON |
  | 写经 C3+R1 交错                 | integration | medium | vitest    | C3 + intent 交错                     | 2 ON |
  | 禁言折叠+归档 cap               | unit        | small  | vitest    | mute fixture + 2000 行 fixture       | 1 ON |
  | 单向负向                        | unit        | small  | vitest    | 子线程写断言                         | 1 ON |

  **Rejected**：component/e2e（无 UI；E2E 归 18）、contract（同部署）、smoke（无探针）、property（事件类型有限，table-driven 覆盖）。

  **Test Cases to Cover**
  - **AC-14 粒度映射**：
    - [unit] Given message.updated(assistant,streaming:false)，When 镜像，Then 1 条署名气泡（非逐 token）。
    - [unit] Given message.updated(streaming:true)，When 镜像，Then 不写房间（原始 token 流不出现）。
    - [unit] Given turn-item.updated(tool)，When 镜像，Then 紧凑活动卡（按 run 合并防洪）。
    - [unit] Given run.updated(completed/failed)，When 镜像，Then setTaskStatus(done/failed,{resultRef})+状态卡。
    - [unit] Given runtime-request.updated(pending) / provider-session.detached，When 镜像，Then waiting_approval+attention / presence 兜底输入。
  - **AC-11 署名归属**：
    - [unit] Given 镜像行，When 断言，Then 含 agentKey 署名（名称/头像/provider 渲染归 Step 15）。
  - **AC-17 单向隔离**：
    - [unit] Given 房间消息（含其他 agent 气泡），When 镜像桥处理，Then 绝不写进子线程（负向：无 message.dispatch 到子线程）。
  - **AC-16 干净派活（镜像侧）**：
    - [unit] Given 未索引线程事件，When 镜像桥，Then 立即返回（不写无关房间）。
  - **AC-20 禁言折叠**：
    - [unit] Given 被禁言 agent 新镜像，When 折叠，Then 一条「已禁言」活动卡（非多条）。
  - **AC-21 归档**：
    - [unit] Given 房间日志 1999/2000/2001 行，When append，Then 2000 触发归档、旧条目可回查（BVA 三点）。
  - **索引+并发**：
    - [integration] Given registry 变更，When streamChanges，Then participant index 重建。
    - [integration] Given 同 roomId 并发事件，When KeyedLock.makeRunner，Then 串行；失败 forkParked+logWarning 不断流。
  - **R1 门禁**：
    - [integration] Given Step 4+5 未合并，When 镜像写，Then flag 禁用；合并后 intent×镜像交错无丢行。

#### Step 11 — 主持人 reactor 触发与综合（C2 + C8，KD1/KD8）

- **目标**：直聊自动派活、群聊@/派活触发、子任务终态→综合唤醒、steering 触发；主持人独立 seat。
- **产出**：`apps/server/src/orchestration-v2/HqModeratorReactor.ts` + `HqModeratorReactor.test.ts`。
- **成功标准**：
  - 直聊房间：reactor 为 room.agentKey 自动建 system-origin 任务 + C4 派活（AC-24，机械非语义）；群聊：仅结构化 row.mentions（web parseMentions 于 compose 时写入）或显式派活 intent 行触发（AC-25），闲聊只落行不触发。
  - scoped 主持人 prompt = 房间目标 + 有界 ledger 摘录 + 任务板 + 能力卡，经 `message.dispatch` creationSource:"server" queue_after_active 确定性 id（仿 wakeParent :46–61）；主持人 seat 经 `hqRoomModeratorKey`（hqRegistry.ts:723）→`ensureModeratorSeat` 解析的 agent.seatThreadId（D3）。
  - **主持人独立 seat 自动 bootstrap + 生命周期（修复 judge gap 1；今日 seat 为手工粘贴，分析 §1.6 L44–45）**：`ensureModeratorSeat(registry, agentKey)` — 解析 moderator（hqRoomModeratorKey）后，若 agent.seatThreadId 缺失或所指线程已不存活 → 经 `thread.create`（createdBy:"system" creationSource:"server"，provider-instance-backed driver 经 C5，**无 worktree**——主持人协调不写码）创建专属 seat 线程，绑定 **moderator-scoped HQ MCP 凭证**（区别于 Step 8 派活子线程的无凭证隔离 R6），经 C3 持久化 seatThreadId；确定性 commandId `server:hq-moderator-seat:<agentKey>` 幂等（hasReceipt 重放 no-op）。**生命周期**：每 moderator agentKey 一个 seat，跨其 moderated 房间复用（每房间 scoped prompt 经 message.dispatch）；setModerator 换人（A5）→ 新 agent seat 懒 provisioning，旧 seat 保留供在跑轮次；seat 线程被删/失败 → 下次触发重建。懒触发于首次 reactor trigger（setModerator intent 仅记 agentKey，不阻塞 Step 4）。测试：首次触发自动建 seat + 凭证 scope 正确 + 幂等重放 + 换人/重建。
  - 子任务终态→综合唤醒（带结果摘要）；全终态→综合卡（AC-05）；steering 作为新 trigger（AC-09）；**scripted S1 用户消息=1（AC-13）经 testkit `ProviderReplayHarness`/`DeterministicRuntime` + ndjson transcript fixture 脚本化主持人工具调用（禁 live LLM）；reactor 单测用 `Stream.fromQueue` 伪造 streamDomainEvents**。
  - R2 缓解：确定性 id + 轮次上限 + 限速（flood window handlers.ts:42–43）+ 预算 guard。
- **子任务**：(1) 直聊自动派活；(2) 群聊触发判定；(3) scoped prompt+seat 转发；(4) **ensureModeratorSeat bootstrap + 生命周期 + 幂等**；(5) 综合唤醒+卡；(6) steering+R2 约束；(7) scripted fixture 机制（ProviderReplayHarness/Stream.fromQueue）。
- **Depends on**：Step 8、**Step 9（9a+9b；G1 修复）**、Step 10。scripted S1/AC-13 需 9a 的 `t3_hq_task_create`/`t3_hq_dispatch`，综合唤醒后的失败改派需 9b reassign；Step 9 为 Wave 5，加入依赖不改变本步 Wave 7 与关键路径。**Parallel with**：Step 15（Wave 7；11=HqModeratorReactor.ts，15=chat.ts/registry.ts/HqStreamPane/model.ts，不相交）。**Agent**：opus（reactor，Large，R2 自治循环，seat bootstrap）。**Wave**：7。**写作用域**：HqModeratorReactor.ts 序 11→12→13 首位；server.ts 接线须待 Step 10 合并。
- **风险+缓解**：**R2（High）** 自治循环 runaway → 确定性 id + 轮次上限 + 限速 + 预算 guard；触发误判（Med）→ 结构化 mentions 而非服务端重解析。
- **体量**：Large。**覆盖**：C2/C8；AC-05/09/13/24/25；KD1/KD8。
- **Verification**：级别 **HIGH → Panel**（3 独立评审，均分 ≥4.0 且无单项均分 <3.0；R2 自治循环+seat bootstrap+AC-13 旗舰闭环，正确性关键）。阈值 4.0/5.0。定制 rubric（权重 Σ=1.0）：

  | 准则                    | 权重 | 5/5 标准                                                              |
  | ----------------------- | ---- | --------------------------------------------------------------------- |
  | 触发规则                | 0.25 | 直聊自动/群聊结构化 mentions 或派活 intent/闲聊不触发；确定性 id 防重 |
  | seat bootstrap+生命周期 | 0.25 | ensureModeratorSeat 懒建/凭证 scope/幂等/换人/重建；无 worktree       |
  | 综合闭环+AC-13          | 0.25 | 终态唤醒→综合卡；scripted S1 用户消息=1 经 testkit（禁 live LLM）     |
  | R2 约束                 | 0.15 | 轮次上限/限速/预算 guard；steering 新 trigger                         |
  | scoped prompt           | 0.10 | 目标+有界摘录+任务板+能力卡；queue_after_active                       |

- **Test Strategy**（criticality：HIGH；Gates：0 OFF · 1 unit ON · 2 integration ON（reactor×域事件×C4×seat；scripted S1 经 testkit）· 3 OFF · 4 OFF · 5 OFF · 6 OFF）：

  **Test Matrix**

  | Rationale                       | Type        | Size   | Framework                                                   | Dependencies                             | Gate |
  | ------------------------------- | ----------- | ------ | ----------------------------------------------------------- | ---------------------------------------- | ---- |
  | 触发规则（直聊/群聊/闲聊）      | unit        | small  | vitest                                                      | Stream.fromQueue 伪造域事件              | 1 ON |
  | seat bootstrap+生命周期+幂等    | integration | medium | vitest                                                      | thread.create fake + C3 + hasReceipt     | 2 ON |
  | 综合唤醒+卡                     | integration | medium | vitest                                                      | 子任务终态事件 fixture                   | 2 ON |
  | scripted S1 AC-13（用户消息=1） | integration | large  | vitest + testkit ProviderReplayHarness/DeterministicRuntime | ndjson transcript fixture（禁 live LLM） | 2 ON |
  | R2 约束（轮次/限速/预算）       | unit        | small  | vitest                                                      | flood window + 轮次计数 fixtures         | 1 ON |
  | scoped prompt 组成              | unit        | small  | vitest                                                      | registry fixture                         | 1 ON |

  **Rejected**：component（无 UI）、contract（同部署）、smoke（无探针）、property（触发规则有限，table-driven 覆盖）。

  **Test Cases to Cover**
  - **AC-24 直聊自动派活**：
    - [unit] Given 直聊房间用户消息，When reactor，Then 自动建 system-origin 任务 + C4 派活（无需 @）。
  - **AC-25 群聊显式触发**：
    - [unit] Given 群消息带结构化 row.mentions 或显式派活 intent，When reactor，Then 触发。
    - [unit] Given 群闲聊（无 @ 无派活），When reactor，Then 只落行不创建任务/线程（负向）。
  - **AC-05 综合卡**：
    - [integration] Given 一次派活所有子任务终态，When reactor 唤醒，Then 综合卡（逐子任务结论+署名+总结论）。
    - [integration] Given 部分子任务终态，When 唤醒，Then 带结果摘要（未全终态不发综合卡）。
  - **AC-09 steering**：
    - [unit] Given 用户 steering「聚焦 X/再来一轮」，When reactor，Then 作为新 trigger 进下一轮 prompt。
  - **AC-13 零传话闭环**：
    - [integration] Given scripted S1（testkit ndjson），When 派活→综合卡，Then 必需用户消息=1、协调作者均主持人/系统（禁 live LLM）；BVA：用户消息=2 则失败。
  - **seat bootstrap（AC-13/12 前提）**：
    - [integration] Given seatThreadId 缺失，When 首次 trigger，Then ensureModeratorSeat 建 seat（无 worktree）+ moderator-scoped 凭证 + C3 持久化。
    - [integration] Given commandId `server:hq-moderator-seat:<agentKey>` 重放，When hasReceipt，Then no-op（幂等）。
    - [integration] Given setModerator 换人 / seat 被删失败，When 新 trigger，Then 新 seat 懒 provisioning（旧保留）/ 重建。
    - [unit] Given seat vs 子线程凭证，When 断言，Then seat=moderator-scoped、子线程=无凭证（R6 区分）。
  - **R2 约束**：
    - [unit] Given 确定性 id `server:hq-moderator-trigger:<roomId>:<messageId>`，When 重复事件，Then 防重复唤醒。
    - [unit] Given 轮次 N-1/N，When reactor，Then 继续/停止开新轮（BVA）；每房派活超 flood window 限速。
  - **scoped prompt**：
    - [unit] Given registry，When 组 prompt，Then 含目标+有界摘录+任务板+能力卡，经 message.dispatch queue_after_active。

#### Step 12 — 看门狗 + 兜底 + 有界恢复（M4，KD8）

- **目标**：主持人 stuck 检测 + 兜底卡；子任务失败有界重试→改派→升级；规则引擎仅兜底。
- **产出**：`moderator.ts` 扩展（+`moderator-stuck`）+ `moderator.test.ts`；**看门狗 = C2（HqModeratorReactor）内的专用计时臂（决定，修复 judge gap 4 原"C2 内或独立"悬置）**。理由：看门狗键 off 的 run 事件正是 reactor 已订阅的同一域事件流，且共享 per-seat 义务/进展状态；独立服务会重复订阅 + 重复 seat-progress 跟踪。规则引擎兜底（moderator.ts `moderator-stuck`）仍独立（R10：规则引擎仅兜底不主动协调）。
- **成功标准**：
  - 进展定义（KD8）：trigger/wake 转发主持人 seat 时启动计时；该 seat `run.created`/`run.updated`/`message.updated`/`turn-item.updated` 重置；义务完成清除；等待子任务无 pending 义务不计时；120s 可配置；`run.updated` failed→立即兜底（AC-18）。
  - `HqModeratorInput` + `moderator-stuck`；fallback record attention:true 含 retry/swap/takeover，在跑成员不受影响。
  - task-failed 真实 attempt，≤2 重试（共 3 尝试）→改派 capable（C5）→无可用升级用户（AC-19）；规则引擎仅兜底（R10）。
  - fake-clock 测试 119s 不触发 / 120s 触发 / failed 立即。
- **子任务**：(1) 进展计时器；(2) moderator-stuck + 兜底卡；(3) 有界重试→改派→升级；(4) fake-clock 测试；(5) 规则引擎兜底定位。
- **Depends on**：Step 11、Step 3（attempt）；有界恢复的改派路径所需 9b reassign 经 Step 11→Step 9 传递满足（G1 修复后无缺口）。**Parallel with**：Step 13/14/16（Wave 8；12=moderator.ts + reactor 计时臂，13=brainstorm.ts/handlers.ts，14=HqPage.tsx/chat.ts，16=HqDetailsPane.tsx）。**Agent**：opus（看门狗 + 有界恢复，R2/R10，时序正确性）。**Wave**：8。**写作用域**：HqModeratorReactor.ts 序 11→12→13（12 计时臂先于 13 scoop 触发合并；与 13 的 reactor 编辑串行，其余文件并行）。
- **风险+缓解**：**R2（High）** 兜底自身循环 → 兜底卡 attention 需用户动作，不自动重试主持人；R10 双主持人（Low）→ 规则引擎仅兜底不主动协调。
- **体量**：Medium。**覆盖**：M4；AC-18/19；KD8。
- **Verification**：级别 **HIGH → Panel**（3 独立评审，均分 ≥4.0 且无单项均分 <3.0；KD8 计时语义+有界恢复是自治安全关键，错则无限重试或误兜底）。阈值 4.0/5.0。定制 rubric（权重 Σ=1.0）：

  | 准则                | 权重 | 5/5 标准                                                                             |
  | ------------------- | ---- | ------------------------------------------------------------------------------------ |
  | KD8 计时+fake-clock | 0.35 | 起算/重置/清除/不计时四态逐一正确；119 不触发、120 触发、failed 立即；TestClock 驱动 |
  | 兜底卡              | 0.20 | attention 卡 retry/swap/takeover 三动作；在跑成员不受影响                            |
  | 有界恢复            | 0.25 | task-failed 真实 attempt ≤2 重试（共 3 次）→换能力 agent（C5）→升级用户；无无限重试  |
  | R10 兜底唯一        | 0.10 | 规则引擎仅兜底，不与主持人常态决策双轨冲突                                           |
  | watchdog 在 C2      | 0.10 | 计时臂内置 reactor，共享已订阅 run 事件+per-seat progress，不另起轮询                |

- **Test Strategy**（criticality：HIGH；Gates：0 OFF · 1 unit ON · 2 integration ON（计时臂×run 事件×C5×C3）· 3 OFF · 4 OFF · 5 OFF · 6 OFF）：

  **Test Matrix**

  | Rationale                    | Type        | Size   | Framework                 | Dependencies                         | Gate |
  | ---------------------------- | ----------- | ------ | ------------------------- | ------------------------------------ | ---- |
  | KD8 计时四态+阈值            | unit        | small  | vitest + Effect TestClock | Stream.fromQueue run 事件 + 虚拟时钟 | 1 ON |
  | 兜底卡三动作+成员不受影响    | integration | medium | vitest                    | reactor + C3 + 在跑成员 fixture      | 2 ON |
  | 有界恢复链（重试→换人→升级） | integration | medium | vitest                    | C5 capabilities fake + attempt 链    | 2 ON |
  | R10 兜底唯一                 | unit        | small  | vitest                    | moderator 规则引擎 fixture           | 1 ON |

  **Rejected**：component/e2e（无 UI；E2E 归 18）、contract（同部署）、smoke（无探针）、property（计时状态有限，table-driven+TestClock 覆盖）。

  **Test Cases to Cover**
  - **AC-18 看门狗计时（KD8）**：
    - [unit] Given trigger/wake 已转发主持人 seat，When 计时起算，Then 120s 无协调进展→兜底卡（BVA：119s 不触发 / 120s 触发 / 121s 已触发）。
    - [unit] Given seat run.created/run.updated/message.updated/turn-item.updated，When 事件到达，Then 重置计时（进展即重置）。
    - [unit] Given 主持人完成当前义务，When obligation complete，Then 清除计时（不再兜底）。
    - [unit] Given 等待子任务且无 pending obligation，When 计时，Then 不计时（负向：不误兜底）。
    - [unit] Given seat run.updated failed，When 失败，Then 立即兜底（不等 120s）。
    - [unit] Given 配置 watchdogMs≠120000，When 计时，Then 用配置值（可配置）。
  - **AC-18 兜底卡**：
    - [integration] Given 兜底触发，When 发卡，Then attention 卡含 retry/swap/takeover 三动作。
    - [integration] Given 在跑成员线程，When 兜底，Then 成员不受影响（负向：不 cancel 在跑）。
  - **AC-19 有界恢复**：
    - [integration] Given task-failed attempt=1/2，When 恢复，Then 重试（共≤3 次）；attempt=3 再失败→换能力 agent（C5）；无可换→升级用户（BVA：第 4 次重试被拒）。
    - [integration] Given 重试链，When 断言，Then 无无限重试（负向：bounded）。
  - **R10 兜底唯一**：
    - [unit] Given 主持人常态决策在跑，When 规则引擎，Then 仅兜底介入，不双轨冲突。

#### Step 13 — 集思广益 scoop（C6 + C11，KD4）

- **目标**：主持人中介的受控 scoop，每轮全新隔离上下文，一勺可审查。
- **产出**：`apps/server/src/mcp/toolkits/hq/brainstorm.ts` + `brainstorm.test.ts`；`t3_hq_scoop` 工具（handlers.ts/tools.ts）；**`apps/server/src/provider/AgentContextBudget.test.ts` 更新（修复 judge gap 2：`t3_hq_scoop` 是第 3 个新工具，Step 9 预算测试仅覆盖 2 工具，本步须把第 3 工具纳入预算断言）**；`apps/server/src/mcp/McpHttpServer.ts:1322–1326` `layerHqToolkit` 注入 C6 brainstorm（**G3 补**：与 Step 8 共享 McpHttpServer.ts，序 8→13，经 11→8 传递保证 8 先合并）。
- **成功标准**：
  - `scoopForRound({registry,roomId,participantKeys,maxRowsPerParticipant?,maxChars?})`→`[{agentKey,excerpt}]`；服务端强制边界（默认 5 行 + maxChars）；署名 agentKey + row id。
  - 轮 1 无 peer 想法（AC-07）；轮 2 仅选中前序想法可审计（AC-08）；含该 agent 自己上轮想法（NC2）；每轮每 agent 全新线程。
  - observation rows 记账（D4，`hqRegistryAppendObservation`:368）+ 轮次摘要 + 综合（AC-09）；轮次上限（R2）；内部记账复用上移的 `hqRegistryAppendInternalMessage`；无 agent↔agent 直通道；B1 依赖喂入（AC-04）共用此机制。
  - **工具预算（R9，gap 2）**：新增工具累计=3（task_create/dispatch/scoop）≤3；`AgentContextBudget.test.ts` 更新后通过，断言含 `t3_hq_scoop` 的预算占用。
- **子任务**：(1) scoop 边界 + 署名；(2) 轮次状态 observation rows；(3) 全新线程 + 自己上轮想法；(4) 综合 + 轮次上限；(5) 测试（隔离/审计/边界）；(6) **AgentContextBudget.test.ts 第 3 工具预算更新**。
- **Depends on**：Step 9、Step 11。**Parallel with**：Step 12/14/16（Wave 8；13=brainstorm.ts/handlers.ts scoop 工具，12=moderator.ts，14=HqPage.tsx/chat.ts，16=HqDetailsPane.tsx）。**Agent**：opus（集思广益，隔离/审计，R2）。**Wave**：8。**写作用域**：handlers.ts 序 3→6→9→13 末位（须待 Step 9 合并）；HqModeratorReactor.ts scoop 触发须待 Step 12 计时臂合并（序 11→12→13）。
- **风险+缓解**：**R2（High）** 轮次 runaway → 轮次上限 + 预算；隔离泄漏（Med）→ scoop 仅选中行 + AC-17 测试；token 超预算（Med）→ maxChars 服务端强制。
- **体量**：Medium。**覆盖**：C6/C11；AC-04/07/08/09/17；KD4。
- **Verification**：级别 **HIGH → Panel**（3 独立评审，均分 ≥4.0 且无单项均分 <3.0；舀入边界 server-enforced+隔离审计是 B2 头脑风暴与 R6/R7 防洪关键）。阈值 4.0/5.0。定制 rubric（权重 Σ=1.0）：

  | 准则              | 权重 | 5/5 标准                                                                                    |
  | ----------------- | ---- | ------------------------------------------------------------------------------------------- |
  | 舀入边界 enforced | 0.30 | maxRowsPerParticipant 默认 5+maxChars server 端强制；署名 agentKey+row id；不可被调用方放大 |
  | 隔离+审计         | 0.30 | 轮 1 无同伴想法；轮 2 仅主持人选中且可审计；无 agent↔agent 直连通道                         |
  | 轮次簿记+综合     | 0.20 | observation 行 D4；轮次小结+综合 AC-09；轮次上限；每 agent 每轮新线程                       |
  | 预算第 3 工具     | 0.10 | t3_hq_scoop 为第 3 工具；AgentContextBudget 累计 3 绿                                       |
  | B1 共享舀入       | 0.10 | AC-04 依赖喂入与 B2 共享 scoopForRound，不另造通道                                          |

- **Test Strategy**（criticality：HIGH；Gates：0 OFF · 1 unit ON · 2 integration ON（scoop×registry×observation×C3）· 3 OFF · 4 OFF · 5 OFF · 6 OFF）：

  **Test Matrix**

  | Rationale             | Type        | Size   | Framework               | Dependencies                | Gate |
  | --------------------- | ----------- | ------ | ----------------------- | --------------------------- | ---- |
  | 舀入边界（行数/字符） | unit        | small  | vitest（`vp test run`） | registry fixture + 多行日志 | 1 ON |
  | 轮 1/轮 2 隔离+审计   | unit        | small  | vitest                  | 轮次 fixture + 同伴想法     | 1 ON |
  | 轮次簿记+综合+上限    | integration | medium | vitest                  | observation 行 + C3         | 2 ON |
  | 第 3 工具预算         | unit        | small  | vitest                  | AgentContextBudget.test.ts  | 1 ON |
  | B1 共享舀入           | integration | small  | vitest                  | dependsOn 喂入 fixture      | 2 ON |

  **Rejected**：component/e2e（无 UI；E2E 归 18）、contract（同部署）、smoke（无探针）、property（边界为有限整数，table-driven BVA 覆盖）。

  **Test Cases to Cover**
  - **AC-07 轮 1 隔离**：
    - [unit] Given 轮 1，When scoopForRound，Then 无同伴想法（负向：不含其他 agent 行）。
  - **AC-08 轮 2 选中+审计**：
    - [unit] Given 轮 2，When scoopForRound，Then 仅主持人选中的先前想法、带署名、可审计（未选中不入）。
  - **AC-04 依赖喂入（B1 共享）**：
    - [integration] Given A done 且 B dependsOn A，When scoopForRound B，Then A 输出舀入 B prompt（与 B2 同一机制）。
  - **AC-09 轮次小结+综合+上限**：
    - [integration] Given 一轮结束，When 簿记，Then observation 行+轮次小结+综合卡。
    - [integration] Given 轮次 N-1/N/N+1，When 开新轮，Then N-1 继续 / N 达上限停止 / N+1 拒绝（BVA）。
    - [unit] Given 每 agent 每轮，When 派活，Then 新线程（不复用旧上下文，NC2）。
  - **AC-17 隔离（舀入侧）**：
    - [unit] Given 自己的先前想法（NC2），When 轮 2 舀入，Then 含自身先前想法但不含未选中同伴；无 agent↔agent 直连通道（负向）。
  - **舀入边界（R7 防洪）**：
    - [unit] Given 某 agent 日志 4/5/6 行，When maxRowsPerParticipant=5，Then 取 4/5/5（BVA：6 截断到 5）。
    - [unit] Given 摘录超 maxChars，When 舀入，Then 截断到 maxChars（exact/over 两点）；server 强制，调用方传更大值无效（负向）。
    - [unit] Given 舀入行，When 断言，Then 带 agentKey 署名+row id。
  - **预算（R9）**：
    - [unit] Given t3_hq_scoop 为第 3 工具，When AgentContextBudget.test.ts，Then 累计 3 通过（第 4 工具拒绝）。

### Web UX（Web 用户故事）

#### Step 14 — Web 触发/steering/动作（M8）

- **目标**：直聊自动、群聊@/派活、改派/加人/取消、steering、waiting_approval 响应；openTask 核验。
- **产出**：`HqPage.tsx`、`chat.ts` 触发相关（`parseMentions`:114/触发函数）、intent 发送；浏览器测试 **`apps/web/src/components/hq/HqPage.browser.test.tsx`**（vite browser playwright，setup=`apps/web/test/browserSetup.ts`）。
- **成功标准**：
  - 直聊自动 intent；群聊仅@/派活（AC-25），闲聊只落行；reassign/add/cancel 经 taskAction intent；steering 输入；waiting_approval 响应→running（AC-23 web 侧）。
  - `openTask`（HqPage.tsx:388）核验 + worktree/branch 标签（AC-15）。
- **子任务**：(1) 直聊/群聊触发 UI；(2) taskAction intents；(3) steering 输入；(4) waiting_approval 响应；(5) openTask 标签。
- **Depends on**：Step 5、Step 11。**Parallel with**：Step 12/13/16（Wave 8）；与 Step 15 部分重叠但 **chat.ts 共享（校正原"文件不相交"误判）：串行合并序 15→14（15 改 mergeRoomStream:427，14 改 parseMentions:114/触发），其余文件不相交可并行**。**Agent**：sonnet（web 触发/steering，Medium，规格明确 intent）。**Wave**：8。**写作用域**：chat.ts 第 2 位（须待 Step 15 合并）。
- **风险+缓解**：触发误发（Med）→ 仅@/派活按钮，闲聊无 intent；乐观对账（Low）→ streamChanges reconcile。
- **体量**：Medium。**覆盖**：M8；AC-06/09/15/23/24/25。
- **Verification**：级别 **MEDIUM → Single**（1 评审，≥4.0；UI 触发/意图接线，逻辑核心已在服务端步骤验证，此处验交互正确性）。阈值 4.0/5.0。定制 rubric（权重 Σ=1.0）：

  | 准则          | 权重 | 5/5 标准                                                              |
  | ------------- | ---- | --------------------------------------------------------------------- |
  | 触发 UI       | 0.30 | 直聊自动派活无 @；群聊 parseMentions 结构化/派活按钮；闲聊不触发      |
  | 动作意图      | 0.30 | reassign/add/cancel/steering 经 intent；waiting_approval 响应→running |
  | openTask+标签 | 0.20 | 任务卡点击→providerRef 线程视图；worktree/branch 标签                 |
  | browser 测试  | 0.20 | HqPage.browser.test.tsx 覆盖触发/意图/导航，mock RPC 边界             |

- **Test Strategy**（criticality：MEDIUM；Gates：0 OFF · 1 unit ON（parseMentions/trigger 纯函数）· 2 OFF（RPC 经 mock，非真集成）· 3 component ON（关键路径 UI）· 4 OFF · 5 OFF · 6 OFF）：

  **Test Matrix**

  | Rationale                     | Type      | Size   | Framework                   | Dependencies                       | Gate |
  | ----------------------------- | --------- | ------ | --------------------------- | ---------------------------------- | ---- |
  | parseMentions/trigger 纯函数  | unit      | small  | vitest                      | chat.ts fixture                    | 1 ON |
  | 触发/意图/导航交互            | component | medium | vitest browser + playwright | HqPage.browser.test.tsx + mock RPC | 3 ON |
  | waiting_approval 响应→running | component | medium | vitest browser + playwright | mock intent + registry fixture     | 3 ON |

  **Rejected**：integration（RPC 经 client mock，真集成归 18）、contract（同部署）、smoke（无探针）、property（UI 状态有限）。

  **Test Cases to Cover**
  - **AC-24 直聊自动**：
    - [component] Given 直聊房间，When 用户发消息，Then 自动派活（无 @ 按钮）。
  - **AC-25 群聊触发**：
    - [unit] Given 群消息文本含 @，When parseMentions，Then 产出结构化 row.mentions。
    - [component] Given 群聊，When @某 agent 或点派活，Then 创建任务/线程；闲聊则不创建（负向）。
  - **AC-06 改派/增派/取消**：
    - [component] Given 任务卡，When reassign/add/cancel，Then 发对应 intent（running=cancel+新线程由服务端）。
  - **AC-09 steering**：
    - [component] Given 轮次小结，When 用户「聚焦 X/再来一轮」，Then steering intent。
  - **AC-23 waiting_approval**：
    - [component] Given waiting_approval 卡，When 用户响应，Then 任务回 running。
  - **AC-15 任务卡导航**：
    - [component] Given 任务卡，When 点击，Then openTask→providerRef 线程视图（全转录）+ worktree/branch 标签。

#### Step 15 — Web 卡片/署名/合并（M9/M10/M11/M12/M15）

- **目标**：新卡种 + 署名 + 强 dedupe + 镜像感知模型。
- **产出**：`chat.ts`、`registry.ts`、`HqStreamPane`/`HqMessageRow`、`model.ts` + `model.test.ts`/`registry.test.ts`；扩展既有 `apps/web/src/hq/chat.test.ts`（dedupe）+ 新 `apps/web/src/components/hq/HqMessageRow.browser.test.tsx`（卡种/署名 component）。
- **成功标准**：
  - `mergeRoomStream`（chat.ts:427–443）按 authorThreadId + message id 强 dedupe；`HqMessageRow` activity/result/status 变体 + 头像/名称/provider/线程链接（onOpenTask prop :80）。
  - 拆解卡/综合卡 + 轮次标记；禁言折叠卡；`registry.ts` 默认 + upsert 携带新字段；`model.ts` toHqTimeline/hqRoomHealth 不重复计数。
  - model.test.ts + registry.test.ts 通过。
- **子任务**：(1) mergeRoomStream dedupe；(2) 新卡种 + 署名；(3) 拆解/综合/禁言卡；(4) registry 默认 + upsert；(5) model 镜像感知 + 测试。
- **Depends on**：Step 2、Step 10。**Parallel with**：Step 11（Wave 7；15=chat.ts/registry.ts/HqStreamPane/HqMessageRow/model.ts，11=HqModeratorReactor.ts，不相交）；与 Step 14 部分重叠但 **chat.ts 串行序 15→14（15 先 mergeRoomStream:427）**。**Agent**：opus（卡片/署名/强 dedupe/镜像感知模型，Large）。**Wave**：7。**写作用域**：chat.ts 首位（先于 Step 14 合并）。
- **风险+缓解**：重复计数（Med）→ dedupe + model 测试；署名缺失（Low）→ AC-11 渲染测试。
- **体量**：Large。**覆盖**：M9/M10/M11/M12/M15；AC-11/14/20/21。
- **Verification**：级别 **HIGH → Panel**（3 独立评审，均分 ≥4.0 且无单项均分 <3.0；强 dedupe+镜像感知模型防重复计数/丢行，是时间线正确性关键）。阈值 4.0/5.0。定制 rubric（权重 Σ=1.0）：

  | 准则           | 权重 | 5/5 标准                                                                |
  | -------------- | ---- | ----------------------------------------------------------------------- |
  | 强 dedupe      | 0.30 | authorThreadId+message id 去重；旧 body±5min 弱匹配被替换；不丢行不重复 |
  | 卡种变体       | 0.25 | activity/result/status 变体+拆解/综合/禁言折叠卡+轮次标记               |
  | 署名           | 0.20 | 头像/名称/provider/线程链接（onOpenTask）；agentKey 归属正确            |
  | 镜像感知模型   | 0.15 | toHqTimeline/hqRoomHealth 不重复计数；registry 默认+upsert 新字段       |
  | chat.ts 合并序 | 0.10 | 15 先于 14 合并（mergeRoomStream:427 先落）                             |

- **Test Strategy**（criticality：HIGH；Gates：0 OFF · 1 unit ON（chat/model/registry 纯逻辑）· 2 OFF（无真后端边界）· 3 component ON（卡种/署名渲染）· 4 OFF · 5 OFF · 6 OFF）：

  **Test Matrix**

  | Rationale                        | Type      | Size   | Framework                   | Dependencies                        | Gate |
  | -------------------------------- | --------- | ------ | --------------------------- | ----------------------------------- | ---- |
  | mergeRoomStream dedupe           | unit      | small  | vitest                      | chat.test.ts（既有，扩展）          | 1 ON |
  | model 不重复计数+registry upsert | unit      | small  | vitest                      | model.test.ts/registry.test.ts      | 1 ON |
  | 卡种变体+署名渲染                | component | medium | vitest browser + playwright | HqMessageRow.browser.test.tsx（新） | 3 ON |
  | 禁言折叠/归档导航                | component | medium | vitest browser + playwright | registry fixture                    | 3 ON |

  **Rejected**：integration（纯前端逻辑+mock）、contract（同部署）、smoke（无探针）、property（dedupe 为有限键组合，table-driven 覆盖）。

  **Test Cases to Cover**
  - **AC-14 粒度（卡种）**：
    - [component] Given activity/result/status 行，When HqMessageRow 渲染，Then 对应变体卡（result 钉任务卡）。
    - [component] Given 拆解/综合/轮次标记，When 渲染，Then 拆解卡/综合卡/轮次标记。
  - **AC-11 署名**：
    - [component] Given 署名行，When 渲染，Then 头像/名称/provider/线程链接（onOpenTask 可点）。
  - **AC-20 禁言折叠**：
    - [component] Given 被禁言 agent 多镜像，When 渲染，Then 一条「已禁言」折叠卡（非多条）。
  - **AC-21 归档导航**：
    - [component] Given 归档 2000+ 行，When 浏览/检索，Then 时间线可浏览、归档可回查、任务卡/线程导航完好。
  - **强 dedupe（防重复计数）**：
    - [unit] Given 同 authorThreadId+message id 两次，When mergeRoomStream，Then 去重为一（BVA：同 id 去重 / 异 id 保留）。
    - [unit] Given 旧 body±5min 弱匹配 vs 新强键，When 合并，Then 强键优先、弱匹配不产生重复行（负向）。
    - [unit] Given 镜像+本地流交错，When toHqTimeline/hqRoomHealth，Then 不重复计数。
    - [unit] Given registry upsert 新字段（attempt/retryOf/dependsOn/dispatchOrigin），When 默认+upsert，Then 旧行缺省兼容、新行携带。

#### Step 16 — Web 详情树 + 两层 UX（M13）

- **目标**：依赖树 + attempt + 改派/重试/升级动作 + 两层 UX 文案 + 归档检索。
- **产出**：`HqDetailsPane` + 相关 props；浏览器测试 **`apps/web/src/components/hq/HqDetailsPane.browser.test.tsx`**（vite browser playwright，setup=`apps/web/test/browserSetup.ts`）。
- **成功标准**：
  - dependsOn 树 + attempt + retry/reassign/escalate props（ alongside onPickTask/onOpenBranch :93–94）；任务卡「独立线程/worktree」标注。
  - scoped-context 一勺从 dispatch 记录可见；文案「群聊是给人看的公告板，agent 在独立小隔间里干活，互不污染」；归档检索入口；负向断言无整段上下文渲染（AC-27）。
- **子任务**：(1) 依赖树 + attempt；(2) 动作 props；(3) 两层 UX 文案 + 标注；(4) 归档检索 + 负向断言。
- **Depends on**：Step 15。**Parallel with**：Step 12/13/14（Wave 8；16=HqDetailsPane.tsx，与 12/13/14 文件不相交）。**Agent**：sonnet（详情树 + 两层 UX 文案，Medium，props + 文案）。**Wave**：8。
- **风险+缓解**：整段上下文误渲染（Med）→ AC-27 负向测试；动作误触（Low）→ 确认 dialog。
- **体量**：Medium。**覆盖**：M13；AC-06/15/19/21/27。
- **Verification**：级别 **MEDIUM → Single**（1 评审，≥4.0；详情树+两层 UX 文案，逻辑核心在服务端，此处验呈现与负向断言）。阈值 4.0/5.0。定制 rubric（权重 Σ=1.0）：

  | 准则         | 权重 | 5/5 标准                                                                                                                           |
  | ------------ | ---- | ---------------------------------------------------------------------------------------------------------------------------------- |
  | 依赖树+动作  | 0.30 | dependsOn 树+attempt 显示+retry/reassign/escalate 动作 props（alongside onPickTask/onOpenBranch）                                  |
  | 两层 UX      | 0.35 | 任务卡「独立线程/worktree」标签；舀入可见（dispatch 记录）；exact 文案「群聊是给人看的公告板，agent 在独立小隔间里干活，互不污染」 |
  | 负向断言     | 0.20 | 绝不渲染完整 agent 上下文（AC-27）；归档检索入口                                                                                   |
  | browser 测试 | 0.15 | HqDetailsPane.browser.test.tsx 覆盖树/动作/文案/负向                                                                               |

- **Test Strategy**（criticality：MEDIUM；Gates：0 OFF · 1 unit ON（树构建纯函数）· 2 OFF · 3 component ON（关键路径 UX）· 4 OFF · 5 OFF · 6 OFF）：

  **Test Matrix**

  | Rationale            | Type      | Size   | Framework                   | Dependencies                                | Gate |
  | -------------------- | --------- | ------ | --------------------------- | ------------------------------------------- | ---- |
  | dependsOn 树构建     | unit      | small  | vitest                      | registry fixture                            | 1 ON |
  | 树/动作/两层 UX/负向 | component | medium | vitest browser + playwright | HqDetailsPane.browser.test.tsx + mock props | 3 ON |
  | 归档检索入口         | component | medium | vitest browser + playwright | 归档 fixture                                | 3 ON |

  **Rejected**：integration（mock props）、contract（同部署）、smoke（无探针）、property（树/状态有限）。

  **Test Cases to Cover**
  - **AC-06 改派/重试/升级动作**：
    - [component] Given 任务详情，When retry/reassign/escalate，Then 触发对应动作（props 接线）。
  - **AC-15 线程导航+标签**：
    - [component] Given 任务卡，When 渲染，Then 「独立线程/worktree」标签 + onOpenBranch/onPickTask 导航。
  - **AC-19 attempt 显示**：
    - [component] Given attempt=1/2/3，When 详情树，Then 显示真实 attempt + dependsOn 树。
  - **AC-21 归档检索**：
    - [component] Given 归档日志，When 检索入口，Then 可回查、导航完好。
  - **AC-27 两层 UX+负向**：
    - [component] Given 任务详情，When 渲染，Then 舀入可见（dispatch 记录）+ exact 文案「群聊是给人看的公告板，agent 在独立小隔间里干活，互不污染」。
    - [component] Given agent 完整上下文，When 详情面板，Then 绝不渲染完整上下文（负向断言）。

#### Step 17 — Web 设置（M14） [DONE — 主持人/capability/BYO transport + seat 状态 UI（fixture），真 bootstrap 验证归 18]

- **目标**：主持人 agent/model/promptProfile、能力标签编辑、bring-your-own 注册。
- **产出**：`HqRegistrySettings.tsx`；浏览器测试 **`apps/web/src/components/settings/HqRegistrySettings.browser.test.tsx`**（vite browser playwright，setup=`apps/web/test/browserSetup.ts`）。
- **成功标准**：
  - 主持人 agent + model + promptProfile 经 intent（A5 换主持人影响未来轮次不影响在跑）；capabilityTags 编辑含内置默认（A1）。
  - BYO 注册 transport + endpoint 无重启；provider-instance-backed 下轮可派活；acp 联系人 mcp-seat 即刻参与 + phase-2 提示（AC-12 口径）；addAgent（:172–191）provider-instance-backed 派活无需粘贴 seatThreadId；dispatch refs UI（:195–197）保留。
  - **主持人 seat 自动 provisioning 反映（gap 1 UI 侧）**：setModerator/默认主持人配置经 intent 后，UI 显示 seat 状态（自动 bootstrap，无需手工粘贴 seatThreadId）；seatThreadId 改 optional（Step 2）后表单不再强制必填；换主持人（A5）UI 提示"影响未来轮次不影响在跑"。**G4 注记**：`ensureModeratorSeat` 在 Step 11 落地（本步 Wave 6 先于 11），本步浏览器测试用 **fixture seatThreadId**（registry fixture 预置 seat 状态）驱动 seat 状态 UI 断言，不依赖真实 bootstrap；真实自动 provisioning 端到端核验留 Step 18。
- **子任务**：(1) 主持人配置；(2) 能力标签编辑；(3) BYO 注册 + phase-2 提示；(4) 测试。
- **Depends on**：Step 5、Step 7。**Parallel with**：Step 10（Wave 6；17=HqRegistrySettings.tsx，10=HqMirrorBridge.ts/server.ts，不相交）。**Agent**：sonnet（设置表单 + intent，Medium）。**Wave**：6。**写作用域**：HqRegistrySettings.tsx 序 5→17（须待 Step 5 写收口合并）。
- **风险+缓解**：换主持人影响在跑（Med）→ A5 仅未来轮次；BYO 静默失败（Med）→ phase-2 可见提示。
- **体量**：Medium。**覆盖**：M14；AC-10/12/18（换主持人）。
- **Verification**：级别 **MEDIUM → Single**（1 评审，≥4.0；设置面配置/BYO 接线，dispatch 逻辑在 7/8，此处验配置正确性与 phase-2 可见提示）。阈值 4.0/5.0。定制 rubric（权重 Σ=1.0）：

  | 准则                    | 权重 | 5/5 标准                                                                                                          |
  | ----------------------- | ---- | ----------------------------------------------------------------------------------------------------------------- |
  | 主持人配置              | 0.25 | agent/model/promptProfile 经 intent；A5 换人仅影响未来轮次                                                        |
  | 能力标签编辑            | 0.20 | capabilityTags 编辑+内置默认（A1）                                                                                |
  | BYO 接入                | 0.30 | transport+endpoint 免重启；provider-instance-backed 下轮可派；acp mcp-seat 即时+phase-2 可见提示（AC-12）         |
  | seat 状态 UI（fixture） | 0.15 | 反映 auto-bootstrap；browser 测试用 fixture seatThreadId（ensureModeratorSeat 在 Step 11 才落，真验证归 Step 18） |
  | browser 测试            | 0.10 | HqRegistrySettings.browser.test.tsx 覆盖配置/BYO/seat 状态                                                        |

- **Test Strategy**（criticality：MEDIUM；Gates：0 OFF · 1 unit ON（配置归约纯函数）· 2 OFF（RPC 经 mock）· 3 component ON · 4 OFF · 5 OFF · 6 OFF）：

  **Test Matrix**

  | Rationale                 | Type      | Size   | Framework                   | Dependencies                                                              | Gate |
  | ------------------------- | --------- | ------ | --------------------------- | ------------------------------------------------------------------------- | ---- |
  | 配置归约/默认             | unit      | small  | vitest                      | registry fixture                                                          | 1 ON |
  | 主持人/能力/BYO/seat 状态 | component | medium | vitest browser + playwright | HqRegistrySettings.browser.test.tsx + mock RPC + **fixture seatThreadId** | 3 ON |
  | phase-2 可见提示          | component | medium | vitest browser + playwright | acp transport fixture                                                     | 3 ON |

  **Rejected**：integration（mock RPC，真 BYO 派活归 18）、contract（同部署）、smoke（无探针）、property（配置枚举有限）。

  **Test Cases to Cover**
  - **AC-18 换主持人**：
    - [component] Given 设置面，When 改 moderator agent/model/promptProfile，Then 发 setModerator intent；A5 换人仅未来轮次生效（在跑轮次不变）。
  - **AC-10 MVP 驱动可见**：
    - [component] Given provider-instance-backed（claude/codex），When 配置，Then 下轮可派活。
  - **AC-12 BYO 接入**：
    - [component] Given BYO transport+endpoint，When 保存，Then 免重启加入；mcp-seat 即时可用。
    - [component] Given acp/cli-bridge/http transport，When 配置，Then phase-2 可见提示（unsupported_transport，非静默）。
    - [component] Given addAgent，When 加入，Then 无需粘贴 seatThreadId（auto-bootstrap）。
  - **seat 状态 UI（fixture）**：
    - [component] Given fixture seatThreadId（预置），When seat 状态 UI，Then 反映 auto-bootstrap 状态（真 ensureModeratorSeat 验证归 Step 18）。
  - **能力标签（A1）**：
    - [component] Given capabilityTags 编辑，When 保存，Then 经 setCapabilityTags intent + 内置默认兜底。

### Polish

#### Step 18 — E2E S1–S13 + 既有测试扩展（M16）

- **目标**：全场景端到端 + 错误路径 + 隔离套件 + 状态机守卫；27 AC 全映射。
- **产出**：E2E 测试（S1–S13，**经 testkit `ProviderReplayHarness`/`DeterministicRuntime` + ndjson transcript fixtures 脚本化主持人/成员 LLM 工具调用，禁 live LLM**；看门狗 fake-clock）；既有 **7** 测试文件扩展；AC→测试 traceability。
- **成功标准**：
  - **scripted AC-13 断言（S1 用户消息=1）经确定性 fixture（非 live LLM）**；全部错误路径 S8–S13（fake-clock 看门狗 119/120s、禁言自动解除、依赖环拒绝、waiting 往返、2000 归档 + 导航）；隔离套件；非法状态转移拒绝 + 日志（AC-26）。
  - 全部 27 AC→≥1 测试或文档化手动核验；既有 **7** 测试文件全绿（server 5：handlers/moderator/roomLog/messageArchive/threadMemory；web 2：model/registry）。
- **子任务**：(1) S1–S7 happy path；(2) S8–S13 错误路径；(3) 隔离 + 状态机套件；(4) AC traceability；(5) 既有测试扩展。
- **Depends on**：Step 11–17（全套绿门禁）。**Parallel with**：无（Wave 9 独占；但场景编写可流水线：S1–S7 待 Step 11、S8–S13 待 Step 12 即可开工，见执行指令 MUST 11）。**Agent**：opus（E2E，Large，全 AC 覆盖 + 确定性机制）。**Wave**：9。
- **风险+缓解**：E2E 脆弱（Med）→ fake-clock + 确定性 id；覆盖漏（Med）→ AC 矩阵逐条核验。
- **体量**：Large。**覆盖**：M16；AC-01…27 全量。
- **Verification**：级别 **HIGH → Panel**（3 独立评审，均分 ≥4.0 且无单项均分 <3.0；旗舰全量验收，27 AC 可追溯+确定性机制+错误边界，漏一项即旗舰不成立）。阈值 4.0/5.0。定制 rubric（权重 Σ=1.0）：

  | 准则            | 权重 | 5/5 标准                                                                                            |
  | --------------- | ---- | --------------------------------------------------------------------------------------------------- |
  | 27 AC 可追溯    | 0.30 | 每 AC≥1 e2e 用例或书面手动验证，无孤儿；AC→step→test 三向矩阵闭合                                   |
  | 确定性机制      | 0.25 | testkit ProviderReplayHarness/DeterministicRuntime+ndjson，禁 live LLM；fake-clock 驱动计时；可重放 |
  | 错误路径+BVA    | 0.25 | S8–S13 全错误路径；所有数值边界 B-1/B/B+1 三点                                                      |
  | 既有+新增绿     | 0.10 | 既有 7 任务相关测试文件绿+新增 e2e 绿+typecheck/lint                                                |
  | 隔离+状态机套件 | 0.10 | 单向镜/跨任务无泄漏；非法转移拒绝+日志                                                              |

- **Test Strategy**（criticality：HIGH；Gates：0 OFF · 1 unit ON（既有回归）· 2 integration ON（既有）· 3 e2e ON（旗舰关键路径）· 4 OFF · 5 OFF · 6 OFF）：

  **Test Matrix**

  | Rationale         | Type             | Size         | Framework                                                   | Dependencies                            | Gate   |
  | ----------------- | ---------------- | ------------ | ----------------------------------------------------------- | --------------------------------------- | ------ |
  | S1–S7 happy 闭环  | e2e              | large        | vitest + testkit ProviderReplayHarness/DeterministicRuntime | ndjson transcript fixtures + fake-clock | 3 ON   |
  | S8–S13 error/边界 | e2e              | large        | vitest + testkit + Effect TestClock                         | 错误注入 fixtures                       | 3 ON   |
  | 隔离套件          | e2e              | large        | vitest + testkit                                            | 跨任务/跨房 fixtures                    | 3 ON   |
  | 状态机合法/非法   | e2e              | medium       | vitest + testkit                                            | 转移矩阵 fixture                        | 3 ON   |
  | 既有 7 文件回归   | unit/integration | small/medium | vitest                                                      | 既有 fixtures                           | 1/2 ON |

  **Rejected**：contract（同部署）、smoke（无探针）、property（场景有限，ndjson 重放+table-driven BVA 覆盖）。**Skipped**：live-LLM 随机性（why：不可重放；what：testkit ndjson 确定性转录替代，MUST6）。

  **Test Cases to Cover**（每 AC≥1，无孤儿；BVA 三点）
  - **AC-01 拆解卡**：[e2e] S1 拆解→≥2 proposed 子任务卡（roomId+agentKey）。
  - **AC-02 能力派活**：[e2e] 按 capabilityTags 派活+理由审计行。
  - **AC-03 隔离线程/worktree**：[e2e] 并发派活→distinct providerRef/worktreePath。
  - **AC-04 依赖排序**：[e2e] A done 才派 B；A 输出舀入 B prompt 可审计。
  - **AC-05 综合卡**：[e2e] 全终态→综合卡（逐子任务结论+署名+总结论）。
  - **AC-06 用户干预**：[e2e] reassign/add/cancel（running=cancel+新线程；proposed/approved=换 agentKey）。
  - **AC-07 轮1隔离**：[e2e] 轮1无同伴想法+「轮次1」标记。
  - **AC-08 轮2选中**：[e2e] 轮2仅主持人选中先前想法+署名+可审计舀入。
  - **AC-09 轮次闭环**：[e2e] 轮次小结+综合+steering「聚焦X/再来一轮」round+1。
  - **AC-10 MVP 驱动**：[e2e] ≥2 provider-instance-backed（claude+codex）headless 无 GUI；acp/cli-bridge/http→visible unsupported_transport。
  - **AC-11 署名卡**：[e2e] 署名气泡/活动/结果卡（名称/头像/provider）。
  - **AC-12 BYO**：[e2e] 免重启加入+mcp-seat 即时+provider-instance-backed 下轮可派+ACP phase-2 可见提示。
  - **AC-13 零传话**：[e2e] scripted S1 必需用户消息=1、协调作者均主持人/系统（BVA：=2 失败）。
  - **AC-14 粒度**：[e2e] 完整回复→1气泡（非逐token）/工具→活动卡/状态→状态卡/结果钉任务卡；原始token流不入房间。
  - **AC-15 线程导航**：[e2e] 任务卡点击→providerRef 线程视图全转录。
  - **AC-16 干净派活**：[e2e] scoped prompt 无跨任务泄漏。
  - **AC-17 单向镜**：[e2e] 房间消息不自动追加进在跑 agent 上下文；唯一入站=主持人舀入。
  - **AC-18 看门狗**：[e2e] 120s 无协调进展→兜底卡 retry/swap/takeover，在跑成员不受影响（BVA 119/120/121s+failed 立即）。
  - **AC-19 有界重试**：[e2e] ≤2 重试（共3）→换能力→升级用户，无无限重试（BVA 第4次拒）。
  - **AC-20 禁言**：[e2e] 10min 新镜像折叠一条已禁言卡+不派新活+可见+自动解禁（BVA 9:59/10:00/10:01）。
  - **AC-21 归档**：[e2e] 2000行归档+时间线可浏览+归档可回查+导航完好（BVA 1999/2000/2001）。
  - **AC-22 死锁**：[e2e] 依赖环派活前检测+重排/断环/问用户，无静默永久blocked（BVA 自环/2环/3环拒，DAG过）。
  - **AC-23 waiting_approval**：[e2e] pendingApproval/hasPendingQuestion→waiting_approval 卡→响应回 running。
  - **AC-24 直聊自动**：[e2e] 直聊自动派活无@。
  - **AC-25 群聊触发**：[e2e] 仅@/派活创建任务/线程，闲聊不创建。
  - **AC-26 状态机**：[e2e] 仅合法转移；running 需 providerRef、done/failed 需 resultRef；非法拒绝+日志。
  - **AC-27 两层 UX**：[e2e] 独立线程/worktree 标签+舀入可见+exact 文案+绝不渲染完整上下文。
  - **跨切套件**：
    - [e2e] 隔离套件：跨任务/跨房无泄漏，子线程无 HQ 凭证（R6）。
    - [e2e] 确定性：同 ndjson 重放两次结果一致（禁 live LLM）。
    - [unit/integration] 既有 7 任务相关测试文件全绿+typecheck/lint。

#### Step 19 — 文案/文档/phase-2 草稿/DoD 审计

- **目标**：两层 UX 文案定稿、phase-2 跟进任务草稿、DoD 清单审计。
- **产出**：phase-2 草稿任务（自定义 ACP 无头 via AcpRegistrySessions，恢复 AC-10/12 原口径）；D1=B 差量文档；NC 确认跟踪；DoD 清单。
- **成功标准**：
  - phase-2 草稿含 AcpRegistrySessions headless 路径 + 恢复原 AC 口径；D1=B fallback 差量记录；NC1–NC3 确认状态跟踪；DoD 全项核验。
- **子任务**：(1) phase-2 草稿；(2) D1=B 差量文档；(3) NC 跟踪；(4) DoD 审计。
- **Depends on**：Step 18（**仅 DoD 审计硬依赖**；phase-2 草稿/D1=B 差量/NC 跟踪无代码前置，可提前编写）。**Parallel with**：Step 18（**仅草稿部分**可重叠 Wave 9；DoD 审计须待 18 全套绿，**G4 修复**）。**Agent**：haiku（文案/文档/DoD 审计，琐碎落盘）。**Wave**：10（完成门禁；草稿可提前）。
- **风险+缓解**：phase-2 承诺遗忘（Low）→ 草稿任务落盘 + Notes 引用。
- **体量**：Small。**覆盖**：Notes phase-2；DoD。
- **Verification**：级别 **LOW → None**（Gate 0 SkipAll：纯文档草稿+DoD 审计，无运行逻辑/无测试对象；机械清单核对，不设 rubric/评审）。核对清单：
  - [ ] phase-2 草稿含 custom ACP headless 路径 `apps/server/src/provider/Drivers/AcpRegistrySessions.ts` + AC-10/12 原始范围恢复说明。
  - [ ] D1=B 回退 delta 文档（web 直写回退路径与 D1=A 的差异）成文。
  - [ ] NC1（拆解卡后自动 approve）/NC2（每轮新隔离上下文含自身先前想法）/NC3（看门狗 120s 可配置+driver 失败立即）跟踪项落盘。
  - [ ] DoD 审计：14 项逐条核对，verification 记录（19 步/41 评审）汇总入档。
- **Test Strategy**：不适用（Gate 0 SkipAll——文档草稿，无逻辑/无边界/无 UI；测试对象为前 18 步产物，已在各自 Test Strategy 与 Step 18 全量 e2e 覆盖）。

### Implementation Summary

| #   | Step                                       | Phase        | Size | Wave | Agent  | Depends           | Parallel with                    | Components   | AC                |
| --- | ------------------------------------------ | ------------ | ---- | ---- | ------ | ----------------- | -------------------------------- | ------------ | ----------------- |
| 1   | 基线验证与决策锁定                         | Setup        | S    | 1    | haiku  | —                 | —                                | 全部前置     | 口径闭环          |
| 2   | 契约扩展+helper 上移+seatThreadId optional | Foundational | M    | 2    | sonnet | 1                 | —                                | M1/M10       | 26 基础           |
| 3   | 单一锁写+attempt 持久化                    | Foundational | M    | 3    | opus   | 2                 | 7                                | C3/M2        | 19/26             |
| 4   | 服务端 HQ 写 RPC                           | Foundational | M    | 4    | opus   | 3                 | 6/8                              | KD7-A/R1/R11 | 17/26             |
| 5   | Web 写收口                                 | Foundational | L    | 5    | opus   | 4                 | 9                                | M8/M10/R1    | 17/26             |
| 6   | Presence 投影                              | Foundational | S    | 4    | sonnet | 3                 | 4/5/7                            | M2/R5        | 18 间接           |
| 7   | 能力解析                                   | Server Orch  | M    | 3    | sonnet | 2                 | 3/4/5/6                          | C5/C10       | 02/10             |
| 8   | 无头派活生命周期                           | Server Orch  | L    | 4    | opus   | 3,7               | 4/6                              | C4/C9/M5     | 01/02/03/16/17    |
| 9   | MCP 工具扩展（9a 工具面/9b reassign）      | Server Orch  | L    | 5    | opus   | 3,8               | 5                                | M2/M3        | 01/04/06/19/20/22 |
| 10  | 单向镜像桥                                 | Server Orch  | L    | 6    | opus   | 3,4,5             | 17                               | C1/C7/M6     | 11/14/16/17/20/21 |
| 11  | 主持人 reactor 触发+综合+seat bootstrap    | Server Orch  | L    | 7    | opus   | 8,9,10            | 15                               | C2/C8        | 05/09/13/24/25    |
| 12  | 看门狗+兜底+有界恢复                       | Server Orch  | M    | 8    | opus   | 11,3              | 13/14/16                         | M4           | 18/19             |
| 13  | 集思广益 scoop+预算第 3 工具               | Server Orch  | M    | 8    | opus   | 9,11              | 12/14/16                         | C6/C11       | 04/07/08/09/17    |
| 14  | Web 触发/steering/动作                     | Web UX       | M    | 8    | sonnet | 5,11              | 12/13/16；15（chat.ts 序 15→14） | M8           | 06/09/15/23/24/25 |
| 15  | Web 卡片/署名/合并                         | Web UX       | L    | 7    | opus   | 2,10              | 11；14（chat.ts 序 15→14）       | M9–M12/M15   | 11/14/20/21       |
| 16  | Web 详情树+两层 UX                         | Web UX       | M    | 8    | sonnet | 15                | 12/13/14                         | M13          | 06/15/19/21/27    |
| 17  | Web 设置+主持人 seat 反映                  | Web UX       | M    | 6    | sonnet | 5,7               | 10                               | M14          | 10/12/18          |
| 18  | E2E S1–S13+测试扩展                        | Polish       | L    | 9    | opus   | 11–17             | —（场景可流水线）                | M16          | 01…27             |
| 19  | 文案/文档/phase-2/DoD                      | Polish       | S    | 10   | haiku  | 18（仅 DoD 审计） | 18（仅草稿）                     | Notes        | DoD               |

> **写作用域串行合并序**（即便波次允许时间重叠，同文件须按序合并）：handlers.ts `3→6→9→13`；HqModeratorReactor.ts `11→12→13`；server.ts 接线区 `10→11`；chat.ts `15→14`；HqRegistrySettings.tsx `5→17`；tools.ts `6→9→13`（G3 补）；McpHttpServer.ts layerHqToolkit `8→13`（G3 补）。**关键路径深度 10 波，峰值宽度 4（Wave 8：12/13/14/16）**。

### Verification Summary

**评审协议**（QA，design-testing-strategy 门控）：

- **HIGH → Panel**：3 名独立评审，按定制 rubric（权重 Σ=1.0）打分，**均分 ≥4.0/5.0 且无单项均分 <3.0** 方过；任一不达标→返工重评。
- **MEDIUM → Single**：1 名评审，rubric 加权 **≥4.0/5.0** 方过。
- **LOW → None**：Gate 0 SkipAll（纯文档/基线，无运行逻辑），机械清单核对，不设 rubric/评审。
- 每步 Test Strategy 经 Gates 0–6 判定：Contract（同仓同部署）/Smoke（无部署探针）/Property-based（有限域，table-driven+fixture 覆盖，避免新增 fast-check 依赖）一律 OFF/deliberate-skip；Unit/Integration/Component/E2E 按边界与关键度开启。Test Cases to Cover 按 AC 分组，每条 AC ≥1 用例，数值边界取 B-1/B/B+1 三点（BVA），无孤儿 AC。

| #   | Step                               | Level  | Mode   | Rubric Σ | Threshold | Test Strategy                             | AC                |
| --- | ---------------------------------- | ------ | ------ | -------- | --------- | ----------------------------------------- | ----------------- |
| 1   | 基线验证与决策锁定                 | LOW    | None   | —        | 清单      | Gate 0（基线 7 文件绿+锚点核对）          | 口径闭环          |
| 2   | 契约扩展+helper 上移+seat optional | HIGH   | Panel  | 1.0      | 4.0       | unit（decode/旧行 fixture）               | 26 基础           |
| 3   | 单一锁写+attempt 持久化            | HIGH   | Panel  | 1.0      | 4.0       | unit+integration（C3×settings）           | 19/26             |
| 4   | 服务端 HQ 写 RPC                   | HIGH   | Panel  | 1.0      | 4.0       | unit+integration（并发/R11）              | 17/26             |
| 5   | Web 写收口                         | HIGH   | Panel  | 1.0      | 4.0       | unit+component（browser）                 | 17/26             |
| 6   | Presence 投影                      | MEDIUM | Single | 1.0      | 4.0       | unit+integration（投影）                  | 18 间接           |
| 7   | 能力解析                           | MEDIUM | Single | 1.0      | 4.0       | unit（fallback/错误码）                   | 02/10             |
| 8   | 无头派活生命周期                   | HIGH   | Panel  | 1.0      | 4.0       | unit+integration（testkit）               | 01/02/03/16/17    |
| 9   | MCP 工具扩展（9a/9b）              | HIGH   | Panel  | 1.0      | 4.0       | unit+integration（守卫/reassign）         | 01/04/06/19/20/22 |
| 10  | 单向镜像桥                         | HIGH   | Panel  | 1.0      | 4.0       | unit+integration（KD2/隔离）              | 11/14/16/17/20/21 |
| 11  | 主持人 reactor+seat bootstrap      | HIGH   | Panel  | 1.0      | 4.0       | unit+integration（testkit scripted）      | 05/09/13/24/25    |
| 12  | 看门狗+兜底+有界恢复               | HIGH   | Panel  | 1.0      | 4.0       | unit+integration（TestClock）             | 18/19             |
| 13  | 集思广益 scoop+第 3 工具           | HIGH   | Panel  | 1.0      | 4.0       | unit+integration（边界/审计）             | 04/07/08/09/17    |
| 14  | Web 触发/steering/动作             | MEDIUM | Single | 1.0      | 4.0       | unit+component（browser）                 | 06/09/15/23/24/25 |
| 15  | Web 卡片/署名/合并                 | HIGH   | Panel  | 1.0      | 4.0       | unit+component（dedupe/卡种）             | 11/14/20/21       |
| 16  | Web 详情树+两层 UX                 | MEDIUM | Single | 1.0      | 4.0       | unit+component（browser）                 | 06/15/19/21/27    |
| 17  | Web 设置+seat 反映（fixture）      | MEDIUM | Single | 1.0      | 4.0       | unit+component（fixture seat）            | 10/12/18          |
| 18  | E2E S1–S13+测试扩展                | HIGH   | Panel  | 1.0      | 4.0       | e2e（testkit+ndjson+fake-clock）+既有回归 | 01…27             |
| 19  | 文案/文档/phase-2/DoD              | LOW    | None   | —        | 清单      | Gate 0（DoD 审计）                        | DoD               |

**合计**：**19 步全部验证**；**41 次评审**（Panel 12 步×3=36 + Single 5 步×1=5 + None 2 步×0=0）。HIGH→Panel：2/3/4/5/8/9/10/11/12/13/15/18（12）；MEDIUM→Single：6/7/14/16/17（5）；LOW→None：1/19（2）。

**AC 覆盖闭合**：27 条 AC 均 ≥1 用例——Step 18 全量 e2e 逐条覆盖（01…27），各实现步 Test Strategy 按 AC 分组覆盖其子集，数值边界（看门狗 119/120/121s、禁言 9:59/10:00/10:01、归档 1999/2000/2001、重试 1/2/3 第 4 拒、舀入 4/5/6 行+maxChars、工具 2/3 第 4 拒、轮次 N-1/N/N+1、AC-13 用户消息=1 vs 2）均取 BVA 三点；无孤儿 AC。

### Definition of Done

1. 全部 27 AC 通过 + traceability（每条→≥1 测试或文档化手动核验）。
2. AC-13：scripted S1 用户消息=1（不当信使），经 testkit ProviderReplayHarness/DeterministicRuntime + ndjson fixture（禁 live LLM）。
3. 单一锁写路径 + web 零整份 registry commit + R1 并发测试无丢行。
4. 单向镜像 + 隔离测试（房间消息不自动进 agent 上下文，唯一入站=主持人受控舀入）。
5. 有界自治：确定性 id + 轮次上限 + 重试≤2 + 限速 + 看门狗兜底（fake-clock 119/120s）。
6. 新增工具≤3（task_create/dispatch/scoop）+ AgentContextBudget 测试绿（Step 9 覆盖 2 工具、Step 13 纳入第 3 工具 scoop）。
7. 既有 **7**（server 5：handlers/moderator/roomLog/messageArchive/threadMemory；web 2：model/registry）+ 新增测试文件全绿 + typecheck/lint 通过。
8. 两层 UX 文案 + 「独立线程/worktree」标注 + scoped-context 一勺可见 + 无整段上下文渲染（AC-27）。
9. 2000 条归档检索 + 导航可用（AC-21）。
10. phase-2 草稿任务落盘（自定义 ACP 无头）+ NC1–NC3 确认跟踪。
11. 全程无 agent GUI 启动（NFR2）。
12. 主持人独立 seat 自动 bootstrap（ensureModeratorSeat）+ 生命周期（懒 provisioning/换人/重建/幂等）+ moderator-scoped 凭证隔离测试绿（gap 1）。
13. 写路径切换 rollout 守卫（version-skew 拒绝 stale 整份 commit + 在途任务迁移测试）+ R1 事后回滚程序文档化（D1=B fallback 可加性）（gap 5）。
14. 每步 Verification 评审记录在案（HIGH→Panel 均分 ≥4.0、MEDIUM→Single ≥4.0、LOW→None 机械清单），汇入 Verification Summary 表；各步 Test Strategy 的 Test Cases to Cover 全部执行且每条 AC ≥1 用例（含 BVA 边界），无孤儿 AC（QA）。

## Notes

- 神似 Orca（多 agent/无头驱动/worktree 隔离/统一界面）；Binturong 差异 = 通讯录/群聊隐喻（联系人+房间+主持人+持久消息流）+ 与 coding 工作区同一个 app + **异构 agent 协作是用户的热爱与旗舰定位**。
- 现有契约已留位：`HqTaskSetting.providerRef`/`branch`/`worktreePath`/`resultRef`、`HqContextSetting`（执行实例）；注释「实例内部通话不进房间时间线，除非提升为成员」。
- 关联：t5/t6（房间消息日志+主持人，已落地 568991e887）、t11（Mac 联动席位绑机器）、t19（双模式选择，coding 辅助）、t20（coding 模式吸收 Orca，R1 状态总览辅助快赢）。
- 设计经 brainstorm 逐节确认（用户均批准）：定位(协作旗舰)→编排者(主持人大脑+系统 plumbing)→第1节(角色+不当信使闭环)→第2节(拆解逐个击破+集思广益+主持人中介)→第3节(UI+错误+测试)；异构一等公民为用户热爱（m06921）。
- 排序更新：协作旗舰先设计透（本任务）；coding R1 状态总览作辅助快赢并行/稍后；t12 DSH 首探小 bug 顺手修。
- **Phase-2 跟进任务（本任务的显式承诺，非静默缩水）**：自定义 ACP（`acp|cli-bridge|http` transport）无头派活，经 `apps/server/src/provider/Drivers/AcpRegistrySessions.ts` 补 headless 线程创建路径，恢复 AC-10/AC-12 原始全口径（含自定义 ACP 混群无头 + bring-your-own 无头分派）。D1 若改判 B，按 KD7 fallback 差量替换 Step 4/5。NC1–NC3 默认假设待用户确认，若变更同步对应 AC。`t3_hq_threads` 全景视图 seat 门禁（Step 4c 评审 should-fix，用户决定归入 Step 9 / phase-2：补门禁或显式豁免，与派活子线程排除 HQ toolkit 一并处理）。

## 用户决策记录（2026-12-08，实施前已定）

- **执行模型**：实现/评审子代理用 `mimo-v2.6pro`（provider：Xiaomi MiMo token plan（China））。若某步需要用户批复而未及时批复 → 停下等待，不自行推进。
- **主持人（moderator）大脑**：临时使用 `K3.1-pro`（provider：kimi）。实施 Step 11 前必须先确认它在 Binturong 中对应的 provider 实例与准确模型 id。
- **Playwright**：批准安装 chromium（走 npmmirror），用于 Step 5 / Step 18 的浏览器测试。
- **派活白名单**：4 个内置 agent（dsh / claude / opencode / codex）全部放开。
- **自治边界**：重试上限 2、看门狗 120s、刷屏静音 10 分钟、每房间 2000 条归档 —— 本轮**先写死为常量**（用户决定），后续再抬成配置；归档目录 `~/.binturong/hq-archive/`。
- **Step 5 降级选择**：补齐 delivery/context 两类 intent，不保留整份 commit 通道。
- **Step 4b 接线**：允许修改 CLI 运行时（`binCli.ts` 的 layerCliRuntime + 6 个 CLI 测试层）以补齐 `ThreadCommandExecutor` 依赖；纯补依赖，不改 CLI 行为。共享锁必须在组合根部只建一次，并拆掉 `layerHqToolkit` 里的私有实例。
- **低优先尾巴**：4 项（归档损坏行永久卡住归档、attempt 不回写链下限、Step 9 done/failed 缺 resultRef 守卫、缺 `hqAgentHasSeat` helper）并入 Step 9 / Step 18。
- **t20（coding 模式 R1 状态总览）**：旗舰收尾之后再做。
- **提交规则**：每个 commit 前必须先问用户。
