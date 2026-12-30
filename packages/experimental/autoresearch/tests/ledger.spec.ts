import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { stopReason } from '../src/experiment.ts'
import {
  appendLedgerEntry,
  deltaFor,
  patchSessionConfig,
  readSessionConfig,
  rebuildState,
} from '../src/ledger.ts'
import { LOG_FILE } from '../src/paths.ts'
import { validateLedger } from '../src/validate.ts'

const dirs: string[] = []
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ar-ledger-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('ledger', () => {
  it('appends and rebuilds segments with optional RSI fields intact', () => {
    const cwd = tempDir()
    appendLedgerEntry(cwd, {
      type: 'config',
      segment: 1,
      name: 's1',
      metricName: 'time_ms',
      direction: 'lower',
      isolationMode: 'worktree',
      evaluator: 'shell-script',
    })
    appendLedgerEntry(cwd, {
      type: 'run',
      run: 1,
      status: 'keep',
      metric: 42,
      description: 'baseline',
      parentRunId: null,
      worktree: '.agents/worktrees/w1',
      branch: 'autoresearch/w1',
      agentSessionId: 'session-1',
    })
    appendLedgerEntry(cwd, {
      type: 'run',
      run: 2,
      status: 'keep',
      metric: 40,
      description: 'improved',
      parentRunId: 1,
    })

    const state = rebuildState(cwd, { maxIterations: 20 })
    expect(state.segment).toBe(1)
    expect(state.runs).toHaveLength(2)
    expect(state.baseline).toBe(42)
    expect(state.best).toBe(40)
    expect(state.config?.isolationMode).toBe('worktree')
    expect(state.runs[1]?.parentRunId).toBe(1)
    expect(state.runs[0]?.worktree).toBe('.agents/worktrees/w1')
    expect(deltaFor(state, 40)).toBe(2)
    expect(validateLedger(state.runs, state.config)).toEqual([])
  })

  it('tracks best only on kept runs and resets checks flag per run', () => {
    const cwd = tempDir()
    appendLedgerEntry(cwd, { type: 'config', segment: 1, name: 's', metricName: 'm', direction: 'lower' })
    appendLedgerEntry(cwd, { type: 'run', run: 1, status: 'keep', metric: 10 })
    appendLedgerEntry(cwd, { type: 'run', run: 2, status: 'checks_failed', metric: 5, checksFailed: true })
    expect(rebuildState(cwd).lastRunChecksFailed).toBe(true)
    expect(rebuildState(cwd).best).toBe(10)

    appendLedgerEntry(cwd, { type: 'run', run: 3, status: 'noop', metric: null })
    const afterNoop = rebuildState(cwd)
    expect(afterNoop.lastRunChecksFailed).toBe(false)
    expect(afterNoop.consecutiveFailures).toBe(1)
    expect(afterNoop.totalExperiments).toBe(2)
  })

  it('ignores failed metrics for baselines, targets and best results', () => {
    const cwd = tempDir()
    appendLedgerEntry(cwd, { type: 'config', segment: 1, name: 's', metricName: 'm', direction: 'higher', target: 5 })
    appendLedgerEntry(cwd, { type: 'run', run: 1, status: 'checks_failed', metric: 10 })
    const failed = rebuildState(cwd)
    expect(failed).toMatchObject({ baseline: null, best: null })
    expect(stopReason(failed, 2)).toBeNull()
    appendLedgerEntry(cwd, { type: 'run', run: 2, status: 'noop', metric: 2 })
    appendLedgerEntry(cwd, { type: 'run', run: 3, status: 'discard', metric: 6 })
    const discarded = rebuildState(cwd)
    expect(discarded).toMatchObject({ baseline: 2, best: null, consecutiveFailures: 2 })
    expect(stopReason(discarded, 3)).toBeNull()
    expect(stopReason(discarded, 2)).toMatch(/iteration/i)
    expect(stopReason(rebuildState(cwd, { consecutiveFailures: 2 }), 3)).toMatch(/consecutive failures/i)
    appendLedgerEntry(cwd, { type: 'run', run: 4, status: 'keep', metric: 5 })
    const kept = rebuildState(cwd)
    expect(kept).toMatchObject({ baseline: 2, best: 5, consecutiveFailures: 0 })
    expect(stopReason(kept, 4)).toMatch(/target/i)
  })

  it('stops when the noop baseline already meets a zero target', () => {
    const cwd = tempDir()
    appendLedgerEntry(cwd, { type: 'config', segment: 1, name: 's', metricName: 'm', direction: 'lower', target: 0 })
    appendLedgerEntry(cwd, { type: 'run', run: 1, status: 'noop', metric: -1 })
    const state = rebuildState(cwd)
    expect(state.totalExperiments).toBe(0)
    expect(stopReason(state, 1)).toMatch(/target/i)
  })

  it('replays legacy confidence snapshots without estimating confidence across revisions', () => {
    const cwd = tempDir()
    const confidence = { level: 'green' as const, value: 3 }
    appendLedgerEntry(cwd, { type: 'config', segment: 1, name: 's', metricName: 'm', direction: 'lower' })
    appendLedgerEntry(cwd, { type: 'run', run: 1, status: 'noop', metric: 10 })
    appendLedgerEntry(cwd, { type: 'run', run: 2, status: 'keep', metric: 7 })
    appendLedgerEntry(cwd, { type: 'run', run: 3, status: 'keep', metric: 6, confidence })
    const state = rebuildState(cwd)
    expect(state.lastRun?.confidence).toEqual(confidence)
    expect(state.confidence).toBeNull()
  })

  it('clears completion and segment statistics but keeps the total attempt count', () => {
    const cwd = tempDir()
    const options = { plateauWindow: 2 }
    appendLedgerEntry(cwd, { type: 'config', segment: 1, name: 's', metricName: 'm', direction: 'lower' })
    appendLedgerEntry(cwd, { type: 'run', run: 1, status: 'noop', metric: 100 })
    appendLedgerEntry(cwd, { type: 'run', run: 2, status: 'keep', metric: 99.8 })
    appendLedgerEntry(cwd, { type: 'run', run: 3, status: 'discard', metric: 40 })
    expect(stopReason(rebuildState(cwd, options), 10)).toMatch(/plateau/i)
    appendLedgerEntry(cwd, { type: 'run', run: 4, status: 'checks_failed', metric: 10, finished: true })
    expect(stopReason(rebuildState(cwd), 10)).toMatch(/finished/i)
    appendLedgerEntry(cwd, { type: 'config', segment: 2, name: 's2', metricName: 'n', direction: 'higher' })
    const next = rebuildState(cwd, options)
    expect(next).toMatchObject({
      segment: 2, runs: [], baseline: null, best: null, lastRun: null, lastRunChecksFailed: false,
      consecutiveFailures: 0, plateau: false, confidence: null, totalExperiments: 3,
    })
    expect(stopReason(next, 1)).toBeNull()
    appendLedgerEntry(cwd, { type: 'run', run: 1, status: 'keep', metric: 1 })
    expect(rebuildState(cwd)).toMatchObject({ baseline: 1, best: 1, totalExperiments: 4 })
  })

  it('reads and patches session config cleanly', () => {
    const cwd = tempDir()
    expect(readSessionConfig(cwd)).toEqual({})
    patchSessionConfig(cwd, { maxIterations: 7 })
    patchSessionConfig(cwd, { autoresearchOff: true })
    expect(readSessionConfig(cwd)).toEqual({ maxIterations: 7, autoresearchOff: true })
    expect(existsSync(join(cwd, LOG_FILE))).toBe(false)
  })
})
