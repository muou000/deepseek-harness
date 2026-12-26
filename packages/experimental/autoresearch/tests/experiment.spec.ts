import { describe, expect, it } from 'vitest'
import {
  computeConfidence,
  detectDoomLoop,
  detectPlateau,
  directionLabel,
  isBetter,
  isStopReached,
  median,
  normalizeHypothesis,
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

  it('computes MAD confidence', () => {
    const green = computeConfidence({ values: [10, 10.1, 9.9, 10, 10.05], baseline: 10, best: 14 })
    expect(green?.level).toBe('green')
    const red = computeConfidence({ values: [10, 15, 5, 12, 8], baseline: 10, best: 10.5 })
    expect(red?.level).toBe('red')
    expect(computeConfidence({ values: [10, 11], baseline: 10, best: 9 })).toBeNull()
  })

  it('accepts cross-platform benchmark script invocations and rejects injections', () => {
    expect(unwrapMeasureCommand('.auto/measure.sh', 'measure.sh')).toBe('.auto/measure.sh')
    expect(unwrapMeasureCommand('bash .auto/measure.sh', 'measure.sh')).toBe('bash .auto/measure.sh')
    expect(unwrapMeasureCommand('time bash .auto/measure.sh', 'measure.sh')).toBe('bash .auto/measure.sh')
    expect(unwrapMeasureCommand('FOO=1 env nice .auto/measure.sh', 'measure.sh')).toBe('.auto/measure.sh')
    expect(unwrapMeasureCommand('node .auto/measure.mjs', 'measure.mjs')).toBe('node .auto/measure.mjs')
    expect(unwrapMeasureCommand('node .auto\\measure.mjs --repeat=3', 'measure.mjs')).toBe('node .auto\\measure.mjs --repeat=3')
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

  it('evaluates stop conditions with noop resetting failure streak', () => {
    expect(isStopReached([{ status: 'keep' }, { status: 'keep' }], 2)).toBe(true)
    expect(isStopReached([{ status: 'discard' }, { status: 'crash' }, { status: 'checks_failed' }], 20)).toBe(true)
    expect(isStopReached([{ status: 'discard' }, { status: 'crash' }, { status: 'noop' }], 20)).toBe(false)
    expect(isStopReached([{ status: 'discard' }, { status: 'crash' }, { status: 'noop' }, { status: 'discard' }], 20)).toBe(false)
  })

  it('detects plateau, median, hypotheses, and doom loops', () => {
    expect(median([42, 44, 41])).toBe(42)
    expect(median([1, 2, 3, 4])).toBe(2.5)
    expect(median([])).toBeNull()

    expect(detectPlateau([{ metric: 4.1 }, { metric: 4.1 }, { metric: 4.08 }, { metric: 4.12 }, { metric: 4.09 }])).toBe(true)
    expect(detectPlateau([{ metric: 4.1 }, { metric: 4.1 }, { metric: 4.0 }, { metric: 4.0 }, { metric: 4.0 }])).toBe(false)
    expect(detectPlateau([{ metric: 100 }, { metric: 101 }, { metric: 102 }, { metric: 104 }, { metric: 106 }], { direction: 'higher', minImprovement: 0.05 })).toBe(false)

    expect(normalizeHypothesis('Try the sieve of Eratosthenes')).toBe(normalizeHypothesis('the sieve of eratosthenes, try!'))
    expect(directionLabel({ asi: { hypothesis: 'sieve' }, description: 'long description' })).toBe('sieve')

    const run = (d: string) => ({ description: d })
    expect(detectDoomLoop([run('sieve approach'), run('bitpacking'), run('sieve approach v2'), run('bitpacking v2')])?.pattern).toBe('oscillate')
    expect(detectDoomLoop([run('a'), run('try the sieve'), run('try the sieve again'), run('try the sieve once more')])?.pattern).toBe('repeat')
    expect(detectDoomLoop([run('baseline'), run('sqrt cutoff'), run('sieve'), run('odds-only sieve')])).toBeNull()
  })
})
