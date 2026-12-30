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

  it('allows better discards without retaining them', () => {
    const rows = [run(1), run(2, { status: 'discard', metric: 70, commit: null })]
    expect(validateLedger([...rows, run(3, { metric: 90 })], cfg)).toEqual([])
    expect(validateLedger([...rows, run(3)], cfg)[0]?.code).toBe('keep_without_improvement')
  })

  it('requires the first keep to beat the noop baseline, not a later remeasurement', () => {
    const baseline = run(1, { status: 'noop', commit: null })
    const repeat = run(2, { status: 'noop', metric: 50, commit: null })
    expect(validateLedger([baseline, repeat, run(3, { metric: 90 })], cfg)).toEqual([])
    expect(validateLedger([baseline, run(2)], cfg)[0]?.code).toBe('keep_without_improvement')
    const higher = { ...cfg, direction: 'higher' as const }
    expect(validateLedger([baseline, run(2, { metric: 90 })], higher)[0]?.code).toBe('keep_without_improvement')
  })

  it('resets numbering, direction and the retained value at each config row', () => {
    const rows = [
      run(1, { metric: 10 }),
      { type: 'config', segment: 2, name: 'score', metricName: 'score', direction: 'higher' } as const,
      run(1, { segment: 2, metric: 2 }),
      run(2, { segment: 2, metric: 3 }),
    ]
    expect(validateLedger(rows, cfg)).toEqual([])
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
