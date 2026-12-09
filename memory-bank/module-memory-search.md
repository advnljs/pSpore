# Module: Memory and Search

## 按来源回查既有答复

`session_checkpoint` 的 `recall` 接受可选的 `role`。关键词先限定来源再排序；没有关键词时，按该角色的最近历史向前分页。按角色维护翻页快照，后续新发言不会把正在浏览的页挤走。引用读取也核对角色。只在混合查询结果全是用户且该活动分支确有可查看的助手答复时，提示可按助手来源再查。保留过往明确允许的原始转录回查语义，自动投影、人工清除、访问权限和来源过滤不变。

## 连续失败时短暂暂停专用更正

Pi 只在同一个直接用户命令针对同一条目连续三批尝试 `memory_curate`，且批内全是该条目的失败结果时，在下一次生成的工具表中移除这一个工具。该次回执临时说明没有保存，其他工具仍可执行；下一次生成、steer 或新用户输入恢复原工具表。暂停不是整个工作的请求数硬上限。状态限于当前工作，提示不存入转录。`src/pi/curation-retry-pause.ts` 负责识别和恢复。

## 用用户原文的首尾选择长期事实

`memory_remember` 同时保留完整字符串和准确首尾选择。仅跨会话新增可选择，作用域和权限由原目标字段决定。`remember-intent.ts` 验证参数形状，`user-fact-source.ts` 解析当前用户消息中唯一的一条完整可保存陈述，提交前核对来源未变。定位文字不会单独写入文件。选择不能用来翻译、裁掉限定或清洗请求措辞。

## 更正既有复合条目

部分模型会填满各项可选字段。`prepareCurateParameters` 在工具校验前处理空的无作用字段，明确 `patch` 时丢弃冗余的整项正文。提供的非空来源列表只能在文件修订和目标条目均核对后与原集合比对，真正更换来源仍需显式操作。错误的局部请求不能退化为整项覆盖或新增。原有参数模式、文件、权限与原话校验不变。

`memory_curate` 的 `patch` 使用现有文件修订和条目标识。旧片段必须唯一且互不重叠，新片段须从当前直接用户的安全原文核对；补充以完整陈述保存，未修改的内容和来源沿用。来源变更、取消、修订冲突或任一项失败都不部分写入。`curated-memory-patch.ts` 负责匹配边界，`memory-service.ts` 负责编辑及原子提交，`memory-tools.ts` 描述模型可用的操作。可能包含多项事实的记录要整体被替换时，模型另外提供一段当前用户原话，不能只凭一个自行设置的标志确认。这些检查无法机械判定用户所有的语义意图。

## 活动交互会话读取全局更正

固定上下文加载器为允许读取的受管全局记忆保存刷新入口。每次按既有目录与整个快照的预算验证新内容，用实际读到的字节识别等长改写。其余固定文件保留创建时的内容和预算。无法安全读取时省略旧块并记录诊断。运行时只在新工作循环开始时重建有变化的固定内容，同一轮的工具续跑、原转录、受限子任务和既有审批范围均保持。修改点在 src/memory/context-loader.ts、应用层装配和 Pi 适配器。

## 受管全局文件与文件编辑权限

策略在 `src/memory/profile-edit.ts` 识别内建编辑的实际目标，在 `src/policy/policy.ts` 与 `approval-service.ts` 共同执行原文件规则和明确的全局记忆写入限制。记忆允许规则不会提升原文件权限，父级拒绝继续生效；其他普通文件和人的本地修改保持既有行为。此条件与专用记忆工具的原文核验各自负责不同的检查。

## 批量核对直接用户来源

同一次全局整理中，多个需要校验的正文候选可共用一次原文扫描。只保留这些候选首次匹配到的原话，最多 50 项，不跨请求保存原文索引。处理长输入时允许切回事件循环处理取消。写回前仍核对来源及修订；任一条缺证或执行被取消，整批不改文件。单条走原来的提前返回路径。

## 直接用户原文与专用全局写入

`src/memory/user-fact-source.ts` 核对当前直接用户的完整陈述或独立句子，并保留原语言。`PiRuntimeAdapter` 提供当前分支真实用户转录的来源，不回退到会话头充当用户证明。新增和实际正文更正（包括兼容单字段与批量）先验证来源，批量不部分提交；既有终态去重与修订、删除、敏感过滤及人工文件维护分别保留。不能据此推断自然语言的跨会话语义或防止所有其他文件系统写入。

## 会话事实的按需读取与定点更正

`src/sessions/session-facts.ts` 识别已确认事实栏内可查看的记录，返回本次修订下的引用；查询沿用既有关键词检索，长条可按引用翻页。`SessionWorkingMemory` 继续掌握原有文件、编码、并发修订和清空规则。读取使用当前会话的记忆读取权限，定点更正使用其写入权限。相近语义不能替代用户更正，没有按相似度自动合并。不同会话不共享这个事实栏。

## 2026-12-10 单条事实的会话与全局目的地

`memory_remember` 新展示的输入为 `sessionFact` 和 `crossSessionFact`，每次恰选一个。前者写当前运行时绑定的会话进展，后者写工作区全局记忆。旧 `{fact}` 经兼容规范化仍写全局。目标选择位于 `src/memory/remember-intent.ts`，Pi 适配、策略、执行及活动呈现按同一规则处理。混用新旧字段或给出冲突目标会被拒绝，不因一边没有权限或不可用而改写另一边。会话事实追加只有在调用目的地、实际新增回执与进展修订匹配时才可证明一次会话写入，不能用全局回执为人工改动背书。

## 2026-12-10 会话进展的剩余写入空间

`SessionWorkingMemory` 对追加事实、替换里程碑、替换事实三个动作，复用实际写入的组装方式计算可用量。保留另一栏、边界标记和原有换行均占用额度。进展用量达到任一限额的四分之三时，read 和操作回执返回三个动作分别可用的 UTF-16 长度、UTF-8 字节与本地估算单位，模型可见的当前修订也会主动给出提示。尚无进展文件、刚清空或用量低时，原有回执形状不变。错误说明超限的度量，涉及合并时标明已保留部分和检查时的修订。不会回显被拒绝的正文。旧文件、清空规则和修订校验不变。人工内容含需要隐去的片段或结构异常时，不提供可推断被隐去正文长度的容量数字。


## 2026-12-10 区分本次工作和未来会话的保存请求

`src/memory/retention-scope.ts` 定义当前会话的默认范围与用户表达的全局保存意图，用于核心提示及写入个人资料被拒后的引导。工具说明分别说明自己的范围。未指定跨会话用途的项目事实用 session_checkpoint 保存；用户自己的话明确给出了跨会话用途或一般持续偏好，才用 memory_remember 新增。已有长期条目的更正、撤回、并发版本核对、缺文件重建和单字段兼容保持原有流程。模型负责理解自然语言；已有持久记录证明事实的记录回合，不能代替对用户原意的判断。程序没有新增按语言或关键词判定范围的规则。


## 2026-12-10 多次压缩的来源核对

Pi 的历史摘要和单轮分段摘要共用来源说明。普通用户原话、助手公开的最终文字及生成的运行上下文分别标识；引用仅在允许访问当前历史时生成。自动写入的 checkpoint 修订通过可选标记核对内容、文件变更和当前压缩条目。后续摘要只考虑前次自动检查点实际点名且已移出活动窗口的前三个不同引用，在授权范围和总预算内保留完整的脱敏记录，按分支次序和原记录时间附于旧摘要区。未记录的理由、排除项或用户规则不应补造。更正 notes、人工修改 progress、替换或清空 checkpoint、撤回历史权限、切换分支和无法验证的旧修订会保守跳过。已有明确清空和读写权限继续生效，不在磁盘保存第二份引文正文。


## 2026-12-10 原文摘录的覆盖范围

`src/sessions/session-evidence.ts` 为每个已发送的自动摘录返回当前分支 ref、净化正文的偏移范围和可继续回查的位置。`src/sessions/evidence-passages.ts` 可从同一来源选择尚未出现的独立段落。Pi 适配器只从当前仍实际保留的投影构造覆盖范围，不改写历史锚点；重建预算时重新计算。开场仅使用选定相关引文后的剩余配额，较新人工信息可将仅作背景的开场内容降为引用。当前进度的来源仅由成功且真正改动修订的工具回执证明，时间戳本身不能证明作者。未额外持久化正文、引用列表或索引。

## 2026-12-09 会话参考事实与滚动进展

`session_checkpoint` 的磁盘格式、带修订写入、对外 read 的 text/facts 返回保持不变。`SessionWorkingMemory.load` 给 Pi 的内部快照分别提供里程碑和事实；`src/pi/pi-runtime-adapter.ts` 为这两部分建立不同的请求片段。按通常方式只改里程碑时，已经出现的事实不另加一份。新追加事实只投影新增部分。事实删改、人工改写、清空仍让旧片段失效。来源不可考的旧状态被保留作参考；当前实际进展以最新有依据的里程碑及用户更正为准。 当存在摘要或人工笔记时由它携带一次优先级说明；仅有进展时由首条进度携带，触及容量上限或重新打开会话也会补回指导。后续更新只带修订、文件时间和状态正文。

## 2026-12-09 单条长期事实与批量整理

`src/memory/memory-tools.ts` 分别向模型提供 `memory_remember({fact})` 和 `memory_curate`。前者没有修订号、条目标识或来源参数，运行时从当前持久会话补入出处。后者继续支持既有的单条新增调用、带 SHA-256 的修订和批量条目。两者复用同一存储与隐私检查；带版本的写入发生冲突时不会更换操作类型重试。 `src/policy/policy.ts` 为这两个入口核对同一固定文件和工作区规则。文件级审批保留文件作用域，父会话写入上限仍有效。

## 2026-12-09 跨轮请求中的会话记忆

`src/pi/pi-runtime-adapter.ts` 在当前运行时、当前压缩区段内，关联记忆消息与对应的用户输入或工具批次。同一份摘录或进展复用原位置。用户消息用位置、角色、时间和正文摘要核对，工具结果另核对调用标识。历史大小同时受字节数、消息数和实际模型窗口限制，普通进展变化不需要额外模型调用。

`src/sessions/working-memory.ts` 只标记由当前实例完成的正常里程碑写入和事实追加的直接父修订。人工改写、确认事实撤回、清空、读取异常和来源权限变化会让旧投影失效。再次压缩或重新打开运行时从当前文件和原始会话重新构建。投影只用于发送请求，不另行写入会话转录或压缩摘要。

验证入口为 `test/integration/session-progress-prefix.test.ts`、`test/integration/session-evidence.test.ts` 和 `test/contract/pi-runtime-adapter.test.ts`，分别覆盖真实 HTTP 请求体、原文证据跨轮复用和小窗口预算。

## 2026-12-09 手工删除后的首次保存

`MemoryService` 允许显式单条保存在根 `MEMORY.md` 缺失时创建新记忆。既有修订式更新仍要求原文件存在。容量和隐私校验通过、临时文件同步完成后，先独占预留空文件并核对文件身份、内容和链接数，再沿用已有原子替换。若在预留后中断，空文件可由下次正常保存继续使用。

## 2026-12-09 会话进展清空与后续压缩

`SessionWorkingMemory` 保持 `progress.md` 对用户可直接编辑，并以 `.progress-clear` 保存最近的清空修订。替换空进展前须确认该修订已保存。Pi 在当前会话分支核对压缩开始时的清空修订和成功写回的检查点标记，只有对应的新摘要才能进入后续请求。旧空文件首次访问可补记修订，删除会话时一并清理。

## 2026-12-09 全局事实的字面更正

`src/memory/memory-service.ts` 分别处理事实正文与查重。单行事实的内部空格会随新增和修订进入 `MEMORY.md`，新会话也按原样读取。查重仍使用规范化键，相近写法需要明确更正。历史批量输入中的折行和制表符继续沿用原校验与折叠方式。

## 中文会话和工作区分词

`src/memory/tokenizer.ts` 供会话证据及共享索引共用。首次出现汉字时创建 ICU 分词器，逐个追加词元。双字回退按原顺序保留相邻汉字和孤立字。

## 2026-12-07 固定记忆的出处

Pi 向整理工具提供持久会话头 ID 和当前直接用户消息的条目 ID。工具在新增或更正时附上锚点，忽略模型自报的会话来源，可另外保存声明的文件或运行线索。操作员可调用 `session source REF` 按会话头及消息 ID 定位本机记录。普通模型请求不读取其他会话。

## 2026-12-07 新增长期事实

`memory_curate` 仅收到单条 fact 时以绑定会话为来源，在同一串行事务内读取、比对、校验容量并追加。包含修订或 entries 的请求必须按完整修订事务验证。显式单条新增只在文字相同时幂等，近似重复保留原文件并说明冲突。

## 2026-12-07 活动工作进展的位置

Pi 把当前进展与事实作为工作状态放在当前请求附近。工作变更不需要改写早先的摘要，人工笔记保留编辑时序，明确用户更正优先。当前工具调用及结果配对保留，历史成功状态由最新进展取代。

## 2026-12-07 会话单条事实

`session_checkpoint.append` 通过工作进展已有的按目录串行队列和提交前修订检查追加单行事实。原有编码、换行、容量、隐私及人工清空规则适用。工具只返回是否新增、修订与时间。确认事实位于同一 progress.md 的有界独立节，普通里程碑替换保留该节。读操作分别给出里程碑和事实，`replace_facts` 可更正或撤回事实，`clear` 按修订显式清除两者。

## 2026-12-07 用户画像的编辑意图

用 `session_checkpoint` 将本次工作稍后还要用的事实保存到 `progress.md`，用 `memory_curate` 将跨会话的长期事实保存到 `MEMORY.md`。模型通过 `edit` 修改 `USER.md` 或它实际指向的文件时，当前用户消息提到文件才可发起审批。每次写入均须单次批准，包括 `allow_all`、显式允许规则及有既有授权的会话；显式拒绝仍优先。用户可以直接在本地编辑器中修改画像。

## 2026-12-07 按完整原文选段与续读

`src/sessions/evidence-passages.ts` 使用 Node 的自然句及字素分段，并识别 Markdown 单元。检索先找相关来源，再选支持当前问题的完整片段。自动摘录继续与摘要共享预算。显式查询与按引用分页提供原文位置，超长段或字素有明确的续读位置。

自动引文只进入当前模型请求，在真实用户消息之前以独立历史来源呈现。同一轮工具续跑复用引文，换轮后清除。检查点为引文保留固定显示额度，因此同一次压缩产生的摘要不会随查询长度改变。

## 2026-12-07 受管记忆的普通读写与索引

明确标注的 `credential` 与 `credentials` 赋值按既有凭据规则处理。压缩请求会检查助手文本、思考、工具参数及可见工具结果。结构化内容保留未受影响的字段，会话转录和实际工具输入保持原样。

`src/memory/memory-paths.ts` 根据工作区和会话存储的实际路径识别画像、历史日志和三个会话文件。Pinned loader、共享检索及普通文件工具使用同一路径判断。共享索引 v4 在分片前对记忆文件和会话消息使用当前凭据规则。首次成功检索从源文件重建旧版索引并原子替换该缓存。旧缓存可能留在磁盘到首次成功检索，工作区文件和其他缓存保持原样。常规编辑遇到旧文件隐去内容时保留原文件并返回可行的修改方式。

## 2026-12-07 压缩进行中的人工编辑

会话文件读取复用严格的 Unicode 解码。压缩开始时记住 checkpoint.md 的原始内容修订，写回前再核验。分支确认记录只包含摘要标识、文件摘要或已保留人工版本的标志。这样既能让用户编辑的旧标头继续生效，也能识别上次写回失败的旧自动文件。Pi 仍保留原有对话记录。

## 2026-12-07 持续规则与用户笔记

Pi 的普通压缩和同轮前缀压缩都会标明经净化的直接用户来源，保留同会话可回查的引用，并区分运行时消息、摘要和工具记录。压缩保留用户规则的明确对象、范围和例外。规则或范围存疑时，工作模型依据原话或用户笔记核对。

Pi 上下文扩展按文件 mtime 将有内容的 notes.md 投影到相应会话位置，并完整保留工具调用/结果组。笔记有单独的文件来源，存储的聊天记录不重复写入这些文字。只有会话有可用记忆时才附上持续规则与冲突解决说明。压缩指引保留持续规则及其明确修订。

## 2026-12-07 按原始会话来源核对

`src/sessions/session-evidence.ts` 按当前 Pi 父链更新词频，使用共享 BM25 对压缩前符合条件的可见消息排序。`src/sessions/source-directory.ts` 从当前分支不同阶段选出最多五个不同来源，优先用户原话，并为长消息挑选有区分度的连续摘录。零偏移和默认目录共享跨时段首屏，按本次返回的游标遍历其余来源；重新从首屏开始才纳入新消息，分支变化使旧顺序失效，按引用取回时再核对会话和分支。近期消息、自动摘要和人工进展已有的相同摘录可跳过。工具入口位于 `src/memory/session-checkpoint-tool.ts`，关键词无匹配时提示浏览目录。

会话来源评分与选段共享一次查询内的文档频数，只在命中的文档上累计该词的 BM25 分数。辅助缓冲在查询后释放。分数、角色权重、排序、摘录与续读偏移的语义沿用原规则。

## 2026-12-07 压缩上下文预算

`src/sessions/compaction-memory.ts` 按 Markdown 章节合并相同段落，检查 Pi 结构化文件清单再整理摘要。工作模型和 Pi 摘要器分别由 `src/pi/context-budget.ts` 与适配器提供所需的工具结果视图。保留原始 JSONL 和归档。运行时检查点估算使用实际呈现内容，包含可用的历史摘录。

## 2026-12-07 长期事实的来源与展示

`src/memory/curated-memory.ts` 共享整理条目解析器。固定前缀展示受管事实正文，按原始磁盘内容核对 SHA 和容量；编辑时可以读取来源与标识。默认新增/更正位置为 MEMORY.md，USER.md 由用户维护。日期日志和会话搜索结果会注明历史性质。

## 2026-12-07 首次压缩前的工作进展

模型可用 `session_checkpoint` 在当前会话的 `progress.md` 保存简洁的里程碑。替换前检查文件修订号，人工笔记保持独立，工具读写分别走会话作用域的 memory.read / memory.write。旧的工具快照不会送给压缩器充当新的进展；清空后继续产生的真实会话事实可以生成后续检查点。详见 `docs/long-run-memory.md`。

## 2026-12-07 全局事实整理

`memory_curate` 按读取时的原始文件 SHA-256 和稳定条目标识更正或撤回已有工具条目，按当前可见正文去重。变更预算使用与新会话相同的 pinned loader，收缩旧的超额文件可分步进行。加载全局文件的模型上下文和普通 read 工具都会处理常见凭据，read 行号及原始字节哈希保留。

## 会话工作记忆

`src/sessions/working-memory.ts` 在各会话的专属目录管理有界的 `checkpoint.md` 与人工维护的 `notes.md`。`src/pi/pi-runtime-adapter.ts` 在真实压缩事件落盘并在模型请求与下次压缩时读取。`src/memory/memory-privacy.ts` 在自动写入和注入前处理常见凭据。对应契约验收在 `test/contract/pi-runtime-adapter.test.ts`。

## 2026-12-07 固定上下文的读取时机

Daemon 启动以及应用创建或恢复 runtime 时调用 `PinnedContextLoader`。同一后台中新建的会话使用当前的 `MEMORY.md` 与配置内的其他固定文件。已打开会话继续使用自己的快照。约束、存储设计与验证方式见 `docs/long-run-memory.md`。

独立文件搜索入口为 `src/memory/standalone-search.ts`。Windows 使用已有 Node exact，POSIX 使用 ripgrep。共享索引和文件工具从 `src/platform/local-filesystem.ts` 获取路径比较、glob 与打开标志。回归测试见 `test/integration/host-filesystem.test.ts`。

## 模块职责

构造稳定 pinned context，管理受控记忆写入，索引 workspace/project/session 文本，并提供 exact + BM25 检索和引用读取。

## 入口文件

当前入口：`src/memory/context-loader.ts`、`src/memory/memory-service.ts`、`src/memory/memory-tools.ts`、`src/memory/search-service.ts`、`src/memory/bm25.ts`、`src/memory/tokenizer.ts`；`src/tools/core-tools.ts` 暴露统一 search/read reference 路径。

## 关键文件

- 详细契约：`docs/detailed-design.md` 第 9、18 节。
- `test/unit/memory-context-bm25.test.ts`：中英 tokenizer、BM25、顺序/budget/path。
- `test/unit/memory-service.test.ts`：daily append、source、credential filter、curate hash/去重。
- `test/integration/search-service.test.ts`：scope/exclude/JSONL/增量 rebuild。

## 对外接口

- `RetrievalProvider.search/index`
- `search`、`memory_append`、`memory_curate`
- `SearchHit`：path/entry、line、heading、score、snippet、hash

## 内部依赖

storage atomic writer、token estimator、path policy、artifact reader。

## 外部依赖

默认 Daemon 使用内置 exact + BM25 provider；基础工具在未注入 provider 的隔离场景仍可回退系统 `rg`。BM25 与中英 tokenizer 均为本地实现，不需要向量服务。

## 注意事项

- index 只是 cache，源文件/JSONL 才是事实源。
- 搜索片段进入上下文后会发送给模型 provider。
- 默认排除 secret、binary、vendor/cache；symlink 必须 canonicalize。
- `MEMORY.md` 修改会影响 KV prefix，应低频、受控、可追踪。
- pinned loader 固定 `AGENTS/SOUL/USER → 其他 → MEMORY` 顺序；缺失只诊断，path/symlink 逃逸、敏感路径、单文件大小和总 token 超限 fail closed。
- `memory_append` 写带 session/run 来源的当日日志并过滤 credential/base64；`memory_curate` 使用 expected SHA-256、来源引用、去重 marker 与原子替换。
- `memory_curate` 的 model-facing schema 必须明示 sources 仅接受 `session:ID` / `run:ID` / `file:path`，并要求调用前立即读取 `MEMORY.md` 取得 exact SHA-256；真实 DeepSeek 验证表明该 schema 能消除重试循环。
- 搜索 cache 为 `cache/search/index.json`，按 canonical path/size/mtime/hash 增量解析；secret/vendor/cache/symlink/binary 默认排除。
- 生产 `search(path=...)` 仅查询 workspace、session 和可选 project 索引根。显式路径越界时返回范围说明和 `read` / `document` 单文件入口，读取仍走现有 `fs.read` 策略。
- 搜索 hit 返回 path、line、heading、score、mtime、snippet、content hash 与 source ref；`read.expectedSha256` 可验证检索后源内容未变化。

## 常见修改点

pinned files、chunk/token 限制、tokenizer、ranking、exclude globs、session parser、vector provider 扩展。
