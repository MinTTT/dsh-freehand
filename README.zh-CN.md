# `@minttttt/dsh-freehand` — 适用于 DeepSeek Harness 的 Freehand 原型

[English](./README.md) | **简体中文**

[![DSH 兼容性测试](https://github.com/MinTTT/dsh-freehand/actions/workflows/compatibility.yml/badge.svg?branch=main)](https://github.com/MinTTT/dsh-freehand/actions/workflows/compatibility.yml)

Freehand 是 DeepSeek Harness（DSH）的可选插件包。它借鉴了 Microsoft FreeHand 的核心设计：模型通过 Shell 执行任务，并**通过上下文控制自主管理当前工作上下文**，决定哪些历史记录需要保留、哪些可以压缩成笔记。[Microsoft FreeHand 项目](https://github.com/microsoft/FreeHand)

会话开始时，完整的工作历史都在上下文里。随着工作推进，由模型自己决定保留什么：把已完成且冗长的交互替换成自己写的简短笔记，并可随时回读原文。原文不会被删除，因为完整日志仍可按 `seq` 寻址——压缩节省的是上下文 token，而不是历史记录。

## 安装

Freehand `0.3.2` 已在 DSH `0.2.2-rc.5`、`0.3.0-rc.5` 和 `0.4.0-rc.1` 上通过测试。

在 DSH 中打开 **插件 → 添加插件**，输入 `@minttttt/dsh-freehand`，选择安装并启用，然后新建会话，在预设选择器中选择 **Freehand**。如果之前安装了开发版 `@local/dsh-freehand`，请先停用旧包，再启用新包。两者都注册名为 `freehand` 的预设。

要在**发现**页浏览 Freehand，请先在插件页启用**自定义插件索引**，再进入**发现 → 添加索引源**，填入[Freehand 索引地址](https://raw.githubusercontent.com/MinTTT/dsh-freehand/main/index.json)。

在 npm 项目中，运行 `npm install @minttttt/dsh-freehand` 即可安装。也可运行 `npm install github:MinTTT/dsh-freehand#v0.3.2` 安装带版本标签的 GitHub 版本。要在 DSH 中使用预设，请通过插件页启用。[npm 软件包](https://www.npmjs.com/package/@minttttt/dsh-freehand)

## 功能

安装插件包后，即可选用 **Freehand** Agent 预设（ID 为 `freehand`）。DSH 自带的 `standard`、`ptc`、`minimal` 和 `cordis` 预设仍可照常使用。

1. **简短的系统提示词**。一个小型兼容 persona 分区适配器说明模型如何执行任务并通过上下文控制管理当前工作上下文；关闭可选功能时仍保持完整提示词。
2. **一个 Shell 工具**。Windows 使用 `pwsh`（`@deepseek-ai/dsh-tool-pwsh`），POSIX 系统使用 `bash`（`@deepseek-ai/dsh-tool-bash`）。Shell 命令不会自动转为后台任务，预设也会屏蔽继承的全局工具。
3. **一个 `context` 工具**。`@minttttt/dsh-freehand/context-control` 提供三种操作。
   - `context(action="list")` 列出当前上下文中的条目，显示事件序号 `seq`、角色或类型、预估 token 数、保护状态和内容预览，同时标出可完整替换的区间及当前上下文用量。
   - `context(action="replace", start=<seq>, end=<seq>, note="...")` 用模型写的简短笔记替换一段已完成的历史记录。区间内的工具调用与结果必须完整配对。DSH 依次写入 `compaction/start`、`compaction/summary`、带有 `surfaceOp: { op: 'replace', startSeq, endSeq }` 的 `user/message` 和 `compaction/end`。下一次模型请求只携带这段记录的笔记，完整原文仍可用于回放、Web 界面展示、会话恢复和分叉。
   - `context(action="read", seq=<seq>, offset=..., limit=...)` 按序号和范围读取当前会话中任一事件的原文片段，包括已被笔记替换的内容。
4. **上下文压缩后端**。`@minttttt/dsh-freehand/compaction` 在预设独立的 `compaction` 作用域中运行。默认采用类似官方 FreeHand 的自动策略：`auto: true`、`thresholdRatio: 0.9`、`headroomTokens: 16384`、`retainTokens: 20000`。DSH 在模型请求前检查上下文压力，达到触发阈值时压缩较早的历史，保留最近 20,000 token 的原文，并预留 16,384 token 的余量；服务提供方确认上下文溢出时仍会尝试恢复。模型仍可通过 `context(replace)` 主动做更细粒度的替换，用户也可手动执行 `/compact`。
5. **上下文用量提示**。Shell 输出会附带一行用量信息，让模型看到本次操作后上下文占用了多少空间，例如 `[freehand] context ~X / Y tokens (Z%) | N surface items`。
默认工具面仍然是 Shell 加 `context`。Freehand 的设置页可从两处进入：**Settings → Freehand**（DSH 设置侧边栏），或在 **Plugins → Freehand context preset** 中点击 `freehand-settings` 行跳转到该设置页。设置页会读取 DSH 宿主当前提供的工具，以带功能说明的分组复选框展示：每个已连接的 MCP 服务对应一项 **MCP server: `<名称>`**，DSH 工具按所属包名（例如 `@deepseek-ai/dsh-tool-agent-team`）归类。页面还提供 **启用子智能体** 开关。更改会在点击 **保存** 后生效。

```yaml
config:
  presetId: freehand
  additionalTools:
    - read
    - write
    - edit
    - apply_patch
    - glob
    - grep
```

`additionalTools` 会在平台 Shell 和 `context` 的基础上扩展允许列表。这里填写的是模型可见的工具名，因此对应的 DSH 工具插件必须已经由宿主或本预设加载。这样暴露的工具仍是独立的 DSH 调用，每个结果都会作为单独的会话事件记录。

原生 Freehand 的提示词面同样默认拒绝继承：即使启用了计划模式或目标，也不会继承普通全局插件的提示词分区。所选附加工具只提供工具定义与说明，不会同时引入提供方的提示词。Freehand 自身的 Shell 和已启用子智能体的指引会保留；此边界仅作用于原生 Freehand 及其子智能体，不影响其他预设或 Freehand PTC。

Microsoft FreeHand 的单工具模式使用 Shell 来批量执行。模型生成包含多个命令的 Shell 脚本，再由一次 Shell 调用执行它。DSH 工具属于进程内的结构化能力，Shell 脚本不会自动获得这些工具。需要批量调用结构化 DSH 工具时，应使用 DSH 的 PTC `run_code` 注册表。它只暴露一个程序入口，并在 TypeScript 程序中以 `tools.<name>(args)` 的形式提供选定工具。这是另一种执行模式，需要额外的 DSH 运行时组件。
本仓库将这种模式作为独立的实验性 **Freehand PTC** 预设提供。它是原生 Freehand 中更侧重编程调用、能力更丰富的对应模式：上下文控制通过 `tools.context` 提供，并与其他 `tools.*` 绑定并存。PTC 保留动态生成的 SDK 和提供方指引，不采用原生 Freehand 的提示词隔离边界。宿主发布可选的 PTC 注册表时，该预设会自动出现在 DSH 预设选择器中。较旧的 DSH 宿主会保留普通 `Freehand` 预设，并跳过这个实验性条目。

此时模型只会看到 `run_code`。例如，程序可以通过 `inspect(await tools.grep({ pattern: 'TODO', path: '.' }))` 在一次外层工具调用中运行选定的绑定。独立调用可根据 `maxParallelSubCalls` 并行，存在依赖关系的调用则使用 `await` 排序。每个嵌套调用仍会经过 DSH 的工具流水线和策略钩子。Freehand PTC 使用宿主提供的可选 PTC 注册表和 TypeScript 运行时。DSH 从 `0.2.3-alpha.3` 开始提供该注册表。

### 计划模式与目标

这两个功能默认均**关闭**，并由 **Freehand** 和 **Freehand PTC** 共用设置。打开 **插件 → Freehand context preset → Configure Freehand context preset**（也可从 **设置 → Freehand** 进入），开启 **启用计划模式** 或 **启用目标**，再点击 **Save**。界面提供英文和中文标签。

- **计划模式**加入 DSH 的 `/plan` 命令与计划指引。模型通过 `exit_plan_mode` 提交完整 Markdown 计划，你可以批准或要求修改；PTC 中该工具通过 `run_code` 调用。关闭开关会移除此预设中的命令、指引和工具，但保留会话日志中的模式状态。
- **目标**加入 `/goal` 和模型工具 `get_goal`、`create_goal`、`update_goal`。宿主负责持久状态和自动续轮。目标可以在后续轮次中继续工作而无需再次人工输入，请仅在需要此行为时启用。PTC 通过 SDK 绑定提供工具，而不是允许直接调用这些工具。
- 关闭 **目标** 会停止此预设的自动续轮，但**不会删除或暂停持久目标**。需要继续时，请重新启用开关，再执行 `/goal resume`。用户通过 `/goal pause` 明确暂停的目标仍只能由用户恢复。
- 开关只影响两个 Freehand 预设，不影响 Standard、PTC 或其他宿主预设。宿主必须提供 `ctx.goals` 和目标续轮驱动；官方 Web 配置已提供两者。缺少这些服务的无界面宿主无法仅通过此开关启用目标。

计划模式提供指引而不是沙箱。Freehand 的指引要求先进行只读调查并提交计划供审阅，实际工具权限仍由沙箱与审批策略控制。切换预设、智能体或分支时，模式和目标仍保存在会话日志中；新的会话启动边界会取消目标激活，必须明确恢复后才能继续自动工作。

## 启用子智能体

委派功能默认关闭。在 **设置 → Freehand** 中打开 **启用子智能体** 并点击 **保存**，两个预设都会在模型下一次请求时应用更改。从旧版升级后，请新建会话以使用新版预设。

在标准 DSH Web 配置中，Freehand 使用宿主的子智能体服务及其 `spawn` 和 `fork` 后端，仅在 Freehand 预设内加载 `subagent`、`subagent_fork`、`list_subagent_models`、`list_agents`、`send_message` 和 `wait_agent`。无需在宿主中全局启用这些工具。与 Web 预设一致，`interrupt_agent` 默认关闭。如果自定义宿主已提供委派工具，Freehand 会沿用宿主的选择，包括宿主已启用的 `interrupt_agent`。

在 Freehand PTC 中，模型只能直接调用 `run_code`。DSH 会在父智能体和子智能体的提示词中列出可用的 `tools.*` 函数签名。委派后端或已选 MCP 服务发生变化时，后续步骤会使用更新后的工具绑定。

## 工作流程

可编辑源文件：[`docs/freehand-workflow.drawio`](./docs/freehand-workflow.drawio)。第一页展示 Agent 循环；第二页展示 `context` 如何编辑工作上下文，同时会话日志仍按 `seq` 保留可回读的原始事件。

![Freehand agent loop](./docs/freehand-agent-loop.svg)

![Freehand context control](./docs/freehand-context-control.svg)

## 实现方式

**不需要让模型去编辑的新文件。** Freehand 没有引入任何笔记文件、暂存文件或旁路文件，Agent 也不会生成这类文件：笔记直接写进 DSH 本身就在维护的会话日志。这是有意为之——DSH 的既有设计已经提供了模型驱动上下文控制所需的全部机制，再建一套平行存储只会增加复杂度而没有收益。

### DSH 的既有设计为何已经够用

Freehand 的上下文控制模型所依赖的原语，DSH 均已提供，因此本插件只需把它们暴露成一个工具：

| Freehand 的需求 | DSH 已提供 |
|---|---|
| 记录一次编辑的持久位置 | 只追加的会话日志 |
| 让一段历史不再进入模型视野但不删除 | `surfaceOp: { op: 'replace', startSeq, endSeq }`，由日志推导 |
| 保证日志一致的事务 | `compaction/start` → `compaction/summary` → `user/message` → `compaction/end` 协议，自带锁 |
| 替换后仍能回读原文 | 基于完整日志的 `sessionQuery.readEvent()` 与 `traceEvent()` |
| 可安全替换的边界 | `toolPairingBalancedBefore()` / `toolPairingBalancedAfter()` |
| 让模型看到自身上下文压力 | `tokenMeter` 的计量与上下文压力 |

因此本插件只是在既有服务之上叠加三块薄层：`context` 工具、继承 `BasicCompactionEngine` 的 `FreehandCompactionEngine`，以及一段 persona 提示词。它没有定义自己的存储格式，`lib/` 也完全没有引入 `fs`、`path` 或 `os`（只用了 `node:crypto` 生成压缩 ID）。

与"让 Agent 自己维护一个笔记文件"相比，写入日志带来：

- **没有需要同步的两份状态。** 笔记与被它替换的事件在同一个同步 tick 内写入，不会各自漂移。
- **没有需要清理的残留。** 没有旁路文件、没有命名约定、工作区里不会留下过期笔记，会话结束后也不会有孤儿文件。
- **持久性直接继承。** 笔记与会话其余部分一样，能跨会话恢复、分叉并在 Web 界面展示，因为它就是普通的会话事件。
- **工作区文件面保持干净。** 工作上下文只通过 `context` 编辑，不经过 Shell，因此上下文控制永远不会与任务本身争抢文件。

### 一次替换做了什么

插件不做预先筛选。会话开始时工作上下文是完整的，模型逐字看到每一步。只有两种情况会让工作上下文变短，而且两者都不删除任何内容。

`context(replace)` 在同一个同步 tick 内追加四个事件：`compaction/start`、`compaction/summary`、带 `surfaceOp: { op: 'replace', startSeq, endSeq }` 的 `user/message`，最后是 `compaction/end`。笔记会存两份，面向不同的读取者：

| 事件 | 是否在工作上下文中 | 内容 |
|---|---|---|
| `compaction/summary` | 否 | 纯笔记，外加 `shadowedRange`、`shadowedSeqs`、`shadowedTokenCount`、`provider`、`model`，用于记账 |
| `user/message`（检查点） | 是 | 封装成 `[Context note replacing seqs X-Y ...]` 并包在 `<context-note>` 中的笔记，即模型读到的内容 |

DSH 仅根据日志推导工作上下文，因此替换是持久的状态变更，而不是每次请求时的过滤：之后每次请求都携带笔记、不再携带原文，跨会话恢复与分叉依然成立，即使插件未加载也如此。`compaction/*` 事件本身不是工作上下文事件，因此只留在日志里，不会进入模型请求。

### 90% 压力守卫

`FreehandCompactionEngine` 继承 `BasicCompactionEngine`，在 `agent/pre-step` 检查上下文压力。DSH `0.4.0-rc.1` 的触发阈值为 `floor(min(0.9 × contextWindow, contextWindow − 16384))`。测试过的 0.2 和 0.3 版本还会在第二项中扣除输出上限。

Freehand 以原始消息的形式保留最近约 20,000 个 token。在 DSH 0.4 上，Freehand 默认启用 `retainTail` 并将 `minSummaryTokens` 设为 12,288，在预留的 16,384 个 token 中留出四分之一以应对估算误差。一次额外的 `ctx.llm.stream()` 调用会将更早的历史压缩成 `<compacted-summary>` 检查点。原文仍保存在会话日志中。

### 回读原文

`context(read)` 针对完整日志而非工作上下文解析 `seq`，因此无论被替换过多少次，被遮蔽的事件都能读回；返回头会标明 `surface=... | replacedBy=... | replaces=[...]`。两类检查点都可按 `seq` 读取。

### 磁盘只增不减

全部状态都落在同一个文件 `~/.dsh/sessions/<项目>/<会话 ID>/session.v4.jsonl.zstd`，每行一个 JSON 事件。一次替换追加四个事件，不删除任何事件：替换一段 3,919 字节的区间后，日志反而增加约 1.3 kB。压缩节省的是上下文 token，不是存储空间。

## 保护机制与限制

- 原生 Freehand 的提示词隔离覆盖普通的提供方分区。DSH 会在预设的组装过滤器之前捕获全局 `complete: true` 分区，因此这类宿主级完整提示词覆盖与原生 Freehand 不兼容，必须移除或限制在其他作用域。
- 只有已完成且工具调用与结果完整配对的区间才能替换。`system/message`、`developer/message`、当前轮次中的用户请求以及正在执行的步骤均受保护。
- 替换后的预估 token 数必须少于原区间，计算时也计入笔记的封装开销。若不满足条件，工具会拒绝替换，保留原有上下文。
- 编辑较早的历史记录会让服务提供方的 KV 前缀缓存从第一条被替换的消息起失效。每一步都压缩一个小片段可能反而增加开销。在探索阶段产生大量冗余输出后，或在一个工作阶段结束时，集中压缩更有价值。
- `context(action="read")` 只能读取发起调用的会话。
- 90% 压力保护可以降低上下文窗口溢出的风险，但并不是服务提供方层面的绝对保证：单条消息过大、当前步骤无法安全切分或摘要生成失败时仍可能溢出。输出 token 截断是另一项限制，仍可能需要更大的输出预算或拆分任务。

## 验证结果

### 多缺陷基准测试

仓库现在包含一个兼容 Harbor 任务格式的紧凑调试任务，位于 [`benchmarks/tasks/checkpoint-cache`](./benchmarks/tasks/checkpoint-cache)。任务覆盖缓存版本隔离、过期边界和并发加载三个相互关联的缺陷，并通过隐藏检查器验证八个边界条件。

首轮矩阵使用 GPT-6.3 Astra、DeepSeek Flash 和 Kimi K3.1 Pro，在 Standard、Freehand Shell 和 Freehand PTC 三种模式下运行。每个单元都通过了 8/8 个隐藏检查。详细结果见 [`docs/benchmark-hard-task.md`](./docs/benchmark-hard-task.md)。
### 自动化集成测试

[DSH 兼容性测试](https://github.com/MinTTT/dsh-freehand/actions/workflows/compatibility.yml) 在 Windows 和 Ubuntu 上分别测试最低支持版本 `0.2.2-rc.5`、npm 的 `latest` 和 `next` 版本。每个任务都会记录实际安装的版本。向 `main` 推送代码或提交拉取请求时会自动运行测试，每周一新加坡时间 08:00 也会定期运行。还可点击 **Run workflow** 手动触发。`next` 测试失败时，拉取请求仅显示预警，`main` 分支的工作流则会标记为失败，方便维护者排查上游变更。

测试使用脚本驱动的模型适配器和真实的 DSH 智能体，覆盖两个预设的委派功能、子智能体收到的工具声明和工具提供方的动态变更。宿主提供可选的 PTC 注册表时，还会运行 PTC 测试。测试确认下一次模型请求会使用替换后的笔记，原始输出仍可回读，恢复或分叉会话后仍保留编辑结果。测试还覆盖无效替换的拒绝、已有笔记的再次合并、官方风格自动压缩默认值、上下文压力超过 90% 时的自动压缩、切换预设时的工具可见性、Shell 退出状态标记、token 计数，以及读取越界后的恢复。

```pwsh
node --import ./test/dsh-loader.mjs --test ./test/freehand.test.mjs
```

## 致谢

本项目是 Freehand 设计在 DeepSeek Harness 上的独立实现，参考了以下两个项目：

- **[Microsoft FreeHand](https://github.com/microsoft/FreeHand)**（MIT，Microsoft）——本插件所实现的设计来源：只提供一个 Shell 工具和一段简短的 persona 提示词，由模型自己编辑工作上下文，并用计量器报告上下文、开销与耗时。本插件的压缩默认值（`thresholdRatio: 0.9`、`headroomTokens: 16384`、`retainTokens: 20000`）沿用其官方策略，以便两者行为可比。
- **DeepSeek Harness**（`@deepseek-ai/dsh-*`、`@deepseek-ai/cordis`、`@deepseek-ai/schemastery`，MIT，DeepSeek）——本插件所接入的预设注册表、会话日志、压缩协议、工具服务与 token 计量器。

本仓库未包含 FreeHand 的源代码，只重新实现了其设计。本项目与 Microsoft、DeepSeek 无隶属关系，未获其赞助或背书；“Freehand” 一词仅用于说明所遵循的设计。图标与 [`docs/`](./docs) 下的图示均为本项目原创。

## 许可证

MIT，详见 [LICENSE](./LICENSE)。版权所有 (c) 2026 minttttt 与 dsh-freehand 贡献者。

Microsoft FreeHand 与 DeepSeek Harness 分别由其项目以 MIT 许可发布。
