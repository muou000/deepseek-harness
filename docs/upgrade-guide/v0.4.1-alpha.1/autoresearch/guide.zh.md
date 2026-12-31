---
kind: upgrade-guide
description: "Autoresearch 要求实测基线，并按测量结果记账，默认关闭自动续跑。"
---

# 按实测结果记录 Autoresearch 实验决策

[English](guide.md) | 中文

## 变更

DSH 不再随附 Autoresearch。若此前启用了内置版，请在当前配置中安装外部插件包 `@muou000/dsh-autoresearch-bundle`。已安装外部版的用户无需重复安装。

使用 `@muou000/dsh-autoresearch` 时，`log_experiment` 现在需要同一会话中 `run_experiment` 的实测结果，不能再只传入手填的数值。内置评估器只运行固定的基准脚本，不再接受任意命令。已有的 `.auto/log.jsonl` 记录仍可读取；如果旧阶段未绑定基准，必须初始化新阶段。

`autoContinue` 的默认值从 `true` 改为 `false`。插件不再每步追加实验记录摘要。已停止的阶段无法恢复。

## 迁移

1. 使用干净的 Git worktree。复用当前关联的 worktree，或先用 `/autoresearch worktree exit` 退出再选择其他 worktree。自动生成的分支名不再包含任务描述。若脚本依赖此命名方式，请改为读取工具结果中的 `branch`。
2. 若使用内置评估器，请在调用 `init_experiment` 前创建 `.auto/measure.*`（例如 `.auto/measure.mjs`）和可选的 `.auto/checks.*`，并把基准参数写入脚本。用 `benchmark_files` 列出 `.auto/` 下其他固定输入文件，例如 `[".auto/data.json"]`。直接初始化新阶段，无需清空实验记录。
3. 修改代码前先调用 `run_experiment`；内置评估器可省略 `command`。基线测量成功后，用 `status: "noop"` 和一行描述记账。向 `log_experiment` 传入返回的 `measurement_id`，或省略该字段以使用同一会话、同一检出目录中的最新测量结果。每次修改后都要先测量再记账。
4. 从 `.auto/config.json` 移除 `auditBypass`。省略 `metric` 和 `metrics`，或只传入与测量结果完全一致的值。其他观察记录在 `asi` 中。受约束的附加指标必须在基线和候选方案测量时都输出，缺少数值会阻止 `keep`。
5. 使用 DSH 的常规工具循环，长任务可用 Goal。若希望在本轮取得进展后收到简短的续跑提示，请在插件配置中设置 `autoContinue: true`。`/autoresearch on` 仅允许续跑，不会唤醒会话。
6. 从 `attempts` 读取迭代次数，在 `stop_reason` 非空时停止。若要提前结束阶段，最后一次调用 `log_experiment` 时传入 `finish: true`。不再依赖置信度评级和 `doom_loop`，并移除从 `@muou000/dsh-autoresearch/api` 导入的 `computeConfidence`、`confidenceForSegment`、`detectDoomLoop`、`directionLabel`、`hypothesesSimilar` 和 `normalizeHypothesis`。
7. 在实验 worktree 中运行 `/autoresearch status`，确认新阶段显示实测基线，且基线未占用迭代次数。
