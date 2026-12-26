---
name: autoresearch
description: Run an autonomous metric-driven experiment loop in DeepSeek Harness. Set a goal and a mechanical metric, then iterate: modify code, run the benchmark, keep improvements, revert regressions, and repeat using native autoresearch tools.
---

# Autoresearch

Set a goal, pick a mechanical metric, and let the loop iterate. The native DSH `autoresearch` tools own timing, metric parsing, Git commit/revert, ledger auditing, dashboards, and topic-branch finalization; you choose the hypotheses and make the code changes.

## Security invariants (never violate)

1. **Never modify `.auto/measure.*` or `.auto/checks.*`**: the metric and correctness gate are frozen. The monotonic `ctx.tools.guard()` hook denies writes to them across `write`, `edit`, `str_replace_editor`, and `apply_patch`.
2. **Never run arbitrary commands through `run_experiment` when `.auto/measure.*` exists**: it accepts only invocations of the frozen benchmark script (cross-platform: `.sh`, `.ps1`, `.mjs`, `.ts`, `.js`, `.cmd`, `.bat`).
3. **Never keep a run whose correctness checks failed.**
4. **Only touch files inside the agreed scope**; one focused change per experiment.
   4b. **Benchmark drift**: if `run_experiment` returns `benchmark_drift: true`, a frozen script changed or was deleted since session start, so metrics are no longer comparable. Start a new segment with `init_experiment` or confirm the change with the user.
5. **Do not call experiment tools without a session**: the `tools/pre-execute` gate denies them when `.auto/log.jsonl` is absent. Start with `/autoresearch <goal>`.
6. Pause automatic continuation and resume hints with `/autoresearch off`; resume with `/autoresearch` or `/autoresearch on`.

## Session state (all under `.auto/`)

- `log.jsonl`: append-only ledger of `config`, `run`, and `hook` rows (single source of truth). Optional RSI fields (`parentRunId`, `worktree`, `branch`, `agentSessionId`, `evaluator`) stay omitted in single-agent linear mode.
- `prompt.md`: session charter (goal / metric / scope / Off Limits / What's Been Tried).
- `measure.mjs` / `measure.sh` / `measure.ps1`: frozen benchmark printing `METRIC name=value` lines. Prefer `.mjs` for cross-platform Windows + POSIX portability.
- `checks.mjs` / `checks.sh` / `checks.ps1`: optional frozen correctness gate run after a passing benchmark.
- `config.json`: optional per-project overrides (`maxIterations`, `consecutiveFailures`, `workingDir`, `isolationMode`, `auditBypass`, `autoresearchOff`).
- `ideas.md`: optional hypothesis backlog.

## Native tools

- `init_experiment` — start or advance a segment (defaults to `isolation_mode: "worktree"`, creating or entering a linked Git worktree when not already in one; supports optional `worktree_name`, `worktree_from`, `isolation_mode`, and `evaluator`).
- `run_experiment` — run the benchmark (`repeat: 1-10` returns median metric) and optional correctness gate.
- `log_experiment` — audit and record the outcome (`keep` commits with `experiment:` prefix; `discard`/`crash`/`checks_failed` roll back while preserving `.auto/`; automatically records `worktree` and `branch` when in a linked worktree and supports optional `parent_run_id`).
- `export_dashboard` — write `autoresearch-dashboard.html` and start a per-workspace loopback live SSE dashboard server.
- `clear_experiments` — delete `.auto/log.jsonl` while preserving scripts and charter.
- `finalize_experiments` — pure Node/TS split of kept commits into non-overlapping topic branches (`autoresearch/<goal>/NN-<slug>`).

## Commands

- `/autoresearch <goal>` — arm and start or resume the loop (creates or enters an isolated worktree for fresh sessions by default).
- `/autoresearch --in-place <goal>` — start directly in the current checkout without creating a worktree.
- `/autoresearch --worktree [<name>] <goal>` — explicitly create or enter the named worktree before starting or resuming.
- `/autoresearch worktree [status|exit|<name>]` — inspect worktrees, return to the source checkout, or enter/create a worktree with `.auto/` scaffolding synced.
- `/autoresearch status` — print current segment metrics and worktree isolation state without a model turn.
- `/autoresearch off` / `/autoresearch on` — pause or resume auto-continuation and hints.
- `/autoresearch export` — export static HTML and ensure the live dashboard URL is running.
- `/autoresearch clear` — reset `.auto/log.jsonl`.
- `/autoresearch finalize [<groups.json>]` — split kept commits into clean topic branches.

## The loop

1. Read `.auto/prompt.md` and the injected ledger memory. Check whether the latest result invalidates a previous discard's `asi.rollback` reason; if retrying a discarded idea, set `asi.revisits_run: <run number>`.
2. Make **one focused change** inside the agreed scope.
3. Call `run_experiment` (use `repeat: 3` for noisy metrics and log `median_metric`).
4. Call `log_experiment` with `asi: { hypothesis, next_action_hint, rollback }`.
   - Keep only when improved and checks passed.
   - Ledger invariants are enforced before any Git write.
5. Respect `confidence`, `plateau`, and `doom_loop`:
   - low confidence (`red`/`yellow`) → re-measure with `repeat: 3` before stacking structural changes.
   - `plateau: true` → confirm with `repeat: 3`, start a new segment, or summarize.
   - `doom_loop: true` → switch to a structurally different direction.
6. When finished, run `/autoresearch export` and optionally `/autoresearch finalize`.

## Iteration hooks (optional)

Place `before.*` or `after.*` (`.mjs`, `.ts`, `.js`, `.ps1`, `.sh`, `.cmd`, `.bat`) under `.auto/hooks/` (fail-open, 30s timeout, stdout ≤ 8KB → `before_steer` / `after_steer`). See the `autoresearch-hooks` skill for the payload contract.

## Unattended runs

DeepSeek Harness provides native bounded same-session continuation on `agent/turn-stopping` (controlled by `autoContinue` and `maxAutoContinuations` in plugin config). For long-running cross-turn schedules, use DSH's native `schedule_create` / `schedule_list` / `schedule_edit` tools only when the user explicitly authorizes unattended operation. See `references/unattended.md`.

## References

- Setup guide: `references/setup-guide.md`
- Full loop protocol: `references/loop-protocol.md`
- Unattended continuation: `references/unattended.md`
