import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { createShellScriptEvaluator, truncateTail } from '../src/runner.ts'
import type { EvaluatorRequest } from '../src/types.ts'

function benchmark(measure: string[], checks: string[] = []) {
  const cwd = mkdtempSync(join(tmpdir(), 'dsh-ar-runner-'))
  onTestFinished(() => {
    rmSync(cwd, { recursive: true, force: true, maxRetries: 3 })
  })
  mkdirSync(join(cwd, '.auto'))
  writeFileSync(join(cwd, 'trace'), '')
  writeFileSync(join(cwd, '.auto', 'measure.mjs'), [
    "import { appendFileSync, readFileSync } from 'node:fs'",
    "appendFileSync('trace', 'M')",
    "const run = readFileSync('trace', 'utf8').length",
    ...measure,
  ].join('\n'))
  writeFileSync(join(cwd, '.auto', 'checks.mjs'), [
    "import { appendFileSync } from 'node:fs'",
    "appendFileSync('trace', 'C')",
    ...checks,
  ].join('\n'))
  const request: EvaluatorRequest = {
    projectCwd: cwd,
    workCwd: cwd,
    command: 'node .auto/measure.mjs',
    metricName: 'time_ms',
    repeat: 3,
    timeoutMs: 30_000,
    checksTimeoutMs: 30_000,
  }
  return { request, trace: () => readFileSync(join(cwd, 'trace'), 'utf8') }
}

describe('shell-script evaluator', () => {
  it('stops at a failed sample even when it printed a metric, then measures a fresh group on retry', async () => {
    const { request, trace } = benchmark([
      "console.log('METRIC time_ms=' + [7, 1, 9, 0, 3][run - 1])",
      "console.log('METRIC bytes=' + run * 10)",
      'if (run === 2) {',
      "  console.error('大'.repeat(2000) + ' failed sample')",
      '  process.exitCode = 7',
      '}',
    ])
    const evaluator = createShellScriptEvaluator()
    const failed = await evaluator.evaluate(request)
    expect(trace()).toBe('MM')
    expect(failed.runs.map(r => r.metric)).toEqual([7, 1])
    expect(failed).toMatchObject({ exit_code: 7, timed_out: false, metric: null, checks: { ran: false } })
    expect(failed.metrics).toEqual({})
    expect(failed.output_tail).toContain('failed sample')
    expect(Buffer.byteLength(failed.output_tail)).toBeLessThanOrEqual(4096)
    expect(failed.duration_ms).toBe(failed.runs.reduce((sum, r) => sum + r.duration_ms, 0))

    const retry = await evaluator.evaluate(request)
    expect(trace()).toBe('MMMMMC')
    expect(retry.runs.map(r => r.metric)).toEqual([9, 0, 3])
    expect(retry.metric).toBe(3)
    expect(retry.metrics).toEqual({ time_ms: 3, bytes: 40 })
    expect(retry.duration_ms).toBe(retry.runs.reduce((sum, r) => sum + r.duration_ms, 0))
    expect(retry.checks).toMatchObject({ ran: true, failed: false })
    expect(retry.checks.duration_ms).toBeTypeOf('number')
  })

  it('requires the exact primary metric in every sample, even on a clean exit', async () => {
    const { request, trace } = benchmark([
      "console.log('METRIC time_ms_extra=10')",
      "console.log('METRIC TIME_MS=11')",
      "console.log('METRIC time_ms=' + (run === 2 ? 'NaN' : 2))",
    ])
    const result = await createShellScriptEvaluator().evaluate(request)
    expect(trace()).toBe('MM')
    expect(result.runs.map(r => r.metric)).toEqual([2, null])
    expect(result).toMatchObject({ exit_code: 0, timed_out: false, metric: null, checks: { ran: false } })
    expect(result.metrics).toEqual({})
    expect(result.output_tail).toContain('METRIC time_ms=NaN')
  })

  it('does not repeat or run checks after a measurement timeout', async () => {
    const { request, trace } = benchmark(['setInterval(() => {}, 1000)'])
    const result = await createShellScriptEvaluator().evaluate({ ...request, timeoutMs: 25 })
    expect(result.runs).toHaveLength(1)
    expect(result).toMatchObject({ timed_out: true, metric: null, checks: { ran: false } })
    expect(trace()).not.toContain('C')
  })

  it('runs the resolved measure script instead of the supplied command', async () => {
    const { request, trace } = benchmark(["console.log('METRIC time_ms=0')"])
    const result = await createShellScriptEvaluator().evaluate({
      ...request,
      measurePath: join(request.workCwd, '.auto', 'measure.mjs'),
      command: 'node .auto/checks.mjs',
      repeat: 1,
    })
    expect(trace()).toBe('MC')
    expect(result.metric).toBe(0)
  })

  it('collects secondary metrics without requiring an unspecified primary', async () => {
    const { request, trace } = benchmark(["console.log('METRIC bytes=' + run)"])
    const result = await createShellScriptEvaluator().evaluate({ ...request, metricName: undefined, repeat: 2 })
    expect(trace()).toBe('MMC')
    expect(result.metric).toBeNull()
    expect(result.metrics).toEqual({ bytes: 1.5 })
  })

  it('does not start an already cancelled evaluation', async () => {
    const { request, trace } = benchmark([])
    const signal = AbortSignal.abort()
    await expect(createShellScriptEvaluator().evaluate({ ...request, signal })).rejects.toBe(signal.reason)
    expect(trace()).toBe('')
  })

  it('reports a checks timeout without marking the measurement as timed out', async () => {
    const { request } = benchmark(["console.log('METRIC time_ms=5')"], ['setInterval(() => {}, 1000)'])
    const result = await createShellScriptEvaluator().evaluate({ ...request, repeat: 1, checksTimeoutMs: 25 })
    expect(result).toMatchObject({ timed_out: false, metric: 5, checks: { ran: true, failed: true } })
    expect(result.checks.output_tail).toContain('checks timed out')
  })

  it('keeps the measurement median separate from a failing check and its output', async () => {
    const { request, trace } = benchmark(["console.log('METRIC time_ms=' + run)"], [
      "console.error('METRIC time_ms=99')",
      'process.exitCode = 3',
    ])
    const result = await createShellScriptEvaluator().evaluate({ ...request, repeat: 2 })
    expect(trace()).toBe('MMC')
    expect(result).toMatchObject({ exit_code: 0, metric: 1.5, metrics: { time_ms: 1.5 } })
    expect(result.checks).toMatchObject({ ran: true, failed: true, exit_code: 3 })
    expect(result.checks.duration_ms).toBeTypeOf('number')
    expect(result.checks.output_tail).toContain('METRIC time_ms=99')
    expect(result.output_tail).toContain('METRIC time_ms=2')
  })
})

it('keeps the last whole UTF-8 characters that fit in an output tail', () => {
  expect(truncateTail('text', 0)).toBe('')
  expect(truncateTail('text', 1, 0)).toBe('')
  expect(truncateTail('line\n测量失败', 1, 7)).toBe('失败')
  expect(truncateTail('错', 1, 2)).toBe('')
})
