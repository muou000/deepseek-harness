/**
 * Pure experiment analysis, metric parsing, and cross-platform benchmark command validation.
 * @module @muou000/dsh-autoresearch/experiment
 */

import type { Direction, RunLike, SessionState } from './types.ts'

/** Regex matching a single `METRIC name=value` output line. */
export const METRIC_RE = /^METRIC\s+([\w.µ]+)=(\S+)$/

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

function toText(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

/**
 * Parse `METRIC name=value` lines out of command output.
 * Last value wins for duplicate keys; prototype-polluting names are rejected.
 * @param output - raw command output text.
 * @param metricName - optional primary metric name to extract.
 * @returns parsed metric map and the optional primary metric value.
 */
export function parseMetricLines(
  output: unknown,
  metricName?: string,
): { metrics: Record<string, number>; primary: number | undefined } {
  const metrics: Record<string, number> = {}
  let primary: number | undefined
  for (const line of toText(output).split('\n')) {
    const match = METRIC_RE.exec(line.trim())
    if (!match) continue
    const name = match[1]
    const rawValue = match[2]
    if (name === undefined || rawValue === undefined || FORBIDDEN_KEYS.has(name)) continue
    const value = Number(rawValue)
    if (!Number.isFinite(value)) continue
    metrics[name] = value
    if (name === metricName) primary = value
  }
  return { metrics, primary }
}

/**
 * Direction-aware improvement comparison.
 * @param current - candidate metric value.
 * @param best - baseline or best retained value.
 * @param direction - `'lower'` (default) or `'higher'`.
 * @returns whether `current` strictly improves over `best`.
 */
export function isBetter(
  current: number | null | undefined,
  best: number | null | undefined,
  direction: Direction = 'lower',
): boolean {
  if (current == null || best == null) return false
  return direction === 'higher' ? current > best : current < best
}

/**
 * Compute the median of a numeric array.
 * @param values - input sample values.
 * @returns median value, or `null` when the array is empty.
 */
export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  const upper = sorted[mid]
  if (upper === undefined) return null
  if (sorted.length % 2 === 0) {
    const lower = sorted[mid - 1]
    return lower === undefined ? null : (lower + upper) / 2
  }
  return upper
}

const RUNNER_RE = new RegExp(
  '^(?:bash|sh|node|tsx'
    + '|(?:pwsh|powershell)(?:\\.exe)?(?:\\s+-noprofile)?(?:\\s+-executionpolicy\\s+\\S+)?\\s+-file'
    + '|cmd(?:\\.exe)?\\s+/c)\\s+',
  'i',
)

/**
 * Accept a legacy invocation of the selected script without overrides or extra arguments.
 * @param command - Requested script invocation.
 * @param measureScript - Filename selected under `.auto/`.
 * @returns The invocation when it names the frozen entry, or `null`.
 */
export function unwrapMeasureCommand(command: unknown, measureScript: string): string | null {
  const invocation = toText(command).trim()
  const script = invocation.replace(RUNNER_RE, '').replaceAll('\\', '/').replace(/^\.\//, '')
  const path = process.platform === 'win32' ? script.toLowerCase() : script
  return path === `.auto/${measureScript}` ? invocation : null
}
/**
 * Count attempts that consume the iteration budget.
 * @param runs - segment runs in order.
 * @returns the number of non-`noop` runs.
 */
export function iterationCount(runs: readonly RunLike[]): number {
  let count = 0
  for (const run of runs) {
    if (run.status !== 'noop') count += 1
  }
  return count
}

interface PlateauOptions {
  window?: number | undefined
  minImprovement?: number | undefined
  direction?: Direction | undefined
}

/**
 * Track the retained value across attempts. A `noop` can establish the baseline but never replace it.
 * @param runs - segment runs in order; metric-only samples count as kept runs.
 * @param options - plateau window, minimum improvement and optimization direction.
 * @returns baseline, best kept metric, trailing failure count and plateau status.
 */
export function segmentStats(
  runs: readonly RunLike[],
  options: PlateauOptions = {},
): Pick<SessionState, 'baseline' | 'best' | 'consecutiveFailures' | 'plateau'> {
  const windowStart = iterationCount(runs) - (options.window ?? 5)
  let attempts = 0
  let consecutiveFailures = 0
  let baseline: number | null = null
  let best: number | null = null
  let before: number | null = null

  for (const { status, metric } of runs) {
    const kept = status === 'keep' || status === undefined
    const previous = best ?? baseline
    if ((kept || status === 'noop') && metric != null && Number.isFinite(metric)) {
      baseline ??= metric
      if (kept && (previous == null || isBetter(metric, previous, options.direction))) best = metric
    }
    if (status === 'noop') continue
    if (attempts === windowStart) before = previous ?? baseline
    attempts += 1
    if (kept) consecutiveFailures = 0
    else consecutiveFailures += 1
  }

  const after = best ?? baseline
  let plateau = false
  if (before != null && after != null) {
    const gain = Math.abs(after - before)
    const improvement = gain / (Math.abs(before) || 1)
    plateau = improvement < (options.minImprovement ?? 0.01)
  }
  return { baseline, best, consecutiveFailures, plateau }
}

/**
 * Check the iteration and failure limits without a session config.
 * @param runs - segment runs in order.
 * @param maxIterations - attempt limit, or `undefined` to check failures only.
 * @param consecutiveFailures - failure limit (default `3`); `noop` leaves the streak unchanged.
 * @returns whether either limit has been reached.
 */
export function isStopReached(
  runs: readonly RunLike[],
  maxIterations: number | undefined,
  consecutiveFailures: number = 3,
): boolean {
  if (maxIterations != null && iterationCount(runs) >= maxIterations) return true
  return segmentStats(runs).consecutiveFailures >= consecutiveFailures
}

/**
 * Check the improvement in retained value over a full window of attempts.
 * @param runs - segment runs in order; metric-only samples count as kept runs.
 * @param options - window length (default `5`), minimum improvement (default `0.01`), and direction (default `lower`).
 * @returns whether relative improvement (absolute from zero) falls below the minimum.
 */
export function detectPlateau(runs: readonly RunLike[], options: PlateauOptions = {}): boolean {
  return segmentStats(runs, options).plateau
}

/**
 * Explain why the current experiment segment should stop.
 * @param state - current segment reconstructed from the ledger.
 * @param maxIterations - maximum non-`noop` attempts allowed in the segment.
 * @returns the stop reason, or `null` when another attempt is allowed.
 */
export function stopReason(state: SessionState, maxIterations: number): string | null {
  const target = state.config?.target
  const retained = state.best ?? state.baseline
  if (target != null && (retained === target || isBetter(retained, target, state.config?.direction))) {
    return `target reached (${target})`
  }
  if (state.lastRun?.finished === true) return 'experiment finished'
  const count = iterationCount(state.runs)
  if (count >= maxIterations) return `iteration cap reached (${count}/${maxIterations})`
  if (state.consecutiveFailures >= state.failureThreshold) return `${state.consecutiveFailures} consecutive failures`
  if (state.plateau) return 'plateau detected'
  return null
}
