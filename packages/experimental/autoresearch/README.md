---
description: "Autonomous metric-driven experiment loop service, native tools, guardrails, slash command, bundled skills, and RSI extension seams."
kind: "package-reference"
---

# @muou000/dsh-autoresearch

## Summary

`@muou000/dsh-autoresearch` provides a native DeepSeek Harness implementation of the autoresearch autonomous experiment loop. Each Session resolves its own project and research directory (`workingDir` in `.auto/config.json`), runs benchmarks through a pluggable `AutoresearchEvaluator` seam, commits or reverts changes through a pluggable `AutoresearchWorkspaceIsolation` seam, protects frozen benchmark scripts with a monotonic `ctx.tools.guard()` rule, injects ledger memory on `agent/pre-step`, and continues unfinished loops on `agent/turn-stopping`.

## Table of Contents

- [Use this package](#use-this-package)
- [Configuration](#configuration)
- [RSI Extension Seams](#rsi-extension-seams)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

Mount `@muou000/dsh-autoresearch` directly or enable `@muou000/dsh-autoresearch-bundle`.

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

`AutoresearchService` registers both `in-place` and `worktree` isolation providers by default. When `@deepseek-ai/dsh-experimental-worktree` (`ctx.worktrees`) is mounted, `ensureWorktree` and `exitWorktree` delegate to it; otherwise they fall back cleanly to native `git worktree` commands. It also exposes `registerEvaluator(evaluator)` and `registerIsolation(isolation)` (both returning Cordis effect disposers that restore any previous provider with the same `id`) so Phase 2/3 extensions can plug in DSH benchmark evaluators, custom isolation strategies, and child-DSH evaluation harnesses without rewriting the ledger, audit, or tool layers.

<a id="model-experience"></a>
## Model Experience

When mounted with `ctx.tools` and `ctx.agents`, the model receives the six experiment tool schemas, session-start hints when `.auto/log.jsonl` exists, aggregated ledger memory appended on `agent/pre-step`, and bounded continuation steering on `agent/turn-stopping` while a loop is active and unpaused.

#### KV Cache effect

Tool declarations remain present while the plugin is mounted. Memory injection and continuation messages append after the reusable prefix without rewriting earlier turns.

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

- **Session/segment-level worktree isolation** — `worktree` isolation runs an entire segment inside one linked Git worktree (refusing to commit or roll back in the main checkout); per-trial parallel worktree fan-out and multi-agent merge orchestration are deferred to Phase 2/3.
- **No DSH benchmark / child-DSH evaluator yet** — only the cross-platform `shell-script` evaluator is bundled in Phase 1; DSH benchmark and child-DSH evaluators will attach via `registerEvaluator`.
- **Single-checkout `git add -A` inside active checkout** — unrelated dirty files outside `.auto/` in the active checkout (or worktree) are committed on `keep`; start each session on a clean baseline commit.
