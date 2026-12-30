# Continuation and Goal

Use the normal DSH tool loop for successive trials. Read the latest tool result; do not expect a ledger summary on every step.

For a long task, use DSH Goal when available and authorized. Keep the user’s objective distinct from the numeric `target` for one experiment segment. A segment that stops at a limit has not necessarily achieved the goal. Report any shortfall; do not restart the segment to consume another budget.

`autoContinue` defaults to `false`. When explicitly enabled, the plugin can send a short continuation prompt after progress in the current turn, subject to `maxAutoContinuations` and the segment’s stop conditions. `/autoresearch off` pauses plugin continuation; `/autoresearch on` permits it again. Neither wakes the session or changes Goal state.

When the user explicitly asks to resume, check the worktree, scope, and current segment before editing. A stopped segment stays stopped. Start a new comparison only for an authorized objective.

Create or change a schedule only if the user explicitly requests that schedule. Do not use recurring wakeups to drive an ordinary experiment.
