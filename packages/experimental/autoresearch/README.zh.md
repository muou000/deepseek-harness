---
description: "在 Git worktree 中用固定基准比较代码改动，提交改进，回滚未采纳的方案。"
kind: "package-reference"
---

# @muou000/dsh-autoresearch

[English](README.md) | 中文

## 概述

如果能用指标衡量效果，可以用 Autoresearch 逐项试验代码改动。先在干净的 Git worktree 中测量未修改的代码。每次试验后，提交有效的改进或回滚本次改动。可用目标值和迭代上限控制何时停止。

## 目录

- [使用本包](#use-this-package)
- [配置](#configuration)
- [了解实现](#understand-the-implementation)
- [深入阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与待办工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在当前配置中安装外部插件包 `@muou000/dsh-autoresearch-bundle`，或直接挂载 `@muou000/dsh-autoresearch`。

```yaml
- id: autoresearch
  name: '@muou000/dsh-autoresearch'
```

用 `/autoresearch <goal>` 开始实验。Autoresearch 默认复用当前关联的 Git worktree。若在主检出目录中启动，会新建一个关联 worktree。只有希望在当前检出目录中提交和回滚时，才使用 `/autoresearch --in-place <goal>`。不要在实验目录内混入无关改动。

### 测量基线

`.auto/log.jsonl` 中每个实验阶段都有独立的基线。修改代码前，先在实验目录中准备好基准。

1. 使用内置评估器时，请创建 `.auto/measure.*`（例如 `.auto/measure.mjs`），确保每次运行都按 `METRIC name=value` 格式输出有限数值。如需单独检查正确性，再创建 `.auto/checks.*`。
2. 调用 `init_experiment`，传入与输出完全一致的 `metric_name` 和优化方向 `direction`（`lower` 或 `higher`）。可选填数值目标 `target`，并用 `benchmark_files` 列出 `.auto/` 下其他固定输入文件，例如 `[".auto/data.json"]`。脚本或声明的输入发生变化时，插件会阻止测量和记账。
3. 对未修改的代码调用 `run_experiment`。内置评估器直接运行冻结的脚本，不附加参数，可省略 `command`。基线测量成功后，调用 `log_experiment`，传入 `status: "noop"` 和 `description: "baseline"`。

### 评估改动

每次只做一项改动，然后再次调用 `run_experiment`。设置 `repeat`（1–10）后，只要有一次运行报错、超时或缺少主指标，内置评估器就会停止。全部测量成功后，评估器返回中位数，并执行一次已配置的检查。`duration_ms` 为各次测量的总耗时，检查耗时单列在 `checks.duration_ms` 中。

再次修改前先调用 `log_experiment`。传入 `run_experiment` 返回的最新 `measurement_id`，或省略它以使用同一会话、同一检出目录中的最新结果。可选的 `metric` 和 `metrics` 只能用于核对实测值，其他观察记录在 `asi` 中。若候选改动在测量期间或测量后发生变化，请核对改动并重新测量。

| 状态 | 适用情况 | Git 操作 |
|---|---|---|
| `keep` | 优于已保留的最佳值，通过检查且满足附加指标约束。 | 提交 |
| `discard` | 测量成功但不采纳，即使主指标改善，也可因复杂度增加或附加指标退化而放弃。 | 回滚 |
| `crash` | 基准运行失败、超时或未输出主指标。 | 回滚 |
| `checks_failed` | 基准通过，但实际执行的正确性检查失败。 | 回滚 |
| `noop` | 对未改动的代码记录基线或复测结果。 | 无 |

`noop` 不占用迭代次数，也不重置连续失败次数。只有保留的改进才计入进度。`stop_reason` 非空时，当前阶段结束：基线或保留值已达标、迭代或连续失败次数达到上限、进入平台期，或最后一次记账时传入了 `finish: true`。已停止的阶段无法恢复。

### 斜杠命令

- `/autoresearch` 用于开始实验或恢复未完成的实验。阶段已停止时，仅显示状态。要开始新阶段，请用 `/autoresearch <new goal>`；只想查看进度时，请用 `/autoresearch status`。
- `/autoresearch off` 暂停自动续跑，`/autoresearch on` 重新允许自动续跑。两者都不会唤醒会话，也不限制显式工具调用。
- `/autoresearch worktree status` 列出 worktree。要切换 worktree，先用 `/autoresearch worktree exit` 退出当前关联的 worktree，再从原检出目录运行 `/autoresearch --worktree <name> <goal>`。
- `/autoresearch export` 按需写入 `autoresearch-dashboard.html`，并在回环地址启动实时看板。`/autoresearch clear` 删除实验记录，但保留脚本和 `.auto/prompt.md`。
- `/autoresearch export --archive` 在主检出目录的 `.auto/exports/` 下新建子目录，保存实验记录和静态看板，不启动服务器。请在删除临时工作树前执行。
- `/autoresearch finalize <groups.json>` 将保留的提交拆分到改动文件互不重叠的主题分支。不传文件时，`/autoresearch finalize` 会请 agent（智能体）对提交分组。

-----

<a id="configuration"></a>
## 配置

试验使用 DSH 的常规工具循环，长任务可用 [Goal](../../goal/goal/README.zh.md)。`autoContinue` 默认为 `false`。设为 `true` 后，插件可在当前轮次取得进展时发送简短提示，次数不超过 `maxAutoContinuations`。

项目的 `.auto/config.json` 可指定 `workingDir`、`maxIterations` 和 `consecutiveFailures`。显式传入的 `isolation_mode` 优先于项目的 `isolationMode`，后者优先于插件的 `defaultIsolationMode`。参见[配置目录](../../../docs/config-catalog.zh.md#muou000dsh-autoresearch)和[默认值](src/service.ts)。

-----

<a id="understand-the-implementation"></a>

<a id="rsi-extension-seams"></a>
## 了解实现

在可信且已构建依赖的仓库中开发桌面插件时，从仓库根目录运行 `node packages/experimental/autoresearch/dev/build.mjs`。停用其他 Autoresearch 副本，在插件页面用 `link:` 安装命令输出的目录。开发构建与 `autoresearch-watch` 使用仓库选定的 TypeScript 编译器检查类型。监听器在启动时及 `src` 变更时重新构建。产物变化会重载当前配置中所有会话共用的服务。构建失败时保留正在运行的版本。最近一次结果见 `.artifacts/dsh-autoresearch/dev/status.json`。切换到不可信代码或进行不可中断的实验前，请先停用监听器。

<details>
<summary>实验状态和扩展接口 — 点击展开</summary>

从 `@muou000/dsh-autoresearch/api` 导入 `readLedger` 和 `parseMetricLines` 等实验辅助函数。插件注册、`AutoresearchService`、`AutoresearchError` 和类型导入仍使用包根入口。

`getState` 从[实验记录](src/ledger.ts)重建阶段状态。[服务](src/service.ts)核对分支、版本和固定输入是否与当前阶段一致，并将最新的[测量结果](src/measurement.ts)与本次改动关联。未记账的结果仅保存在内存中，服务重启后需要重新测量。

用 `registerEvaluator` 注册负责测量的 `AutoresearchEvaluator`，用 `registerIsolation` 注册负责检查检出目录、提交和回滚的 `AutoresearchWorkspaceIsolation`。注销后会恢复此前具有相同 `id` 的提供方（如有）。worktree 操作优先使用 `ctx.worktrees`，未挂载时使用原生 Git。 `/autoresearch` 只在单次命令内复用检出路径。新建 worktree 时，命令会等文件检出并补齐缺少的 `.auto/` 输入后，再将模型任务加入队列。

</details>

-----

<a id="further-exploration"></a>
## 深入阅读

- [初始化](skills/autoresearch/references/setup-guide.md) — 准备基准和基线。
- [试验流程](skills/autoresearch/references/loop-protocol.md) — 处理故障和过期的测量结果。
- [迭代钩子](skills/autoresearch-hooks/SKILL.md) — 在测量前和记账后运行可选脚本。

-----

<a id="model-experience"></a>
## 模型体验

### 实验工具

#### 模型看到的内容

挂载 `ctx.tools` 后，模型可调用 `init_experiment`、`run_experiment`、`log_experiment`、`export_dashboard`、`clear_experiments` 和 `finalize_experiments`。[工具结果](src/tools.ts)在测量后包含运行结果和 `measurement_id`，在记账后包含基线、已保留的最佳值、尝试次数和 `stop_reason`。

#### Token 影响

每次向模型提供这些工具的请求都包含六项工具定义。调用时还会增加参数和结果，长度取决于具体操作及其输出。

#### KV Cache 影响

各次试验的工具定义保持不变。如果请求中的可用工具发生变化，缓存可能从工具列表处开始失效。

### 命令和续跑

#### 模型看到的内容

显式执行[开始或恢复命令](src/commands.ts)会提供任务和阶段上下文。启用 `autoContinue` 后，若当前轮次的 `log_experiment` 成功且阶段尚未结束，插件可在轮次结束时提示：`Continue only if another focused experiment is worthwhile. Otherwise summarize and stop.`

#### Token 影响

开始或恢复实验时增加一次任务上下文。每次续跑增加一条简短提示。普通步骤不会反复收到实验记录摘要。

#### KV Cache 影响

插件追加消息，不改写先前的请求前缀。

## 已知限制与待办工作

<a id="known-limitations-and-deferred-work"></a>

- **共用检出目录** — Git 操作涵盖实验目录中已暂存、未暂存和未被忽略的未跟踪候选文件，不含 `.auto/` 和看板。混入的无关改动可能随试验一同提交或回滚。
- **隔离** — 同一阶段的试验共用一个 worktree。插件不会合并不同 agent 并行试验的结果。
- **评估器** — 插件仅内置 `shell-script`。要使用 DSH 基准或子 DSH 评估，需通过 `registerEvaluator` 另行注册提供方。

-----

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者上下文 — 点击展开</summary>

无。

</details>
