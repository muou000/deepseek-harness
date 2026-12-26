# Autoresearch

Autonomous metric-driven experiment loop for DeepSeek Harness.

## Highlights

- **Native DSH tools**: `init_experiment`, `run_experiment`, `log_experiment`, `export_dashboard`, `clear_experiments`, and `finalize_experiments`.
- **Per-Session isolation**: no process-global `cwd` or dashboard server singleton.
- **Cross-platform Windows support**: pure Node/TS `finalize`, `.mjs`/`.ps1`/`.sh` script dispatch, Git Bash lookup, and `taskkill` process-tree cleanup.
- **Worktree isolation by default**: runs new experiment segments in linked Git worktrees, delegating to `@deepseek-ai/dsh-experimental-worktree` when mounted and falling back to native `git worktree`, while syncing `.auto/` scaffolding and recording `worktree`/`branch` in `.auto/log.jsonl`.
- **RSI extension seams**: pluggable `AutoresearchEvaluator` and `AutoresearchWorkspaceIsolation` providers, plus optional DAG/worktree/agent fields in `.auto/log.jsonl`.
