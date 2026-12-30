---
description: "按指标运行自主实验，提供原生工具、保护规则、斜杠命令、内置技能和 RSI 扩展接口。"
kind: "package-reference"
---

# @muou000/dsh-autoresearch

[English](README.md) | 中文

## 概述

`@muou000/dsh-autoresearch` 在 DeepSeek Harness 中按指标自动迭代实验。每个会话独立确定项目与研究目录（`.auto/config.json` 中的 `workingDir`），通过 `AutoresearchEvaluator` 运行基准测试，并通过 `AutoresearchWorkspaceIsolation` 提交或回滚改动。`ctx.tools.guard()` 的单调规则保护已冻结的基准脚本。插件在 `agent/pre-step` 时注入实验记录，在 `agent/turn-stopping` 时继续未完成的循环。

## 目录

- [使用本包](#use-this-package)
- [配置](#configuration)
- [RSI 扩展接口](#rsi-extension-seams)
- [模型体验](#model-experience)
- [已知限制与待办工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

直接挂载 `@muou000/dsh-autoresearch`，或启用 `@muou000/dsh-autoresearch-bundle`。

从 `@muou000/dsh-autoresearch/api` 导入 `readLedger` 和 `parseMetricLines` 等实验辅助函数。插件注册、`AutoresearchService`、`AutoresearchError` 和类型导入仍使用包根入口。

```yaml
- id: autoresearch
  name: '@muou000/dsh-autoresearch'
```

### 原生工具

- `init_experiment` — 在 `.auto/log.jsonl` 中开始新的实验阶段。默认使用 `worktree` 隔离；若尚未处于关联的 Git 工作树中，则自动创建或进入工作树。传入 `isolation_mode: "in-place"` 可直接使用当前检出目录。
- `run_experiment` — 执行基准命令，支持取 `repeat` 次结果的中位数、检测基准漂移、锁定 `.auto/measure.*`、执行 `.auto/checks.*` 检查和 `before.*` 钩子。
- `log_experiment` — 核查实验约束，结果为 `keep` 时提交，否则回滚。在关联工作树中自动记录 `worktree` 和 `branch`，还可记录 RSI 的来源字段（`parentRunId`、`agentSessionId`、`evaluator`），随后执行 `after.*` 钩子。
- `export_dashboard` — 写入静态页面 `autoresearch-dashboard.html`，为当前工作区在本机回环地址启动通过 SSE 实时更新的看板服务。
- `clear_experiments` — 删除 `.auto/log.jsonl`，保留脚本和实验任务说明。
- `finalize_experiments` — 用 Node 和 TypeScript 将保留的提交拆分到互不重叠的主题分支（`autoresearch/<goal>/NN-<slug>`）。

### 斜杠命令

- `/autoresearch [<goal>]` — 启用并开始或恢复实验循环。若 `defaultIsolationMode` 为 `worktree`，则为新会话创建或进入隔离的关联工作树。
- `/autoresearch --in-place [<goal>]` — 直接在当前检出目录中开始会话，不创建工作树。
- `/autoresearch --worktree [<name>] [<goal>]` — 在开始或恢复实验前，创建或进入指定名称的工作树。
- `/autoresearch worktree [status|exit|<name>]` — 查看已注册的工作树，从当前关联工作树返回原检出目录，或进入或创建工作树并同步 `.auto/` 下的初始文件。
- `/autoresearch status | off | on | export | clear | finalize [<groups.json>]` — 直接执行管理操作，无需调用模型。

<a id="configuration"></a>
## 配置

| 字段 | 默认值 | 含义 |
|---|---|---|
| `maxIterations` | `20` | 每个实验阶段的默认迭代上限，可在 `.auto/config.json` 中覆盖。 |
| `consecutiveFailures` | `3` | 连续失败达到该次数时建议停止。 |
| `benchmarkTimeoutMs` | `600000` | 基准命令的默认超时时间（毫秒）。 |
| `checksTimeoutMs` | `300000` | `.auto/checks.*` 的默认超时时间（毫秒）。 |
| `hookTimeoutMs` | `30000` | `.auto/hooks/before.*` 和 `after.*` 的默认超时时间（毫秒）。 |
| `plateauWindow` | `5` | 用于判断是否进入平台期的最近有效运行次数。 |
| `plateauMinImprovement` | `0.01` | 平台期检测窗口内的最低相对改进幅度。 |
| `autoContinue` | `true` | 在 `agent/turn-stopping` 时启用有次数限制的续跑。 |
| `maxAutoContinuations` | `20` | 每条用户提示允许连续自动续跑的次数上限。 |
| `defaultIsolationMode` | `'worktree'` | 新实验阶段的默认隔离模式（`worktree` 或 `in-place`）。 |
| `worktreeDirectory` | `'.agents/worktrees'` | 使用原生 `git worktree` 时存放工作树的相对目录。 |
| `worktreeNamePrefix` | `'autoresearch-'` | 自动生成的工作树分支名和目录名的前缀。 |

<a id="rsi-extension-seams"></a>
## RSI 扩展接口

`getState` 返回从实验账本重建的 `AutoresearchSessionState`。`resolvedConfig` 提供经过校验的 `AutoresearchResolvedConfig`。包也分别以 `SessionState` 和 `ResolvedConfig` 导出这两个类型。

`AutoresearchService` 内置两种 `IsolationMode`：`worktree` 和 `in-place`。显式指定的模式优先于 `.auto/config.json` 中的 `isolationMode`，后者优先于 `defaultIsolationMode`。`registerEvaluator` 接收运行基准测试的 `AutoresearchEvaluator`。`registerIsolation` 接收检查检出目录、提交和回滚改动的 `AutoresearchWorkspaceIsolation`。每次注册都返回一个 Cordis 清理函数，调用后会恢复此前具有相同 `id` 的提供方（如有）。

`getWorktreeInfo` 在 Git 检出目录中返回 `WorktreeInfo`，否则返回 `null`。`ensureWorktree` 返回 `WorktreeSessionResult`，列出路径、分支、后端、是否新建工作树和同步的文件。`exitWorktree` 返回 `WorktreeExitResult`，包含路径、分支、仓库根目录和后端。两项操作都优先使用已挂载的 `@deepseek-ai/dsh-experimental-worktree`（`ctx.worktrees`），未挂载时使用原生 Git。

`InitExperimentInput` 用于启动实验阶段，`RunExperimentInput` 指定基准命令，`LogExperimentInput` 记录实验结果。要拆分保留的提交，请向 `finalizeExperiments` 传入 `FinalizeGroupsSpec`，其中按顺序列出各组及其最后一次提交。返回的 `FinalizeResult` 列出主题分支、基线、目标、原分支和合并基点。

<a id="model-experience"></a>
## 模型体验

### 实验工具

#### 模型看到的内容

挂载 `ctx.tools` 后，模型可调用 `init_experiment`、`run_experiment`、`log_experiment`、`export_dashboard`、`clear_experiments` 和 `finalize_experiments`。

#### Token 影响

每次向模型提供这些工具的请求都包含六项工具定义。调用时还会增加参数和结果，长度取决于具体操作及其输出。

#### KV Cache 影响

各次试验的工具定义保持不变。如果请求中的可用工具发生变化，缓存可能从工具列表处开始失效。

### 实验记录摘要和续跑

#### 模型看到的内容

未关闭循环时，若存在 `.auto/log.jsonl`，`agent/created` 钩子会注入提示。已配置的实验阶段有运行记录后，`agent/pre-step` 在进入步骤时追加摘要。启用 `autoContinue` 后，`agent/turn-stopping` 可提示智能体继续，直到满足停止条件、进入平台期或达到续跑上限。这些消息的来源均为 `autoresearch`。

#### Token 影响

智能体创建时仅提示一次。每个符合条件的步骤增加一条摘要，每次自动续跑增加一条提示。收到用户消息时，`maxAutoContinuations` 计数器清零。

#### KV Cache 影响

插件追加消息，不改写以往回合。最新结果仅影响新摘要，不改变之前的请求前缀。

## 已知限制与待办工作

<a id="known-limitations-and-deferred-work"></a>

- **会话级工作树隔离** — `worktree` 在同一个关联的 Git 工作树中运行整个实验阶段，拒绝在主检出目录中提交或回滚。它不会为每次试验创建并行工作树，也不会合并多个智能体的结果。
- **评估器** — 插件仅内置 `shell-script`。要使用 DSH 基准或子 DSH 评估，需通过 `registerEvaluator` 另行注册提供方。
- **在当前检出目录中执行 `git add -A`** — `keep` 会一并提交当前检出目录或工作树内 `.auto/` 之外的无关改动。开始会话前，请确认已有基线提交且工作区干净。

-----

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者上下文 — 点击展开</summary>

无。

</details>
