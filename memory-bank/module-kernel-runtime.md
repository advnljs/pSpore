# Module: Kernel Runtime

## 2026-12-30 多条直接发送

`src/pi/pi-runtime-adapter.ts` 构造 Pi 服务时用 `applyOverrides` 令同一次轮询取出全部待发 steer，保留每条 user 消息。首条命令由回复的 `correlationId` 关联，其余由 `payload.relatedPromptIds` 关联。普通消息仍用 Pi 的 follow-up 队列，默认逐条取出。通过桌面「直接发送消息」或 TUI `/send-now N` 提前的消息按进入 steer 的顺序参与同一轮。

## 2026-12-17 旧记录中的不完整工具调用

`toRuntimeMessage` 对历史分支、分页、快照和实时完成事件使用相同的展示规则。只有 ID 和名称都含有效文字的工具调用才生成卡片。结果中空白的关联字段单独省略，保留正文、错误标志和有效字段。不会猜测工具对应关系、重放工具或重写原始消息。

## LLM 失败重试（2026-12-11）

`src/pi/model-retry.ts` 包装 Pi 的模型流，以原模型、输入和工具上下文重发错误请求。两次尝试间可由原始取消信号立即中断。运行时通过 `retry.started`、`retry.completed` 与会话的 `modelRetry` 快照发布进度和结果。耗尽时，回合失败事件关联原命令；已排队的新消息可以继续。上下文溢出交给 Pi 现有压缩逻辑。

## 2026-12-10　同一用户命令反复压缩和重读

`src/pi/read-stall.ts` 在内存中记录有限的已确认只读结果摘要。普通文件读取复用文件摘要及页范围，列表、检索、文档和会话回查核对请求目标、范围、分页与返回值。仅在已确认的同一用户命令跨多个成功压缩周期反复重读、没有新结果时提示一次恢复。再没有进展时通过现有错误事件和独立的 `runtime` 转录项停止，保存的工作不会被重放。新资料、不同目标、可能有效的其他操作和新命令重新计数。没有权限或已有清除时不建议回查，不能从运行时说明推断新的用户授权。

## 2026-12-10　正在执行的用户请求在自动压缩中的位置

Pi 将直接用户输入存入转录后，适配器关联本次命令和实际用户条目的 ID。自动压缩时按当前分支和命令验证该条目，并复核内容、权限、清除记录及后来的人工更改。若原条目未保留，先发历史状态，再恢复有来源标记的原文，接下来保留当前工作已经产生的工具调用及回执。已保留的不重复提供，新的直接请求不继承旧标记，原有大段原文回查预算不变。普通请求不增加工具定义或持久文件。

## 2026-12-10　里程碑变长时保留仍可复用的事实

活动适配器记录本次进展写入的前一修订和操作种类。只有已确认的单纯里程碑替换才可缩短发送给模型的事实尾部，同时保留仍可见、来源没有变化的段落。只有本轮确认追加且里程碑正文相同，才可引用先前的完整里程碑。真正的撤回、清空、手改、权限变化和读错沿用原失效规则。没有新的永久档案，磁盘和常驻上下文的上限都保持原值。


## 2026-12-10　会话中当前请求的优先级

Pi 向工作模型发送的历史状态、笔记及经过验证的原文可能使用相同的协议角色。运行时在现有记忆说明中区分这几种来源，并在已恢复的本轮用户原文和进展标题中标注用途。派生的工作状态不能建立新权限、用户决定或额外批准条件。原始用户来源、当前授权、消息顺序及成对的工具记录继续沿用已有校验。实模是否能在多次压缩后的自然任务中稳定遵循这一关系，独立记录在 overall-progress.md。


## 2026-12-10　用户请求受理与后台中断

普通直接输入在 Pi 将对应用户条目写入会话 JSONL 后才确认受理。压缩前等待、引导和跟进排队存在一段已受理但尚未进入 Pi 转录的时间。该时间段通过会话自己的 `.interrupted-requests.json` 保存有界收件记录，正式用户条目带同一个随机标识；相同文字的不同命令可以分别撤回。记录的存在、工具的开始和实际执行成功代表三种不同的状态。开启会话不会调度这些记录。

收件记录通过 `src/sessions/interrupted-requests.ts` 与 `SessionWorkingMemory` 读取和修改。按会话、分支、真实转录和当前读取权限筛选。全局快照仅提供数量；选中的会话可显式读取，较长或疑似敏感正文只保留状态。只读回查的普通工具回执不携带预览，下一次用户输入不自动重用预览。索引、日志或摘要不得从这个文件推广全局记忆。

## 2026-12-10 工具回合压缩与续跑

`src/pi/pi-runtime-adapter.ts` 使用 Pi 原有的切分规则，在超过阈值后判断有没有能实际裁剪的历史。压缩专用的工具完成标记和触发续跑的内部消息从工作请求排除，原生工具调用和结果保持关联。工作中确已压缩时，临时记录当前用户来源及命令身份。工作输入缺少直接请求时，在当前权限、分支和人工更正边界内补一份有界的脱敏原文；超限只提供回查引用。不会把它当成新的操作授权，也不把正文额外写入检查点或转录。用户主动要求摘要的正常回复照常显示。无可裁剪历史且模型报告上下文耗尽时给出失败，避免无进展重试。


## 2026-12-07 压缩摘要预览

手动和 pSpore 阈值压缩在同一次模型请求里要求简短的列表摘要，未手动命名的会话同时要求生成标题。Pi 自行压缩和旧会话可从已有摘要的 `Goal` 节提取预览，首次长轮次中途切分时可读取 `Original Request` 和 `Early Progress`。会话文件同步成功并保存标题后才更新预览，标题仍由目录保证手动命名优先。预览从 Pi JSONL 恢复。

## 2026-12-04 压缩摘要自动命名

手动压缩和 pSpore 阈值压缩在原摘要请求中要求简短标题。Pi 自行触发的压缩可用摘要的 `Goal` 小节。成功压缩并同步会话文件后才写标题，完成事件随快照广播更新。

## 2026-12-01 Pi 运行中归属各条排队请求

Pi 可以在同一逻辑 run 内完成多条 follow-up，adapter 在每条用户消息实际进入会话时标记其命令 ID。队列用 Pi 消息对象区分文本相同的请求。提升、取消及自动压缩暂存和还原时沿用命令 ID，识别信息保存在运行内存中。流和终态使用原有的 transcript/run 事件，不改变 run 的次数或会话存盘格式。

CLI 只按当前命令 ID 取消排队项。已进入模型的请求只有在独占当前任务且没有其他排队输入时才会触发 SDK abort。遇到共享的模型工作时，CLI 可以退出等待，其他请求由后台继续。会话级 Stop 明确结束被中止的请求，按原逻辑保留尚在等待的输入，含上下文压缩期间暂存的输入。

## 2026-12-01 删除仍有子任务的根对话

删除命令在进入根会话的串行队列之前，先把根会话标记为正在删除。子任务可在取消时写入历史结果，投递前逐条检查接收会话是否可用。注销成功后清除该根会话的待投递消息，删除失败则在恢复可用后继续投递。这样取消子任务和删除父会话可以都正常结束，重新创建同名 main 时也不会收到上一段对话的结果。真实 Electron 和 Daemon 回归均覆盖此路径。

## 2026-11-24 用户中止压缩的归类

- Pi 0.84.1 在嵌套摘要请求（如 turn prefix summarization）中被中止时，`compaction_end` 报 `aborted:false` 与 “Compaction failed: … This operation was aborted”。`PiRuntimeAdapter` 新增 `compactionStopRequested`：压缩运行中收到 abort 时置位，`compaction_start` 清零；结束时若已置位且无结果，则归为 `aborted` 并不写 error。

## 2026-11-16 压缩状态与精确取消

- `RuntimeCompaction` 记录每次压缩的 id、running/succeeded/failed/aborted、reason、开始/完成时间和 token 结果，随会话快照广播；Pi 没有中间进度百分比，不伪造进度。
- `cancelQueued(sessionId, mode, index, revision)` 校验 `queueRevision`，拒绝过期索引，避免重复文本或消费后的索引位移导致误取消。既处理 SDK 队列，也处理自动压缩期间的 heldQueue。
- Pi 0.84.1 只提供 clearQueue，因此普通队列取消后同步调用 SDK 的 steer/followUp 还原其余条目，全部入队后才 await，契约测试锁定不重复/不打乱顺序。取消不会 abort 当前任务。


## 模块职责

用单一串行 reducer 归并所有权威状态；管理 session actor registry、effects、Daemon 生命周期与 Pi runtime adapter。

## 入口文件

当前入口：`src/daemon/daemon.ts`、`src/application/agent-application.ts`、`src/kernel/loop.ts`、`src/kernel/reducer.ts`、`src/pi/pi-runtime-adapter.ts`。

## 关键文件

- 详细契约：`docs/detailed-design.md` 第 6、7 节。
- 架构摘要：`memory-bank/architecture.md`。
- 版本与兼容决策：`docs/adr/0001-runtime-and-pi-baseline.md`。
- `test/unit/kernel.test.ts`：纯 reducer 与串行 commit。
- `test/integration/daemon.test.ts`：ready、懒 session、UDS prompt、幂等与 graceful shutdown。

## 对外接口

- `KernelEvent` / `Effect`
- `AgentRuntimePort`
- session/create/resume/prompt/steer/followUp/abort/compact/snapshot/subscribe

## 内部依赖

只依赖 domain types、ports、clock/id 事件；Kernel 不直接依赖 Node I/O。

## 外部依赖

`PiRuntimeAdapter` 依赖锁定版本的 `@earendil-works/pi-coding-agent`；Kernel 本身只依赖领域类型，不导入 Pi、Node I/O 或 UI。

## 注意事项

- Pi 追加会话 JSONL 后，adapter 在同会话的下一组用户输入发布前、最后一轮 `run.settled` 前异步同步已存在的文件。手动和自动压缩也是各自的检查点。相同 leaf 已同步时直接复用结果，流式文本和独立会话照常推进。同步失败用已有事件报告，CLI 返回错误，手动压缩的命令也返回错误。存储失败不会触发额外的工具或模型调用。
- 该同步只覆盖操作系统报告已同步的会话文件内容。新建目录项、设备或虚拟化缓存的物理写回，以及此前已经丢失的记录，都不在这一保证内。
- 单 main loop 指单一状态 commit，不指禁止异步 activity。
- session replacement 后必须重新绑定 Pi 事件订阅。
- Pi `agent_end` 不是 settled；需要等 retry/compaction/follow-up 全部结束。
- Daemon 把共享 auto-compaction 设置注入每个新建/恢复 Pi session；有效阈值为 `min(triggerTokens, contextWindow - reserveTokens)`。adapter 在 prompt 前、整轮完成后及工具批次完成后的 `shouldStopAfterTurn` 检查当前上下文，达到阈值复用 Pi `compact()`，事件 reason 映射为 `token_threshold`。
- 长工具循环压缩：在完整工具批次后停下、暂存 steering/follow-up 队列、添加不可见的合法压缩边界、压缩、恢复队列并用不可见 custom message 继续原任务。整个过程只产生一次 `run.started`/`run.settled`；失败明确报错，中止同时取消压缩且不再续跑。
- `SessionMetadata.context` 与累计 `usage` 分离；优先使用 Pi 的当前 usage，压缩后无新 usage 时以 system prompt、工具 schema 与当前消息保守估算，中文不按四字符一 token 低估。`estimated` 明示它是估算。
- `context-budget.ts` 在自定义工具返回进入 Pi 历史前统一处理：文本合计超过 24000 字符时保存 `sessions/artifacts/tool-results/<uuid>.txt`（0600），仅头尾摘录和全文路径进入上下文；图片保留、正常小结果原样返回。全文读取沿用 `read`/`shell` 权限边界。归档暂不自动清理。
- 全文引用与 512 字符尾部预览必须位于摘录开头：Pi v0.84.1 压缩时每条工具结果只序列化前 2000 字符。UTF-16 截断不得切断 surrogate pair；归档 I/O 错误明确显示，但不改变已经成功执行的工具状态。
- `activeTask` 必须在 pre-prompt 压缩之前建立，并提前受理会进入压缩的请求，否则应用层按 session 串行的 abort 被 prompt 阻塞。最终答复后的压缩也必须排空新来的队列再 settled。当前 usage 之后的未测量中文尾部需要校正 Pi 的 chars/4 估计。
- effect 成功、失败、取消都必须回投事件，不能直接改 state。
- Kernel state 按不可变约定共享：`dispatch()` 的返回值与 effect runner 的 state 参数都是当前状态对象本身，调用方不得修改；只有 `snapshot()`（协议边界）仍深拷贝。此前每个事件都深拷贝整份 state，长会话下每个流式 token 都要复制全部 transcript。
- `#onRuntimeEvent` 只为非瞬时事件构建 `SessionView`；`runtime.received` 的 `publishTranscript` 决定广播是否附带 transcript 尾窗（只有 `run.settled`/`session.replaced`/`runtime.error`/`compaction.completed` 附带，其余只带元数据）。250 ms 节流已在阶段 2 撤销。
- 守护进程里的 `void kernel.dispatch(...)` 一律经带 catch 的 `emit`/`#dispatch` 包装：未捕获的 rejection 会结束进程，反复重启则触发 systemd start limit，客户端就再也连不上了。
- 当前只完成单 main session 纵切；durable event log、session mapping/resume、run ledger 与多 actor budget 尚未实现。

## 常见修改点

状态机、effect 类型、Pi 事件映射、并发上限、graceful shutdown 与上游 contract tests。
