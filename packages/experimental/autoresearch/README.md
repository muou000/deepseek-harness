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

- `init_experiment` — start or advance a segment in `.auto/log.jsonl`.
- `run_experiment` — execute the benchmark command (with `repeat` median aggregation, drift detection, `.auto/measure.*` lock, `.auto/checks.*` backpressure, and `before.*` hook).
- `log_experiment` — audit invariants, commit on `keep` or roll back otherwise, persist optional RSI lineage fields (`parentRunId`, `worktree`, `branch`, `agentSessionId`, `evaluator`), and run `after.*` hook.
- `export_dashboard` — write static `autoresearch-dashboard.html` and start a per-workspace loopback live SSE dashboard server.
- `clear_experiments` — delete `.auto/log.jsonl` while preserving scripts and charter.
- `finalize_experiments` — pure Node/TS split of kept commits into non-overlapping topic branches (`autoresearch/<goal>/NN-<slug>`).

### Slash command

- `/autoresearch [<goal>]` — arm and start or resume the loop.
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

<a id="rsi-extension-seams"></a>
## RSI Extension Seams

`AutoresearchService` exposes `registerEvaluator(evaluator)` and `registerIsolation(isolation)` (both returning Cordis effect disposers) so Phase 2/3 extensions can plug in worktree-per-trial isolation, DSH benchmark evaluators, and child-DSH evaluation harnesses without rewriting the ledger, audit, or tool layers.

<a id="model-experience"></a>
## Model Experience

When mounted with `ctx.tools` and `ctx.agents`, the model receives the six experiment tool schemas, session-start hints when `.auto/log.jsonl` exists, aggregated ledger memory appended on `agent/pre-step`, and bounded continuation steering on `agent/turn-stopping` while a loop is active and unpaused.

#### KV Cache effect

Tool declarations remain present while the plugin is mounted. Memory injection and continuation messages append after the reusable prefix without rewriting earlier turns.

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

- **In-place isolation only in Phase 1** — the default `in-place` isolation provider commits and rolls back inside a single Git checkout; worktree-per-trial isolation for parallel multi-agent trials and safe self-modification of DSH/autoresearch is planned for Phase 2.
- **No DSH benchmark / child-DSH evaluator yet** — only the cross-platform `shell-script` evaluator is bundled in Phase 1; DSH benchmark and child-DSH evaluators will attach via `registerEvaluator`.
- **Single-checkout `git add -A`** — unrelated dirty files outside `.auto/` are committed on `keep`; start each session on a clean baseline branch.
