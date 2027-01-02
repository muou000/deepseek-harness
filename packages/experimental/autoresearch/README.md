---
description: "Compare code changes against a fixed benchmark, commit improvements, and roll back rejected trials in a Git worktree."
kind: "package-reference"
---

# @muou000/dsh-autoresearch

English | [中文](README.zh.md)

## Summary

Use Autoresearch when you can measure success and want to try one code change at a time. Start from a clean Git worktree and measure the unchanged code first. Each trial either commits an improvement or rolls back the candidate. A target and iteration limits tell you when to stop.

## Table of Contents

- [Use this package](#use-this-package)
- [Configuration](#configuration)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Install the external `@muou000/dsh-autoresearch-bundle` in your profile or mount `@muou000/dsh-autoresearch` directly.

```yaml
- id: autoresearch
  name: '@muou000/dsh-autoresearch'
```

Start with `/autoresearch <goal>`. By default, Autoresearch reuses the current linked Git worktree or creates one from the main checkout. Use `/autoresearch --in-place <goal>` only if you want commits and rollbacks in the current checkout. Keep unrelated edits out of the experiment directory.

### Measure a baseline

Each segment in `.auto/log.jsonl` compares trials against one baseline. Set up the benchmark in the experiment directory before changing code.

1. For the built-in evaluator, create `.auto/measure.*` (for example, `.auto/measure.mjs`) that prints a finite `METRIC name=value` for each run. Add `.auto/checks.*` if you need a separate correctness check.
2. Call `init_experiment` with the exact `metric_name` and `direction` (`lower` or `higher`). Optionally set a numeric `target` and list extra fixed inputs under `.auto/` in `benchmark_files`, for example `[".auto/data.json"]`. If the scripts or declared inputs change, the plugin blocks both measurement and logging.
3. Call `run_experiment` on unchanged code. Omit `command` for the built-in evaluator: it runs the frozen script without extra arguments. Log a successful baseline with `log_experiment` using `status: "noop"` and `description: "baseline"`.

### Evaluate a change

Make one change and call `run_experiment` again. With `repeat` (1–10), the built-in evaluator stops at the first error, timeout, or missing primary metric. If all samples succeed, it returns the median and runs any checks once. `duration_ms` sums the measurement times; `checks.duration_ms` reports check time separately.

Call `log_experiment` before editing again. Pass the latest `measurement_id` from `run_experiment` or omit it to use the latest result in the same session and checkout. Optional `metric` and `metrics` can only confirm measured values. Put other observations in `asi`. If the candidate changes during or after measurement, inspect it and measure again.

| Status | When to use it | Git effect |
|---|---|---|
| `keep` | The change beats the best retained value, passes checks, and meets any secondary constraints. | Commit |
| `discard` | Reject a successful trial, even an improvement, for example because of complexity or a secondary regression. | Roll back |
| `crash` | The benchmark failed, timed out, or did not report the primary metric. | Roll back |
| `checks_failed` | The benchmark passed but a correctness check ran and failed. | Roll back |
| `noop` | Record a baseline or verification on unchanged code. | None |

`noop` neither consumes an iteration nor resets consecutive failures. Only retained improvements count toward progress. Stop when `stop_reason` is non-null: the baseline or a kept value reached the target, the iteration or consecutive failure limit was reached, progress plateaued, or you passed `finish: true` on the last decision. A stopped segment cannot resume.

### Slash command

- `/autoresearch` starts or resumes an unfinished experiment. If the segment has stopped, the command reports status. Use `/autoresearch <new goal>` for a new segment or `/autoresearch status` to inspect progress without starting work.
- `/autoresearch off` pauses automatic continuation; `/autoresearch on` allows it again. Neither wakes the session nor disables explicit tool calls.
- `/autoresearch worktree status` lists worktrees. To switch, leave the current linked worktree with `/autoresearch worktree exit`, then use `/autoresearch --worktree <name> <goal>` from the source checkout.
- `/autoresearch export` writes `autoresearch-dashboard.html` on demand and starts a live dashboard on the loopback interface. `/autoresearch clear` deletes the ledger but leaves the scripts and `.auto/prompt.md`.
- `/autoresearch export --archive` saves the ledger and static dashboard in a fresh `.auto/exports/` subdirectory in the primary checkout. It starts no server. Use it before removing a temporary worktree.
- `/autoresearch finalize <groups.json>` splits kept commits into topic branches with non-overlapping files. Without a file, `/autoresearch finalize` asks the agent to group the commits.

-----

<a id="configuration"></a>
## Configuration

Use the normal DSH tool loop for trials and [Goal](../../goal/goal/README.md) for a long-running objective. `autoContinue` defaults to `false`. Set it to `true` to allow brief prompts after progress in the current turn, up to `maxAutoContinuations`.

The project’s `.auto/config.json` can set `workingDir`, `maxIterations`, and `consecutiveFailures`. An explicit `isolation_mode` overrides project `isolationMode`, which overrides plugin `defaultIsolationMode`. See the [configuration catalog](../../../docs/config-catalog.md#muou000dsh-autoresearch) and [defaults](src/service.ts).

-----

<a id="understand-the-implementation"></a>

<a id="rsi-extension-seams"></a>
## Understand the implementation

For desktop development in a trusted checkout with built dependencies, run `node packages/experimental/autoresearch/dev/build.mjs` from the repository root. Disable other Autoresearch copies and install the printed directory with `link:` in Plugins. The development build and `autoresearch-watch` check types with the repository’s selected TypeScript compiler. The watcher rebuilds on startup and when `src` changes. Changes to the output reload the service across the profile. A failed build preserves the running version. See `.artifacts/dsh-autoresearch/dev/status.json` for the latest result. Disable the watcher before switching to untrusted code or running an experiment that must not be interrupted.

<details>
<summary>Experiment state and extension points — click to expand</summary>

Import experiment helpers such as `readLedger` and `parseMetricLines` from `@muou000/dsh-autoresearch/api`. Keep plugin registration, `AutoresearchService`, `AutoresearchError`, and type imports at the package root.

`getState` rebuilds segment state from the [ledger](src/ledger.ts). The [service](src/service.ts) checks the branch, revision, and frozen inputs against the segment and ties the latest [measurement](src/measurement.ts) to the current candidate. An unlogged result is held in memory: measure again after a service restart.

`registerEvaluator` supplies an `AutoresearchEvaluator` for measurements. `registerIsolation` supplies an `AutoresearchWorkspaceIsolation` for inspection, commits, and rollbacks. Disposing a registration restores the previous provider with the same `id`, if any. Worktree operations prefer `ctx.worktrees` when available and otherwise use native Git. `/autoresearch` reuses checkout paths only within a single command. A new worktree must finish checking out files and copying missing `.auto/` inputs before the command queues the model turn.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Setup](skills/autoresearch/references/setup-guide.md) — prepare the benchmark and baseline.
- [Trial protocol](skills/autoresearch/references/loop-protocol.md) — handle failures and stale measurements.
- [Iteration hooks](skills/autoresearch-hooks/SKILL.md) — run optional scripts before measurement and after logging.

-----

<a id="model-experience"></a>
## Model Experience

### Experiment tools

#### What the model sees

With `ctx.tools` mounted, the model can call `init_experiment`, `run_experiment`, `log_experiment`, `export_dashboard`, `clear_experiments`, and `finalize_experiments`. The [tool results](src/tools.ts) include the outcome and `measurement_id` after measurement, then the baseline, best kept value, attempts, and `stop_reason` after logging.

#### Token effect

Each request that advertises the tools carries their six definitions. Calls add arguments and results whose size depends on the operation and its output.

#### KV Cache effect

The definitions stay stable across trials. Changing which tools the request advertises can invalidate the cached prefix from the tool list onward.

### Commands and continuation

#### What the model sees

An explicit [start or resume command](src/commands.ts) supplies task and segment context. With `autoContinue` enabled, a successful `log_experiment` in the current turn can trigger this prompt at turn end for an unfinished segment: `Continue only if another focused experiment is worthwhile. Otherwise summarize and stop.`

#### Token effect

Starting or resuming adds task context once. Each continuation adds one short prompt. Ordinary steps do not receive repeated ledger summaries.

#### KV Cache effect

The plugin appends messages without rewriting the previous request prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Shared checkout** — Git operations cover staged, unstaged, and non-ignored untracked candidate files in the experiment directory, excluding `.auto/` and the dashboard. Unrelated edits there can be committed or rolled back with the trial.
- **Isolation** — trials share one worktree per segment. The plugin does not merge parallel trials from different agents.
- **Evaluators** — only `shell-script` ships with the plugin. DSH benchmarks and child-DSH evaluations require a separate provider registered with `registerEvaluator`.

-----

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer context — click to expand</summary>

None.

</details>
