---
name: autoresearch-hooks
description: Author cross-platform iteration hooks (.auto/hooks/before.* and after.*) for the DeepSeek Harness autoresearch plugin, including stdin/stdout contract, fail-open semantics, and testing.
---

# Writing autoresearch hooks

The loop runs optional `before.*` (before each benchmark) and `after.*` (after each `log_experiment`) scripts from `.auto/hooks/`. Supported extensions in priority order: `.sh`, `.ps1`, `.mjs`, `.ts`, `.js`, `.cmd`, `.bat`. On Windows and POSIX alike, prefer `.mjs` so hooks run directly under Node with zero shell dependencies.

## Contract

| Field | `before.*` | `after.*` |
|---|---|---|
| Trigger | before each benchmark in `run_experiment` | after each committed row in `log_experiment` |
| stdin (one JSON line) | `{ event: "before", cwd, next_run, last_run, session }` | `{ event: "after", cwd, run_entry, session }` |
| stdout | returned as `before_steer` (advisory) | returned as `after_steer` (advisory) |
| Limits | 30s default timeout (`hookTimeoutMs`), 8KB stdout cap, **fail-open** | same |

Every execution appends a `{ type: "hook", stage, exit_code, duration_ms, stdout_bytes, timed_out }` entry to `.auto/log.jsonl`.

## Guidelines

- Print nothing when there is nothing actionable to say.
- Keep one concern per hook (anti-repetition reminder, learnings journal, winner tag, notification).
- On POSIX, mark `.sh` hooks executable (`chmod +x`). On Windows, `.mjs`/`.ps1`/`.cmd`/`.bat` scripts are runnable as regular files.
- Smoke-test locally with a mock JSON payload piped to `node .auto/hooks/before.mjs`.
- Treat `*_steer` output as advisory input; errors surface as `[before hook exited N] ...` and never abort the experiment loop.
