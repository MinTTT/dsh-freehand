# `@minttttt/dsh-freehand` — 适用于 DeepSeek Harness 的 Freehand 原型

[English](./README.md) | **简体中文**

[![DSH 兼容性测试](https://github.com/MinTTT/dsh-freehand/actions/workflows/compatibility.yml/badge.svg?branch=main)](https://github.com/MinTTT/dsh-freehand/actions/workflows/compatibility.yml)

Freehand 是 DeepSeek Harness（DSH）的可选插件包。它借鉴了 Microsoft FreeHand 的核心设计：模型通过 Shell 执行任务，并**自主管理工作记忆**，决定哪些历史记录需要保留、哪些可以压缩成笔记。[Microsoft FreeHand 项目](https://github.com/microsoft/FreeHand)

会话开始时，完整的工作历史都在上下文里。随着工作推进，由模型自己决定保留什么：把已完成且冗长的交互替换成自己写的简短笔记，并可随时回读原文。原文不会被删除，因为完整日志仍可按 `seq` 寻址——压缩节省的是上下文 token，而不是历史记录。

## 安装

在 DSH 中打开 **插件 → 添加插件**，输入 `@minttttt/dsh-freehand`，选择安装并启用，然后新建会话，在预设选择器中选择 **Freehand**。如果之前安装了开发版 `@local/dsh-freehand`，请先停用旧包，再启用新包。两者都注册名为 `freehand` 的预设。

要在**发现**页浏览 Freehand，请先在插件页启用**自定义插件索引**，再进入**发现 → 添加索引源**，填入[Freehand 索引地址](https://raw.githubusercontent.com/MinTTT/dsh-freehand/main/index.json)。

在 npm 项目中，运行 `npm install @minttttt/dsh-freehand` 即可安装。也可运行 `npm install github:MinTTT/dsh-freehand#v0.1.3` 安装带版本标签的 GitHub 版本。要在 DSH 中使用预设，请通过插件页启用。[npm 软件包](https://www.npmjs.com/package/@minttttt/dsh-freehand)

## 功能

安装插件包后，即可选用 **Freehand** Agent 预设（ID 为 `freehand`）。DSH 自带的 `standard`、`ptc`、`minimal` 和 `cordis` 预设仍可照常使用。

1. **简短的系统提示词**。`@deepseek-ai/dsh-persona` 使用 `complete: true` 和 `includeRuntimeContext: false`，用约 155 个英文单词说明模型如何执行任务和管理工作记忆。
2. **一个 Shell 工具**。Windows 使用 `pwsh`（`@deepseek-ai/dsh-tool-pwsh`），POSIX 系统使用 `bash`（`@deepseek-ai/dsh-tool-bash`）。Shell 命令不会自动转为后台任务，预设也会屏蔽继承的全局工具。
3. **一个 `context` 工具**。`@minttttt/dsh-freehand` 提供三种操作。
   - `context(action="list")` 列出当前上下文中的条目，显示事件序号 `seq`、角色或类型、预估 token 数、保护状态和内容预览，同时标出可完整替换的区间及当前上下文用量。
   - `context(action="replace", start=<seq>, end=<seq>, note="...")` 用模型写的简短笔记替换一段已完成的历史记录。区间内的工具调用与结果必须完整配对。DSH 依次写入 `compaction/start`、`compaction/summary`、带有 `surfaceOp: { op: 'replace', startSeq, endSeq }` 的 `user/message` 和 `compaction/end`。下一次模型请求只携带这段记录的笔记，完整原文仍可用于回放、Web 界面展示、会话恢复和分叉。
   - `context(action="read", seq=<seq>, offset=..., limit=...)` 按序号和范围读取当前会话中任一事件的原文片段，包括已被笔记替换的内容。
4. **上下文压缩后端**。`@minttttt/dsh-freehand/compaction` 在预设独立的 `compaction` 作用域中运行。默认采用类似官方 FreeHand 的自动策略：`auto: true`、`thresholdRatio: 0.9`、`headroomTokens: 16384`、`retainTokens: 20000`。DSH 在模型请求前检查上下文压力，超过 90% 时压缩较早的历史，保留最近 20,000 token 的原文，并预留 16,384 token 的余量；服务提供方确认上下文溢出时仍会尝试恢复。模型仍可通过 `context(replace)` 主动做更细粒度的替换，用户也可手动执行 `/compact`。
5. **上下文用量提示**。Shell 输出会附带一行用量信息，让模型看到本次操作后上下文占用了多少空间，例如 `[freehand] context ~X / Y tokens (Z%) | N surface items`。

## 工作流程

可编辑源文件：[`docs/freehand-workflow.drawio`](./docs/freehand-workflow.drawio)。第一页展示 Agent 循环；第二页展示 `context` 如何编辑工作上下文，同时会话日志仍按 `seq` 保留可回读的原始事件。

![Freehand agent loop](./docs/freehand-agent-loop.svg)

![Freehand context control](./docs/freehand-context-control.svg)

## 实现方式

**不需要让模型去编辑的新文件。** Freehand 没有引入任何笔记文件、暂存文件或旁路文件，Agent 也不会生成这类文件：笔记直接写进 DSH 本身就在维护的会话日志。这是有意为之——DSH 的既有设计已经提供了模型自主管理记忆所需的全部机制，再建一套平行存储只会增加复杂度而没有收益。

### DSH 的既有设计为何已经够用

Freehand 的记忆模型所依赖的原语，DSH 均已提供，因此本插件只需把它们暴露成一个工具：

| Freehand 的需求 | DSH 已提供 |
|---|---|
| 记录一次编辑的持久位置 | 只追加的会话日志 |
| 让一段历史不再进入模型视野但不删除 | `surfaceOp: { op: 'replace', startSeq, endSeq }`，由日志推导 |
| 保证日志一致的事务 | `compaction/start` → `compaction/summary` → `user/message` → `compaction/end` 协议，自带锁 |
| 替换后仍能回读原文 | 基于完整日志的 `sessionQuery.readEvent()` 与 `traceEvent()` |
| 可安全替换的边界 | `toolPairingBalancedBefore()` / `toolPairingBalancedAfter()` |
| 让模型看到自身记忆压力 | `tokenMeter` 的计量与上下文压力 |

因此本插件只是在既有服务之上叠加三块薄层：`context` 工具、继承 `BasicCompactionEngine` 的 `FreehandCompactionEngine`，以及一段 persona 提示词。它没有定义自己的存储格式，`lib/` 也完全没有引入 `fs`、`path` 或 `os`（只用了 `node:crypto` 生成压缩 ID）。

与"让 Agent 自己维护一个笔记文件"相比，写入日志带来：

- **没有需要同步的两份状态。** 笔记与被它替换的事件在同一个同步 tick 内写入，不会各自漂移。
- **没有需要清理的残留。** 没有旁路文件、没有命名约定、工作区里不会留下过期笔记，会话结束后也不会有孤儿文件。
- **持久性直接继承。** 笔记与会话其余部分一样，能跨会话恢复、分叉并在 Web 界面展示，因为它就是普通的会话事件。
- **工作区文件面保持干净。** 工作记忆只通过 `context` 编辑，不经过 Shell，因此记忆管理永远不会与任务本身争抢文件。

### 一次替换做了什么

插件不做预先筛选。会话开始时工作上下文是完整的，模型逐字看到每一步。只有两种情况会让记忆变短，而且两者都不删除任何内容。

`context(replace)` 在同一个同步 tick 内追加四个事件：`compaction/start`、`compaction/summary`、带 `surfaceOp: { op: 'replace', startSeq, endSeq }` 的 `user/message`，最后是 `compaction/end`。笔记会存两份，面向不同的读取者：

| 事件 | 是否在工作上下文中 | 内容 |
|---|---|---|
| `compaction/summary` | 否 | 纯笔记，外加 `shadowedRange`、`shadowedSeqs`、`shadowedTokenCount`、`provider`、`model`，用于记账 |
| `user/message`（检查点） | 是 | 封装成 `[Context note replacing seqs X-Y ...]` 并包在 `<context-note>` 中的笔记，即模型读到的内容 |

DSH 仅根据日志推导工作上下文，因此替换是持久的状态变更，而不是每次请求时的过滤：之后每次请求都携带笔记、不再携带原文，跨会话恢复与分叉依然成立，即使插件未加载也如此。`compaction/*` 事件本身不是工作上下文事件，因此只留在日志里，不会进入模型请求。

### 90% 压力守卫

同一套协议，只是触发方式不同。`FreehandCompactionEngine` 继承 `BasicCompactionEngine`，后者在 `agent/pre-step` 评估压力：当预估 token 达到 `floor(min(0.9 × contextWindow, messageBudget − 16384))` 时，保留最近约 20,000 token 的原文，并通过一次额外的 `ctx.llm.stream()` 调用压缩更早的部分；该调用会重放会话自身的系统提示词、工具与前缀，以保住服务提供方的 KV 缓存。其检查点用 `<compacted-summary>` 而非 `<context-note>` 封装，原文同样留在同一份日志里。

### 回读原文

`context(read)` 针对完整日志而非工作上下文解析 `seq`，因此无论被替换过多少次，被遮蔽的事件都能读回；返回头会标明 `surface=... | replacedBy=... | replaces=[...]`。两类检查点都可按 `seq` 读取。

### 磁盘只增不减

全部状态都落在同一个文件 `~/.dsh/sessions/<项目>/<会话 ID>/session.v4.jsonl.zstd`，每行一个 JSON 事件。一次替换追加四个事件，不删除任何事件：替换一段 3,919 字节的区间后，日志反而增加约 1.3 kB。压缩节省的是上下文 token，不是存储空间。

## 保护机制与限制

- 只有已完成且工具调用与结果完整配对的区间才能替换。`system/message`、`developer/message`、当前轮次中的用户请求以及正在执行的步骤均受保护。
- 替换后的预估 token 数必须少于原区间，计算时也计入笔记的封装开销。若不满足条件，工具会拒绝替换，保留原有上下文。
- 编辑较早的历史记录会让服务提供方的 KV 前缀缓存从第一条被替换的消息起失效。每一步都压缩一个小片段可能反而增加开销。在探索阶段产生大量冗余输出后，或在一个工作阶段结束时，集中压缩更有价值。
- `context(action="read")` 只能读取发起调用的会话。
- 90% 压力保护可以降低上下文窗口溢出的风险，但并不是服务提供方层面的绝对保证：单条消息过大、当前步骤无法安全切分或摘要生成失败时仍可能溢出。输出 token 截断是另一项限制，仍可能需要更大的输出预算或拆分任务。

## 验证结果

### 真实模型对比

在两份合成故障日志上，Freehand 允许模型编辑历史时，**总输入 token 数比 Standard 少 66%**。即使保留完整历史，Freehand 也已获得其中的大部分降幅。在同一 Freehand 预设下，与保留历史相比，允许模型编辑使**总输入再减少 3.3%，耗时增加 49%**。四组均答对了全部 8 道题。Freehand 自行编辑组的总输入比完整跑完的 Minimal 少 29.5%（182,760 对 259,243 token）。

所有试验均在 Windows 上通过 DSH 只读会话运行，模型路由为 `magpie / group/never-stuck`。两次 Minimal 试验均从空白对话开始，沿用原试验的两份 287 行日志、四轮提问、标准答案及每轮六分钟的时限。两个会话都收到了完整的 287 行日志。原试验的请求头显式设置了 `maxTokens` 为 458,752，Minimal 使用路由默认值。下表按组合计两个会话的数据。总输入包括从缓存读取的 token，耗时为各轮实际运行时间之和。

| 试验条件 | 答对题数 | 模型调用次数 | 工具调用次数 | 总输入 token | 未缓存输入 token | 输出 token | 耗时 |
|---|---:|---:|---:|---:|---:|---:|---:|
| Standard | 8/8 | 17 | 9 | 536,803 | 58,467 | 573 | 68.0 秒 |
| Minimal | 8/8 | 15 | 7 | 259,243 | 18,475 | 640 | 107.3 秒 |
| Freehand，要求保留历史 | 8/8 | 14 | 6 | 189,006 | 24,782 | 692 | 53.7 秒 |
| Freehand，模型自行决定何时编辑 | 8/8 | 20 | 13 | 182,760 | 28,392 | 1,378 | 79.9 秒 |

- **Minimal 环境设置。** DSH `0.2.2-rc.5` 的 Windows 持久 PowerShell 需要一个限定作用域的只读补丁才能返回完整日志：由 `prompt` 返回就绪标记，在受限语言模式下跳过 .NET 编码设置，并将单次结果上限设为 32,000 个字符。[试验环境补丁](./test/minimal-windows-readonly.patch)
- **预设本身的开销**。读取日志前，Standard 的首次请求就包含 23,711 个 token，向模型提供了 97 个工具。Minimal 在两份日志上的首次请求均包含 10,458 个输入 token，提供 59 个工具。Freehand 编辑组的首次请求包含 6,665 个 token，只提供两个工具。各预设的提示词和运行时上下文也有差异。
- **模型保留了什么**。在两次允许编辑的会话中，模型都把日志整理成一条笔记，记下三条错误及原始日志的位置。替换后，下一次请求的输入量在一份日志上从 14,798 降至 7,546 个 token，在另一份上从 14,783 降至 7,534 个。
- **编辑的代价**。每份日志都多用了两次模型调用，分别用于列出历史和写入笔记。回答最后一道核查题时，两个编辑会话还都通过 PowerShell 重读了日志。合计来看，编辑节省了 6,246 个总输入 token，却多用了 3,610 个未缓存输入 token 和 686 个输出 token。实际费用取决于服务提供方的计价方式。对于更长的编程会话，编辑节省的开销何时能抵消额外调用，仍有待验证。

Standard 和 Freehand 的原始结果见 DSH 会话 `session-57ab1187-1dca-469f-9c57-13585d28f110` 的第 7 轮。Minimal 的会话为 `session-f587a86a-4151-481b-ba29-b571f0331b3b`（A）和 `session-e8db5903-2e92-44d4-89d4-6196fcfdf368`（B）。

### 自动化集成测试

[DSH 兼容性测试](https://github.com/MinTTT/dsh-freehand/actions/workflows/compatibility.yml) 在 Windows 和 Ubuntu 上分别测试最低支持版本 `0.2.2-rc.5`、npm 的 `latest` 和 `next` 版本。每个任务都会记录实际安装的版本。向 `main` 推送代码或提交拉取请求时会自动运行测试，每周一新加坡时间 08:00 也会定期运行。还可点击 **Run workflow** 手动触发。`next` 测试失败时，拉取请求仅显示预警，`main` 分支的工作流则会标记为失败，方便维护者排查上游变更。

在 DSH `0.2.2-rc.5` 和 `0.3.0-rc.1` 上使用脚本驱动的模型适配器运行，**8 项测试全部通过**。测试确认下一次模型请求会使用替换后的笔记，原始输出仍可回读，恢复或分叉会话后仍保留编辑结果。测试还覆盖无效替换的拒绝、已有笔记的再次合并、官方风格自动压缩默认值、上下文压力超过 90% 时的自动压缩、切换预设时的工具可见性、Shell 退出状态标记、token 计数，以及读取越界后的恢复。

```pwsh
node --import ./test/dsh-loader.mjs --test ./test/freehand.test.mjs
```

### 脚本化 A/B 对比

两组使用同一份模拟日志，其中有 81 个测试套件失败。基线组保留完整日志。Freehand 组额外调用模型三次，分别列出历史、用笔记替换日志、回读一处细节。脚本根据请求大小估算 token 数，并模拟前缀缓存复用。计算加权输入量时，每个未缓存输入 token 的权重为 1，每个从缓存读取的 token 的权重为 0.1。

| 后续步数 | 历史记录处理方式 | 模型调用次数 | 总输入 token | 未缓存输入 token | 加权输入量 |
|---:|---|---:|---:|---:|---:|
| 4 | 保留 | 6 | 25,286 | 5,266 | 7,268 |
| 4 | 编辑 | 9 | 20,530 | 6,966 | 8,322 |
| 16 | 保留 | 18 | 97,728 | 6,686 | 15,790 |
| 16 | 编辑 | 21 | 54,730 | 8,580 | 13,195 |

后续只有 4 步时，编辑虽然减少了总输入，但中断了部分前缀缓存的复用，还增加了模型调用，使加权输入量上升 14.5%。后续有 16 步时，更多请求受益于缩短的历史记录。在相同的缓存权重下，总输入减少了 44.0%，加权输入量减少了 16.4%。

```pwsh
node --import ./test/dsh-loader.mjs ./test/benchmark-demo.mjs
```
## 致谢

本项目是 Freehand 设计在 DeepSeek Harness 上的独立实现，参考了以下两个项目：

- **[Microsoft FreeHand](https://github.com/microsoft/FreeHand)**（MIT，Microsoft）——本插件所实现的设计来源：只提供一个 Shell 工具和一段简短的 persona 提示词，由模型自己编辑工作记忆，并用计量器报告上下文、开销与耗时。本插件的压缩默认值（`thresholdRatio: 0.9`、`headroomTokens: 16384`、`retainTokens: 20000`）沿用其官方策略，以便两者行为可比。
- **DeepSeek Harness**（`@deepseek-ai/dsh-*`、`@deepseek-ai/cordis`、`@deepseek-ai/schemastery`，MIT，DeepSeek）——本插件所接入的预设注册表、会话日志、压缩协议、工具服务与 token 计量器。

本仓库未包含 FreeHand 的源代码，只重新实现了其设计。本项目与 Microsoft、DeepSeek 无隶属关系，未获其赞助或背书；“Freehand” 一词仅用于说明所遵循的设计。图标与 [`docs/`](./docs) 下的图示均为本项目原创。

## 许可证

MIT，详见 [LICENSE](./LICENSE)。版权所有 (c) 2026 minttttt 与 dsh-freehand 贡献者。

Microsoft FreeHand 与 DeepSeek Harness 分别由其项目以 MIT 许可发布。