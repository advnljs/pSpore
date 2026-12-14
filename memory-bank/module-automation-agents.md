# Module: Automation and Agents

## 定时任务的执行会话与可选预算（0.1.82）

- `runSessionId(run)`（`src/automation/run-session.ts`）：有 `jobId` 的 agent 运行得到 `session-run-<runId>`（非法字符时用 sha256 前 32 位），scheduler 在 `running` 转换时写入 `RunRecord.sessionId`，通知 `source.sessionId` 随之带出，桌面通知点击打开该会话。
- `AgentApplication.executeAgentRun`：无会话 id（BOOT、命令）走 `#executeTemporaryRun`（原 `run:` 临时会话）。定时运行走 `#executeScheduledRun`：会话锁内只做建会话（`#openScheduledSession`：任务授权 + 目录 `scheduled` + attach）与发起 prompt；锁外 `waitForIdle`，用户可在运行中查看、回复或删除。结束后 `#releaseScheduledSession`：若用户消息仍在运行则等待；然后释放运行时、保留可见内容为 `dormant` 视图并注销任务根。无目录记录（不持久化的运行时）则直接关闭。
- 保留策略 `#pruneScheduledSessions`：`SCHEDULED_SESSIONS_PER_JOB` 20、`SCHEDULED_SESSIONS_TOTAL` 100；置顶、`scheduled.replied` 或运行中的不删；`session.prompt` 的 `catalog.touch({prompt})` 设置 `replied`。
- `run-budget.ts`：只保留 agent 任务 token 下限 `MIN_AGENT_JOB_TOKENS` 与 `describeAgentJobBudgetRules()`（schedule 工具说明与写入报错共用）。`budget` 可选；写入低于下限报错；`loadAll` 以 `stored: true` 读旧文件，低于下限时视为未设置并经 `onNotice` → Daemon `onWarning` 报告，不进入 degraded。
- 计量口径：`usage.input`/`output` 累计整次运行的所有模型请求；`input` 不含缓存读取。

## 会话按需载入（0.1.82）

- `SessionCatalog` 不再限制条数（旧版超过 1000 条解析即失败，Daemon 无法启动）。
- `restoreRootSessions`：按 `updatedAt` 排序，恢复置顶 + `RESTORED_ROOT_SESSIONS`（50）；其余至多凑满 `LISTED_ROOT_SESSIONS`（1000）发布为 `dormant: true` 视图（无消息，`firstUserText` 取 prompt 来源标题），存于 `#dormant`。
- `session.open` 载入未载入会话；`session.prompt` 经 `#ensureRootSession` 也会载入。重命名、置顶、上下文窗口用 `#assertSavedRootSession` + `#publishRootSession`，无需载入；删除未载入会话会发布 `session.closed`。`#unlistOldestDormant` 在新建后让列表不超过上限（只移出列表，不删除）。
- 客户端：桌面 `openSelectedDormantSession` 每个（实例, 会话）只请求一次，失败显示通知，重新选择可重试；未载入且无消息时显示“正在载入这段对话…”。TUI `/select` 对未载入会话发 `session.open`。

## 根会话免审批派发与会话级上下文窗口（0.1.77）

- `PolicyEngine.#classify` 的 `agent_spawn`：请求没有 `jobId`/`runId` 且 `agentPath` 长度 ≤ 1（用户正在使用的根会话）时 `riskReasons` 为空，`ask_risky` 下直接允许；子任务（`agentPath` 含父级）、定时任务和运行仍带风险原因而请求审批。`agent.spawn` 仍属于 `MUTATING_CAPABILITIES`，所以 `ask_all` 仍询问，显式规则与 `deny` 优先。测试：`test/unit/host-policy-interfaces.test.ts`、`test/integration/agent-fork.test.ts`（不再出现 spawn 审批）。
- `agent_spawn` 工具加 `promptSnippet` 和两条 `promptGuidelines`：可独立并行的部分逐个派出并继续手头工作；小的、顺序的或紧耦合的工作留在本会话，结果稍后以消息到达，不空等。
- `AgentManager.rootIdForSession(sessionId)`：子任务会话所属的根 id，其他会话返回 undefined；Daemon 用它让子任务沿用根会话的上下文窗口上限。

## 2026-12-08 子任务独立会话与结果回送（0.1.76）

- `AgentRecord.origin`：`agent.spawn` 命令写 `user`，`agent_spawn` 工具写 `agent`，旧记录缺省按 `agent`。`#finish` 只在 `origin !== "user"` 时把结果发回父会话。
- 回送消息由 `src/agents/child-result.ts` 的 `childResultMessage` 生成：`<child-task-result id="…" status="…">\n{json}\n</child-task-result>`，总长不超过 `MAX_AGENT_MESSAGE_CHARS`（8 000），超长时只缩短 summary 并注明可用 `agent_join` 取全文。`parseChildResultMessage` 只认开头标签，供桌面和 TUI 识别。
- `AgentRecord.parentMessageCount` 取自 `SessionForkPoint.messageCount`，标出派发时父会话的消息数。
- Pi 适配器在复制出的对话后追加 `custom` 条目 `pspore.fork`；`#branchEntries` 跳过最后一个标记之前的条目，子会话的 `branch()`、`messageCount`、`transcript()` 只含自己的消息，模型 context 不变。
- `AgentApplication.closeAgentSession` 关闭子任务 runtime 时发布 `retired: true` 的只读 `session.snapshot`（运行中的压缩丢弃，状态 idle，失败保持 failed，队列清空），不再发 `session.closed`；`agent.deleted` 才删除该视图。


## 2026-12-08 Fork 式子任务

`AgentManager.spawn` 用 `AgentSessionHost.agentForkPoint` 记下父会话当时的末端条目，排队等待的子任务也从这个位置开始。`#run` 把它传给 `createAgentSession`；`AgentApplication` 只在父会话仍挂在内存时转交 `forkFrom`，`PiRuntimeAdapter.create` 据此把父会话到该条目的路径写成新的 JSONL（去掉 label、重新串联，header 的 `parentSession` 指向父文件），尚未答复的工具调用补占位 `toolResult`，再用 `SessionManager.open` 打开。

运行时报告 `forkedFrom` 后，子任务的首条消息说明它是 fork 出来的子任务、不是父 agent，写出目标，并要求直接完成、不再转派同一目标、遇阻即报告。无法 fork 时保留原任务消息。Pi 的 `getSessionStats` 会累计复制来的消息用量，所以 `#run` 以打开会话时的用量和消息数为基线：预算计数、`result.usage` 和摘要只取子任务自己的部分。会话视图里的累计用量仍包括继承部分。


## 单独删除已结束子任务

桌面通过受校验的 `agent.delete` 命令指定子任务 ID。AgentManager 拒绝删除正在运行或排队的目标；仍有活动后代时，等其结束后再删除。应用只处理本次运行时已确认归属的会话文件，保留父会话已接收的结果、兄弟任务及共享工作区产物。根会话的子任务预算按已生成数量累计。新的根会话有自己的预算。

显式删除通过已有的 `session.closed` 帧附加 `deletedAgentId` 通知其他客户端，同版本桌面即时移除对应子项。没有这个标识的普通结束仍可在列表看到任务结果。旧版桌面可在下次刷新权威快照时取得最新列表。

## 2026-12-04 Windows PowerShell 作业源文件

`decodeJobSource` 供 CLI 和 Daemon 作业目录共用，识别 Windows PowerShell 5.1 写出的带 BOM UTF-8 和 UTF-16。源 SHA-256 仍按磁盘的原始字节计算。后台启动时逐份报告无法加载的作业并标记 `degraded`，有效作业继续调度，损坏文件留在原路径。

CLI 和 Agent 的计划任务写入共用 Scheduler。写入持久化并完成 cron 热重载后，Daemon 通知客户端重新读取任务列表。

## 模块职责

把 user/BOOT/cron/recovery/plugin 输入规范化为 bounded trigger/run；管理 cron ledger、misfire/concurrency；管理 subagent tree、mailbox、预算、权限继承与双工消息。

## 入口文件

当前入口：`src/automation/`与 `src/agents/`。

## 关键文件

- `src/automation/cron-adapter.ts`：标准五字段 cron、IANA timezone 与 Croner 边界。
- `src/automation/job-store.ts`：严格 job decoder 与 canonical cwd。
- `src/automation/run-ledger.ts`：monthly JSONL、slot claim、状态转换与恢复。
- `src/automation/scheduler.ts`：misfire、concurrency、timeout、cancel 与 trigger。
- `src/automation/daemon-run-executor.ts`：agent/command run 执行与统一 policy gate。
- `src/automation/automation-tools.ts`：bundled `schedule` list/put tool。
- `src/notifications/`：durable notify tool、run delivery 与 protocol state。
- `src/agents/agent-manager.ts`：agent tree、并发队列、独立 session、mailbox、budget、workspace/permission ceiling 与 cascade cancel。
- `src/agents/agent-tools.ts`：bundled `agent_spawn/send/join/cancel` tools。
- `src/agents/types.ts`：agent/message/result 领域契约。
- 契约测试：`test/unit/cron-job-store.test.ts`、`test/unit/run-ledger.test.ts`、`test/integration/scheduler.test.ts`、`test/integration/agent-manager.test.ts`、`test/integration/daemon.test.ts`。

## 对外接口

- `JobDefinition`、`RunTriggerSpec`、`RunRecord`、`RunBudget`
- UDS/CLI/TUI：jobs/runs list、manual run、cancel；agent list/spawn/send/join/cancel/select
- schedule source-hash atomic put/runtime reload；durable notifications list/delivery
- `agent_spawn`、`agent_send`、`agent_join`、`agent_cancel`
- Job/run state 与 delivery events

## 内部依赖

Kernel、Pi runtime port、policy、storage、notification/gateway、clock。

## 外部依赖

精确锁定 `croner@10.0.1`；subagent 复用同进程独立 Pi sessions。

## 注意事项

- 所有主动 run 必须有限 objective、deadline、turn/token/cost/child budget。
- BOOT 在 ready 后运行，不阻塞 Gateway。
- cron 只去重 schedule slot，不保证任意外部副作用 exactly-once。
- `forbid/replace/allow` 仍受全局 run concurrency；timeout/budget/cancel 都进入明确终态。
- 启动时 running run 标记 `unknown`；queued run 可重新入队；损坏 JSONL 尾行先复制 recovery artifact 再截断。
- `job` scope approval 持久化到 `state/approvals/job-grants.json`，但显式 deny 仍优先。
- `schedule put` 先比较当前 source SHA-256，再原子替换并热重载 cron；外部编辑导致 hash 变化时返回 conflict。
- terminal run 按 delivery 生成 durable notification；`none` 不投递，投递失败不改写 run 事实状态。
- child policy/budget 只能收窄，不能超过 parent/root。
- `shared-read` child 通过 parent capability ceiling 禁止写、Shell、网络与外部副作用，不受全局 `allow_all` 放大。
- mailbox 按 recipient 串行 drain，避免并发 completion 重复投递；child 全 transcript 不注入 parent。
- parent cancel 默认级联，模型不能自行 detach。

## 常见修改点

misfire/concurrency、run recovery、BOOT policy、agent depth/concurrency、mailbox priority、child result schema、workspace mode。
