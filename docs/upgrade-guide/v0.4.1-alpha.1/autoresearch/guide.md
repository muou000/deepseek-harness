---
kind: upgrade-guide
description: "Autoresearch requires a measured baseline and bound results, and automatic continuation is off by default."
---

# Bind autoresearch decisions to measurements

English | [中文](guide.zh.md)

## Change

DSH no longer ships Autoresearch. If you enabled the bundled version, install `@muou000/dsh-autoresearch-bundle` in your profile. Existing external installations need no action.

If you use `@muou000/dsh-autoresearch`, `log_experiment` now requires a result from `run_experiment` in the same session. Supplying numbers alone no longer works. The built-in evaluator runs a fixed benchmark instead of arbitrary commands. Existing `.auto/log.jsonl` records remain readable, but you must initialize a new segment if the old one lacks the benchmark binding.

`autoContinue` now defaults to `false` instead of `true`. The plugin no longer adds a ledger summary to every step. A stopped segment cannot resume.

## Migration

1. Use a clean Git worktree. Reuse an existing linked worktree or leave it with `/autoresearch worktree exit` before selecting another. If your scripts parse generated branch names, read `branch` from the tool result instead: generated names no longer include the task description.
2. For the built-in evaluator, create `.auto/measure.*` (for example, `.auto/measure.mjs`) and any optional `.auto/checks.*` before `init_experiment`. Move benchmark arguments into the script. List extra fixed inputs under `.auto/` in `benchmark_files`, for example `[".auto/data.json"]`. Initialize a new segment without clearing the ledger.
3. Before editing code, call `run_experiment` without `command` for the built-in evaluator. Log a successful baseline with `status: "noop"` and a description. Pass the returned `measurement_id` to `log_experiment` or omit it to use the latest measurement in the same session and checkout. Measure each change before logging it.
4. Remove `auditBypass` from `.auto/config.json`. Omit `metric` and `metrics` or supply only exact measured values. Record other observations in `asi`. Emit constrained secondary metrics in both the baseline and candidate runs: a missing value blocks `keep`.
5. Use the normal DSH tool loop, or Goal for a long task. To opt into short continuation prompts after progress, set `autoContinue: true` in the plugin configuration. `/autoresearch on` permits continuation but does not wake the session.
6. Use `attempts` for the iteration count and stop when `stop_reason` is non-null. To end a segment early, pass `finish: true` on its last `log_experiment` call. Remove dependencies on confidence ratings and `doom_loop`, and remove imports of `computeConfidence`, `confidenceForSegment`, `detectDoomLoop`, `directionLabel`, `hypothesesSimilar`, and `normalizeHypothesis` from `@muou000/dsh-autoresearch/api`.
7. Check `/autoresearch status` in the experiment worktree. Confirm that the new segment shows the measured baseline and that the baseline did not consume an iteration.
