---
name: autoresearch
description: "Use the native DeepSeek Harness experiment tools to measure a baseline, try focused changes, and keep or revert them against a fixed benchmark."
---

# Autoresearch

Use this workflow for a user-authorized optimization with a reproducible metric. Agree on scope, success criteria, and a budget. `keep` creates a Git commit; `discard`, `crash`, and `checks_failed` roll back candidate changes. Do not run trials alongside unrelated edits or if the user prohibits these Git operations.

## Start or resume

1. Check the active worktree, `.auto/prompt.md`, and the latest segment in `.auto/log.jsonl` if present. Resume only an unfinished segment for the same task. Never open another segment to bypass a stop condition.
2. For a new segment, follow [Setup](references/setup-guide.md). Reuse a clean linked Git worktree. Before `init_experiment`, prepare `.auto/measure.*` for the built-in evaluator, optional `.auto/checks.*`, and any extra fixed inputs under `.auto/`. Pass their paths in `benchmark_files` and the numeric threshold in `target` when applicable.
3. If the segment has no baseline, call `run_experiment` before editing code. Record a successful baseline with `log_experiment` using `status: "noop"` and a description. Stop if the baseline meets the target. If it fails, log the measured failure and diagnose it before trying changes.

## Run one trial at a time

1. Choose one hypothesis from the results so far. Edit only the agreed files. Never change the benchmark, checks, or declared inputs in an active segment.
2. Call `run_experiment`. Omit `command` for the built-in evaluator. Use the same `repeat` count as the baseline for noisy workloads. Do not edit the candidate between measurement and logging.
3. Call `log_experiment` with the returned `measurement_id`, a short `description`, and the appropriate [status](references/loop-protocol.md). You can omit the ID to use the latest measurement in this session and checkout. Omit `metric` and `metrics`; never invent or substitute values. If a tool error produced no measurement, resolve it before logging.
4. Keep only a strict improvement that passes checks and meets the other requirements. Discard an improvement if it adds too much complexity or regresses another metric. Use `crash` for benchmark errors and `checks_failed` only for an actual check failure.
5. Set `finish: true` on the last log call when ending early. Stop when `stop_reason` is non-null, including when the baseline reaches the target. Report the baseline, best retained value, kept changes, and reason for stopping.

Use the normal DSH tool loop. For work spanning turns, see [Continuation and Goal](references/unattended.md). Export a dashboard, clear history, split commits into branches, or schedule work only on explicit request.

A local dashboard and ledger disappear with a temporary worktree. For durable delivery, offer `/autoresearch export --archive` before worktree cleanup. It copies both to a fresh directory in the primary checkout; do not write there without permission.

For optional `.auto/hooks/before.*` and `.auto/hooks/after.*` scripts, load the `autoresearch-hooks` skill.
