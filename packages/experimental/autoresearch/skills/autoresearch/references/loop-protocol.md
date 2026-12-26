# Loop protocol

The contract for one experiment iteration and its failure modes in DeepSeek Harness.

## One iteration

1. **Review**: check the injected ledger memory and `git log --oneline -5`. Review `.auto/prompt.md` "What's Been Tried" and prior `asi.rollback` reasons before choosing the next hypothesis.
2. **Hypothesis**: state one focused idea. Prefer `asi.next_action_hint` from the previous `log_experiment` when helpful.
3. **Modify**: make one logical change inside the agreed scope.
4. **Run**: call `run_experiment`. Only `.auto/measure.*` runs when present.
5. **Decide**:
   - improved and checks passed → `log_experiment` with `status: "keep"` (auto-commits `experiment: <desc>`).
   - equal or worse → `status: "discard"` (reverts working tree, keeps `.auto/`).
   - non-zero exit or timeout → `status: "crash"` (metric stored as `null`, reverts working tree).
   - checks failed → `status: "checks_failed"` (never keep; reverts working tree).
   - no change made → `status: "noop"`.
6. **Log**: pass `asi: { hypothesis, next_action_hint, rollback }` so learnings survive reverts.
7. **Repeat** until iteration cap, consecutive failure threshold, or plateau.

## Noise and confidence

- For noisy metrics, run `run_experiment` with `repeat: 3` and log the returned `median_metric`.
- `red`/`yellow` MAD confidence improvements are directional: re-measure before stacking major refactors.
- When `plateau: true` (trailing 5 valid runs improved < 1%), confirm with `repeat: 3`, start a new segment via `init_experiment`, or wrap up.

## Failure handling

| Symptom | Handling |
|---|---|
| benchmark crashes | log `crash` (rolls back), inspect `output_tail` or `log_file` |
| checks fail | log `checks_failed` (rolls back), never keep |
| benchmark hangs | process tree killed at timeout (`taskkill` on Windows, process-group kill on POSIX); log `crash` |
| iteration cap reached | stop and summarize, or call `init_experiment` for a new segment |
| benchmark drift | start a new segment with `init_experiment` or confirm with the user |
