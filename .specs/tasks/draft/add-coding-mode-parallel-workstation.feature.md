# Add coding-mode parallel-workstation features (absorb Orca strengths)

## Initial User Prompt

> 可以，并且进入到待办里面

（承接双模式决策 t19：默认多线程 coding 模式应吸收 Orca 让「开一堆并行 session」用户爽的能力；与 t18 chat-group 指挥台分开排期。Orca 调研结论见工作台 n15。）

### Requirements

- 背景：用户观察同事/自己的习惯=一下开好几个对话就干活、遇到新的直接单开 new session。Orca 调研（n15）确认这群人贴的是「worktree 工位 + 状态一眼可见」模型，不是聊天房间。coding 模式（默认）要把这些做强；chat-group 模式（t18）保持 opt-in。
- R1 状态总览 + Needs You（**先行交付，形态已确认：状态符+计数+扁平分组列表**）：
  - 可行性已确认：编排层线程状态模型 packages/contracts/src/orchestratorMcp.ts:244-252 已带 hasPendingQuestion（问题挡着 child）+ pendingApproval（最老待审批，含 kind/runId）+ run 状态（idle/running/completed/failed…）。**Needs You = hasPendingQuestion || pendingApproval≠null**，provider driver 已在发这些信号 → R1 主要是聚合现有状态+呈现，不新造检测。
  - 状态映射（对齐 Orca 状态符）：needs-you=有问题/待审批（琥珀?）｜working=run running（转圈）｜done=completed（绿）｜blocked/failed=failed/interrupted（红）｜idle（灰）。
  - 数据流：服务端已发布线程/run 状态；加一个聚合订阅，返回所有活跃线程 {threadId,title,agent,worktree,state,needsYou,lastActivity}（跨环境）；web 订阅渲染。
  - UI（MVP）：① 侧栏 thread 行加状态符 + 顶部「Needs You」计数徽章；② 扁平总览列表按 Needs You/Working/Done/Idle 分组，点条目跳进对应 thread。**不做** Orca 式完整 kanban（其已转实验）。
  - 测试：状态映射单测（pendingApproval/question→needs-you；run status→符）、跨环境聚合、总览点击导航。
- R2–R5（**后置**，R1 落地后再排）：worktree-first 任务卡 / 一键新任务 / 全自主启动+restart chip / diff 评论回传。
- R2 worktree-first 任务卡：coding 模式以「任务/worktree 卡」组织（不只 thread 列表），每卡显示 agent + 内联状态符 + 最近活动/最后一条消息预览；点卡打开对应 thread。每任务独立 worktree/branch（与 t18 隔离原则同源）。
- R3 一键新任务：new task/session 永远一键，默认 agent 预选，任务名可选（空则自动命名）；自动建隔离 worktree + thread。对标 Orca「+ 建 worktree → 默认 agent → 5 分钟起 3 个」。
- R4 全自主启动默认 + restart chip：默认以全自主权限启动 agent（worktree 即沙箱，不逐工具审批打断 flow；可在 Settings→Agents 改启动参数）；agent 退出/崩溃显示 Restart chip，一键同 cwd 同 agent 重启。
- R5 diff 评论回传：Diff 行内评论可回传给 agent 让它按意见接着改（人审 agent 改闭环）。
- 模式门控：以上活在 coding 模式（默认）；chat-group 模式（t18 房间/指挥台）独立。new session 不被房间隐喻挡路。
- 非目标：不强制房间隐喻；不把 HQ 做成默认入口；不逐 token 流式总览（状态级即可）。
- 来源：orca.dev/docs/model/agents-sessions、orca.dev/docs、developer.aliyun.com/article/1788422（Orca vs T3 Code）、github.com/stablyai/orca。

## Description

（待 /plan-task 细化：状态检测机制、总览面与任务卡组件、新任务流、启动参数与 restart、diff 评论回传通道；与 t19 模式选择 UI 协同。）
