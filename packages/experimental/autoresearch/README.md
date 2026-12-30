---
description: "Autonomous metric-driven experiment loop service, native tools, guardrails, slash command, bundled skills, and RSI extension seams."
kind: "package-reference"
---

# @muou000/dsh-autoresearch

English | [中文](README.zh.md)

## Summary

`@muou000/dsh-autoresearch` provides a native DeepSeek Harness implementation of the autoresearch autonomous experiment loop. Each Session resolves its own project and research directory (`workingDir` in `.auto/config.json`), runs benchmarks through a pluggable `AutoresearchEvaluator` seam, commits or reverts changes through a pluggable `AutoresearchWorkspaceIsolation` seam, protects frozen benchmark scripts with a monotonic `ctx.tools.guard()` rule, injects ledger memory on `agent/pre-step`, and continues unfinished loops on `agent/turn-stopping`.

## Table of Contents

- [Use this package](#use-this-package)
- [Configuration](#configuration)
- [RSI Extension Seams](#rsi-extension-seams)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount `@muou000/dsh-autoresearch` directly or enable `@muou000/dsh-autoresearch-bundle`.

Import experiment helpers such as `readLedger` and `parseMetricLines` from `@muou000/dsh-autoresearch/api`. Keep plugin registration, `AutoresearchService`, `AutoresearchError`, and type imports at the package root.

```yaml
- id: autoresearch
  name: '@muou000/dsh-autoresearch'
```

### Native tools

- `init_experiment` — start or advance a segment in `.auto/log.jsonl`. Defaults to `worktree` isolation, automatically creating or entering a linked Git worktree when not already in one (pass `isolation_mode: "in-place"` to operate in the current checkout).
- `run_experiment` — execute the benchmark command (with `repeat` median aggregation, drift detection, `.auto/measure.*` lock, `.auto/checks.*` backpressure, and `before.*` hook).
- `log_experiment` — audit invariants, commit on `keep` or roll back otherwise, automatically persist `worktree` and `branch` when running in a linked worktree alongside optional RSI lineage fields (`parentRunId`, `agentSessionId`, `evaluator`), and run `after.*` hook.
- `export_dashboard` — write static `autoresearch-dashboard.html` and start a per-workspace loopback live SSE dashboard server.
- `clear_experiments` — delete `.auto/log.jsonl` while preserving scripts and charter.
- `finalize_experiments` — pure Node/TS split of kept commits into non-overlapping topic branches (`autoresearch/<goal>/NN-<slug>`).

### Slash command

- `/autoresearch [<goal>]` — arm and start or resume the loop (creates or enters an isolated linked worktree for fresh sessions when `defaultIsolationMode` is `worktree`).
- `/autoresearch --in-place [<goal>]` — start a session directly in the current checkout without creating a worktree.
- `/autoresearch --worktree [<name>] [<goal>]` — explicitly create or enter the named worktree before starting or resuming.
- `/autoresearch worktree [status|exit|<name>]` — inspect registered worktrees, leave the current linked worktree back to its source checkout, or enter/create a worktree with `.auto/` scaffolding synced.
- `/autoresearch status | off | on | export | clear | finalize [<groups.json>]` — deterministic management without spending a model turn.

<a id="configuration"></a>
## Configuration

| Field | Default | Meaning |
|---|---|---|
| `maxIterations` | `20` | Default segment iteration cap (overridable via `.auto/config.json`). |
| `consecutiveFailures` | `3` | Consecutive failure threshold before suggesting stop. |
| `benchmarkTimeoutMs` | `600000` | Default wall-clock timeout for benchmark commands. |
| `checksTimeoutMs` | `300000` | Default wall-clock timeout for `.auto/checks.*`. |
| `hookTimeoutMs` | `30000` | Default wall-clock timeout for `.auto/hooks/before.*` and `after.*`. |
| `plateauWindow` | `5` | Trailing valid-run window for plateau detection. |
| `plateauMinImprovement` | `0.01` | Minimum relative improvement over the plateau window. |
| `autoContinue` | `true` | Enable bounded continuation on `agent/turn-stopping`. |
| `maxAutoContinuations` | `20` | Maximum consecutive automatic continuations per user prompt. |
| `defaultIsolationMode` | `'worktree'` | Default isolation mode (`'worktree'` or `'in-place'`) for new segments. |
| `worktreeDirectory` | `'.agents/worktrees'` | Relative pool directory used by the native `git worktree` fallback. |
| `worktreeNamePrefix` | `'autoresearch-'` | Prefix for automatically generated worktree branch and directory names. |

<a id="rsi-extension-seams"></a>
## RSI Extension Seams

`getState` returns `AutoresearchSessionState`, reconstructed from the experiment ledger. `resolvedConfig` exposes the validated `AutoresearchResolvedConfig`. The package also exports these types as `SessionState` and `ResolvedConfig`, respectively.

`AutoresearchService` accepts two built-in `IsolationMode` values: `worktree` and `in-place`. An explicit choice overrides `isolationMode` in `.auto/config.json`, which overrides `defaultIsolationMode`. `registerEvaluator` accepts an `AutoresearchEvaluator` to run benchmarks. `registerIsolation` accepts an `AutoresearchWorkspaceIsolation` to inspect the checkout, commit changes, and roll them back. Each registration returns a Cordis disposer that restores the previous provider with the same `id`, if any.

`getWorktreeInfo` returns `WorktreeInfo` for a Git checkout or `null` outside one. `ensureWorktree` returns a `WorktreeSessionResult` identifying the path, branch, backend, whether it created the worktree, and which files it synced. `exitWorktree` returns a `WorktreeExitResult` with the path, branch, repository root, and backend. Both operations use `@deepseek-ai/dsh-experimental-worktree` (`ctx.worktrees`) when mounted and native Git otherwise.

`InitExperimentInput` starts a segment, `RunExperimentInput` specifies the benchmark command, and `LogExperimentInput` records the outcome. To split kept commits, pass a `FinalizeGroupsSpec` with ordered groups and their last commits to `finalizeExperiments`. The `FinalizeResult` lists the topic branches, base, goal, original branch, and merge base.

<a id="model-experience"></a>
## Model Experience

### Experiment tools

#### What the model sees

With `ctx.tools` mounted, the model can call `init_experiment`, `run_experiment`, `log_experiment`, `export_dashboard`, `clear_experiments`, and `finalize_experiments`.

#### Token effect

Each request that advertises the tools carries their six definitions. Calls add arguments and results whose size depends on the operation and its output.

#### KV Cache effect

The definitions stay stable across trials. Changing which tools the request advertises can invalidate the cached prefix from the tool list onward.

### Ledger summaries and continuation

#### What the model sees

Unless the loop is off, the `agent/created` hook injects a hint when `.auto/log.jsonl` exists. Once a configured segment has runs, `agent/pre-step` appends a summary on entry. With `autoContinue` enabled, `agent/turn-stopping` can steer the agent to continue until a stop condition, plateau, or continuation limit. These messages carry source `autoresearch`.

#### Token effect

The hint appears once at agent creation. Each eligible step adds a summary, and each automatic continuation adds a prompt. A user message resets the `maxAutoContinuations` counter.

#### KV Cache effect

The plugin appends messages instead of rewriting earlier turns. Updated results change the new summary, not the preceding request prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Session-level worktree isolation** — `worktree` runs the segment in one linked Git worktree and refuses to commit or roll back in the main checkout. It does not create parallel worktrees per trial or merge results from multiple agents.
- **Evaluators** — only `shell-script` ships with the plugin. DSH benchmarks and child-DSH evaluations require a separate provider registered with `registerEvaluator`.
- **Single-checkout `git add -A` inside active checkout** — unrelated dirty files outside `.auto/` in the active checkout (or worktree) are committed on `keep`; start each session on a clean baseline commit.

-----

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer context — click to expand</summary>

None.

</details>
