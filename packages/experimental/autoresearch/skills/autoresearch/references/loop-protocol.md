# Trial protocol

Compare each candidate with the best retained value in the current segment, starting with the measured baseline. Keep the workload, inputs, and repetition count comparable.

## Read the measurement

The built-in evaluator stops at the first nonzero exit, timeout, or missing finite primary metric. Do not average partial results. For a successful group, use the returned median. Optional checks run once after all samples pass. `duration_ms` sums the time spent on the samples that ran; `checks.duration_ms` reports check time separately.

## Record a decision

Use the returned `outcome` to choose a status. Call `log_experiment` before making another change. State the change in `description` and any reason for rejecting it in `asi.rollback`. Put extra observations in `asi`, not `metrics`. For a `keep` with `constraints`, the evaluator must measure each constrained metric for both the baseline and the candidate.

| Result | Status | Effect |
|---|---|---|
| Benchmark error, timeout, or missing primary metric | `crash` | Roll back the candidate. |
| Benchmark passed but the check ran and failed | `checks_failed` | Roll back even if the metric improved. |
| Successful measurement without a code change | `noop` | Record the baseline or remeasurement without a commit. |
| Strict improvement with passing checks and acceptable trade-offs | `keep` | Commit the candidate. |
| Any other successful trial, including an improvement rejected for complexity or a secondary regression | `discard` | Roll back the candidate. |

`noop` neither consumes an iteration nor resets consecutive failures. A discarded improvement does not become the best result. If you revisit a rejected idea, explain what changed and optionally record the prior run in `asi.revisits_run`.

## Recover or stop

- On a benchmark or check failure, inspect the corresponding output before retrying. A tool error without a measurement is not a `crash` to log.
- If a measurement is missing, stale, or belongs to another session, verify the checkout and measure the intended candidate again. Never reuse numbers from the ledger.
- If a frozen file changes, both running and logging are blocked. Stop and investigate. Do not edit hashes or overwrite a user change. A deliberately changed benchmark needs a new segment and baseline.
- If Git fails, inspect the working tree and the ledger before retrying. Do not assume that a commit or rollback succeeded.
- Stop at the target, iteration cap, consecutive failure limit, plateau, or explicit finish. Do not run a confirmation trial in a stopped segment.
