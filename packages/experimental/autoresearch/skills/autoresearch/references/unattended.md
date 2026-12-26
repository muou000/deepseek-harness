# Unattended runs in DeepSeek Harness

DeepSeek Harness supports two layers of bounded autonomous continuation:

1. **In-turn / same-session continuation**: the plugin's `agent/turn-stopping` hook automatically steers the next iteration while the segment has not reached `maxIterations`, `consecutiveFailures`, or `plateau`, bounded by `maxAutoContinuations` (default `20`). User turns reset the counter; `/autoresearch off` pauses continuation immediately.
2. **Cross-turn scheduled wakeups**: when the user explicitly requests scheduled/overnight runs ("run overnight", "无人值守跑"), create a bounded recurring schedule using DSH's `schedule_create` tool (never unprompted).

## Wake prompt template (self-contained)

```text
[autoresearch wake] Automated continuation turn:
1. If `.auto/log.jsonl` exists and `.auto/config.json` does not set "autoresearchOff": true, continue the autoresearch loop using `.auto/prompt.md` and the injected ledger memory.
2. If the session is inactive, paused, or finished, respond "idle-wake: no active experiment loop" and stop.
3. Do not clear or finalize the session without a user turn.
```

## Cleanup

In a user turn (when pausing with `/autoresearch off`, clearing with `/autoresearch clear`, or finalizing), use `schedule_list` and `schedule_edit` to pause or remove any remaining `[autoresearch wake]` tasks.
