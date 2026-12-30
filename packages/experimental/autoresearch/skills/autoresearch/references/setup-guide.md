# Set up a segment

A segment compares candidates against one baseline with a fixed workload, primary metric, and direction. Use a new segment for a new comparison.

## Choose the checkout

- Start from a clean Git checkout with a commit. If there are unrelated changes, stop and ask the user how to preserve them. Never stash, commit, or remove them as part of setup.
- Default `worktree` isolation reuses the current linked worktree or enters one for the experiment. Do not nest worktrees. Use `isolation_mode: "in-place"` only when the user wants commits and rollbacks in the current checkout.
- Prepare files in the experiment directory. If you switch checkouts, verify the scripts and data there, especially extra inputs. Do not assume that the new worktree has a copy of every local file.

## Define the benchmark before initialization

1. Record the objective, editable files, exclusions, validation criteria, and budget in `.auto/prompt.md`.
2. For the built-in evaluator, create one `.auto/measure.*` script, such as `.auto/measure.mjs`. Run the real workload with fixed arguments and inputs. Print a finite `METRIC name=value` line on each run, for example `METRIC time_ms=10`. The name must match `metric_name` exactly. Emit any secondary metrics on separate lines.
3. If correctness can be checked independently, add `.auto/checks.*` (for example, `.auto/checks.mjs`) that exits nonzero on failure. Keep generated outputs out of the candidate diff.
4. Call `init_experiment` with `name`, `metric_name`, and `direction` (`lower` or `higher`). Set an optional numeric `target` in the same units. For example, `metric_name: "time_ms"`, `direction: "lower"`, and `target: 5` mean at most 5 ms. List additional fixed files as an array of relative paths, such as `benchmark_files: [".auto/data.json"]`, if the workload uses them.

## Measure the unchanged code

Call `run_experiment` with `{}` or, for a noisy workload, `{ "repeat": 3 }`. The built-in evaluator runs the frozen entry point directly. Do not supply a different command or append arguments. A custom evaluator may need `command`.

After a successful measurement and any checks, immediately call `log_experiment` with `{ "status": "noop", "description": "baseline" }` in the same session. Confirm the baseline and check whether it already meets the target. If it does, report it and stop. Otherwise follow the [trial protocol](loop-protocol.md).
