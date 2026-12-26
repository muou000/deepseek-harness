import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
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
    expect(afterNoop.consecutiveFailures).toBe(0)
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
