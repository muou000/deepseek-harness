import { describe, expect, it } from 'vitest'
import { validateLedger } from '../src/validate.ts'

const cfg = { segment: 1, direction: 'lower' as const }
const run = (n: number, over: Record<string, unknown> = {}) => ({
  type: 'run',
  run: n,
  segment: 1,
  status: 'keep',
  metric: 100,
  commit: 'abc1234',
  ...over,
})

describe('validateLedger', () => {
  it('accepts legal baseline, improvements, guarded discards, and noops', () => {
    const rows = [
      run(1, { metric: 100, commit: 'a' }),
      run(2, { metric: 90, commit: 'b' }),
      run(3, { status: 'discard', metric: 95, commit: null }),
      run(4, { status: 'checks_failed', metric: 80, commit: null }),
      run(5, { status: 'noop', metric: 80, commit: null }),
    ]
    expect(validateLedger(rows, cfg)).toEqual([])
  })

  it('flags keep without improvement and unguarded discarded improvement', () => {
    expect(validateLedger([run(1), run(2, { metric: 100 })], cfg)[0]?.code).toBe('keep_without_improvement')
    expect(validateLedger([run(1), run(2, { status: 'discard', metric: 90, commit: null })], cfg)[0]?.code).toBe('discarded_improvement')
  })

  it('flags event order, segment mismatch, missing config, and commit mismatch', () => {
    expect(validateLedger([run(1), run(3, { metric: 90 })], cfg).some(v => v.code === 'event_order')).toBe(true)
    expect(validateLedger([run(1), run(2, { segment: 2, metric: 90 })], cfg).some(v => v.code === 'event_order')).toBe(true)
    expect(validateLedger([run(1)], null).some(v => v.code === 'event_order')).toBe(true)
    expect(validateLedger([run(1), run(2, { status: 'discard', metric: 95, commit: 'bad' })], cfg).some(v => v.code === 'commit_field')).toBe(true)
  })

  it('supports higher-is-better direction', () => {
    const higher = { segment: 1, direction: 'higher' as const }
    expect(validateLedger([run(1, { metric: 10 }), run(2, { metric: 10 })], higher)[0]?.code).toBe('keep_without_improvement')
    expect(validateLedger([run(1, { metric: 10 }), run(2, { metric: 12 })], higher)).toEqual([])
  })
})
