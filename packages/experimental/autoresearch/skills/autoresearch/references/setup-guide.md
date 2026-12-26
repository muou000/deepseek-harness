# Autoresearch setup guide

Turn a vague optimization goal into a reproducible, loopable experiment.

## 1. Pick a mechanical metric

- **Mechanical**: emitted as `METRIC name=value` lines.
- **Stable**: deterministic inputs and low variance.
- **Directional**: strictly `lower` or `higher` is better.

## 2. Create a frozen benchmark script

Prefer `.auto/measure.mjs` for cross-platform compatibility (works identically on Windows, macOS, and Linux):

```js
// .auto/measure.mjs
const started = performance.now()
// ... execute workload ...
const elapsed = performance.now() - started
console.log(`METRIC time_ms=${elapsed.toFixed(3)}`)
```

`.auto/measure.sh` (Git Bash on Windows) and `.auto/measure.ps1` (PowerShell) are also supported.

## 3. Create an optional correctness gate

Create `.auto/checks.mjs` (or `.sh`/`.ps1`) that exits non-zero when correctness regresses. Failing checks block `keep`.

## 4. Write `.auto/prompt.md`

Document the Goal, Metric, Files in scope, Off limits (including `.auto/measure.*` and `.auto/checks.*`), and a running "What's Been Tried" section.

## 5. Keep session state out of git

Add `.auto/` and `autoresearch-dashboard.html` to `.gitignore` so experiment commits contain only code changes.

## 6. Start the loop

1. Ensure the workspace is a clean Git repository (recommend `git checkout -b autoresearch/<tag>`).
2. Call `init_experiment` with `name`, `metric_name`, and `direction`.
3. Run a baseline pass (`run_experiment` → `log_experiment`).
4. Iterate one focused change at a time.
