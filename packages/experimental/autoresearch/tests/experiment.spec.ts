import { describe, expect, it } from 'vitest'
import {
  detectPlateau,
  isBetter,
  isStopReached,
  iterationCount,
  median,
  parseMetricLines,
  unwrapMeasureCommand,
} from '../src/experiment.ts'

describe('experiment helpers', () => {
  it('parses METRIC name=value lines with last-wins semantics', () => {
    const out = [
      'some log line',
      'METRIC time_ms=42',
      'METRIC time_ms=43',
      'METRIC bytes=128',
      'not a metric',
    ].join('\n')
    const { metrics, primary } = parseMetricLines(out, 'time_ms')
    expect(metrics.time_ms).toBe(43)
    expect(metrics.bytes).toBe(128)
    expect(primary).toBe(43)
  })

  it('rejects prototype-polluting keys and non-finite numbers', () => {
    const { metrics, primary } = parseMetricLines(
      'METRIC __proto__=1\nMETRIC constructor=2\nMETRIC prototype=3\nMETRIC ok=abc\nMETRIC n=3',
      'n',
    )
    expect(Object.keys(metrics)).toEqual(['n'])
    expect(metrics.n).toBe(3)
    expect(primary).toBe(3)
  })

  it('compares direction-aware improvements', () => {
    expect(isBetter(41, 42, 'lower')).toBe(true)
    expect(isBetter(42, 42, 'lower')).toBe(false)
    expect(isBetter(43, 42, 'higher')).toBe(true)
    expect(isBetter(41, 42, 'higher')).toBe(false)
    expect(isBetter(null, 42, 'lower')).toBe(false)
  })

  it('leaves the primary metric unset when only other finite metrics match', () => {
    const result = parseMetricLines('METRIC time=NaN\nMETRIC time_ms=12\nMETRIC Time=5', 'time')
    expect(result).toEqual({ metrics: { time_ms: 12, Time: 5 }, primary: undefined })
  })

  it('accepts cross-platform benchmark script invocations and rejects injections', () => {
    expect(unwrapMeasureCommand('.auto/measure.sh', 'measure.sh')).toBe('.auto/measure.sh')
    expect(unwrapMeasureCommand('bash .auto/measure.sh', 'measure.sh')).toBe('bash .auto/measure.sh')
    expect(unwrapMeasureCommand('time bash .auto/measure.sh', 'measure.sh')).toBeNull()
    expect(unwrapMeasureCommand('FOO=1 env nice .auto/measure.sh', 'measure.sh')).toBeNull()
    expect(unwrapMeasureCommand('node .auto/measure.mjs', 'measure.mjs')).toBe('node .auto/measure.mjs')
    expect(unwrapMeasureCommand('node .auto\\measure.mjs --repeat=3', 'measure.mjs')).toBeNull()
    expect(unwrapMeasureCommand('pwsh -NoProfile -File .auto/measure.ps1', 'measure.ps1')).toBe('pwsh -NoProfile -File .auto/measure.ps1')
    expect(unwrapMeasureCommand('powershell -File .\\.auto\\measure.ps1', 'measure.ps1')).toBe('powershell -File .\\.auto\\measure.ps1')

    expect(unwrapMeasureCommand('ls', 'measure.sh')).toBeNull()
    expect(unwrapMeasureCommand('measure.sh; evil', 'measure.sh')).toBeNull()
    expect(unwrapMeasureCommand('evil; .auto/measure.sh', 'measure.sh')).toBeNull()
    expect(unwrapMeasureCommand('node .auto/measure.mjs && echo pwn', 'measure.mjs')).toBeNull()
    expect(unwrapMeasureCommand('bash .auto/measure.sh > /tmp/out', 'measure.sh')).toBeNull()
    expect(unwrapMeasureCommand('bash .auto/measure.sh `id`', 'measure.sh')).toBeNull()
    expect(unwrapMeasureCommand('bash .auto/measure.sh $HOME', 'measure.sh')).toBeNull()
    expect(unwrapMeasureCommand('bash .auto/measure.sh \necho pwn', 'measure.sh')).toBeNull()
    expect(unwrapMeasureCommand('bash .auto/measure.sh --name="a b"', 'measure.sh')).toBeNull()
    expect(unwrapMeasureCommand('bash .auto/measure.sh *.js', 'measure.sh')).toBeNull()
  })

  it('counts attempts and preserves the failure streak across noops', () => {
    const runs = [{ status: 'noop' }, { status: 'discard' }, { status: 'crash' }, { status: 'noop' }]
    expect(iterationCount(runs)).toBe(2)
    expect(isStopReached(runs, 3)).toBe(false)
    expect(isStopReached(runs, 2)).toBe(true)
    expect(isStopReached([...runs, { status: 'checks_failed' }], undefined)).toBe(true)
    expect(isStopReached([...runs, { status: 'keep' }, { status: 'discard' }], 10, 2)).toBe(false)
  })

  it('computes the median for odd and even samples', () => {
    expect(median([42, 44, 41])).toBe(42)
    expect(median([1, 2, 3, 4])).toBe(2.5)
    expect(median([])).toBeNull()
  })

  it('uses the first retained sample as the baseline when there is no initial noop', () => {
    const samples = [4.1, 4.1, 4.08, 4.12, 4.09].map(metric => ({ metric }))
    expect(detectPlateau(samples)).toBe(true)
    expect(detectPlateau([...samples.slice(0, 4), { metric: 4 }])).toBe(false)
  })

  it('advances the plateau window on failed attempts without retaining their metrics', () => {
    const runs = [
      { status: 'noop', metric: 100 },
      { status: 'discard', metric: 50 },
      { status: 'noop', metric: 5 },
      { status: 'checks_failed', metric: 1 },
    ]
    expect(detectPlateau(runs, { window: 3 })).toBe(false)
    expect(detectPlateau([...runs, { status: 'crash', metric: null }], { window: 3 })).toBe(true)
    expect(detectPlateau([...runs, { status: 'keep', metric: 99 }], { window: 3 })).toBe(false)
    expect(detectPlateau(runs.slice(1, 2), { window: 1 })).toBe(false)
  })

  it('compares the retained metric before and after the trailing window', () => {
    const runs = [
      { status: 'noop', metric: 100 },
      { status: 'keep', metric: 105 },
      { status: 'discard', metric: 200 },
    ]
    const options = { window: 2, direction: 'higher' as const, minImprovement: 0.05 }
    expect(detectPlateau(runs, options)).toBe(false)
    expect(detectPlateau([...runs, { status: 'keep', metric: 106 }], options)).toBe(true)
    expect(detectPlateau([...runs, { status: 'keep', metric: 112 }], options)).toBe(false)
  })
})
