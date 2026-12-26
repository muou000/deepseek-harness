/**
 * Pure experiment analysis, metric parsing, and cross-platform benchmark command validation.
 * @module @muou000/dsh-autoresearch/experiment
 */

import type { Confidence, Direction, RunLike } from './types.ts'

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

/**
 * Compute the MAD-based noise-floor confidence ratio for a segment.
 * @param params - segment values, baseline, and best kept metric.
 * @returns confidence ratio and traffic-light level, or `null` with fewer than 3 samples or zero MAD.
 */
export function computeConfidence(params: {
  values: readonly number[]
  baseline: number | null
  best: number | null
}): Confidence | null {
  const { values, baseline, best } = params
  if (values.length < 3 || baseline == null || best == null) return null
  const med = median(values)
  if (med == null || med === 0) return null
  const deviations = values.map(v => Math.abs(v - med))
  const mad = median(deviations)
  if (mad == null || mad === 0) return null
  const ratio = Math.abs(best - baseline) / mad
  let level: Confidence['level'] = 'red'
  if (ratio >= 2.0) level = 'green'
  else if (ratio >= 1.0) level = 'yellow'
  return { confidence: ratio, level }
}

const WRAP_RE = /^(?:env|time|nice|nohup)\s+/
const ASSIGN_RE = /^[A-Za-z_][A-Za-z0-9_]*=\S*\s*/
const RUNNER_RE = new RegExp(
  '^(?:bash|sh|node|tsx'
    + '|(?:pwsh|powershell)(?:\\.exe)?(?:\\s+-noprofile)?(?:\\s+-executionpolicy\\s+\\S+)?\\s+-file'
    + '|cmd(?:\\.exe)?\\s+/c)\\s+',
  'i',
)

function scriptPathVariants(measureScript: string): string[] {
  const posix = measureScript.replaceAll('\\', '/')
  const win = posix.replaceAll('/', '\\')
  const variants = new Set([
    posix,
    `./${posix}`,
    `.auto/${posix}`,
    `./.auto/${posix}`,
    win,
    `.\\${win}`,
    `.auto\\${win}`,
    `.\\.auto\\${win}`,
  ])
  return [...variants]
}

/**
 * Verify that a `run_experiment` command invokes only the frozen benchmark script.
 * Strips leading `FOO=bar` assignments, POSIX wrappers (`env`/`time`/`nice`/`nohup`),
 * and cross-platform script runners (`bash`, `sh`, `node`, `tsx`, `pwsh -File`,
 * `powershell -File`, `cmd /c`), then checks trailing arguments against a strict
 * safe-character whitelist.
 * @param command - raw command string supplied by the model.
 * @param measureScript - active benchmark script filename (e.g. `measure.sh`, `measure.ps1`, `measure.mjs`).
 * @returns normalized command core when valid, or `null` when rejected.
 */
export function unwrapMeasureCommand(command: unknown, measureScript: string): string | null {
  let cmd = toText(command).trim()
  if (!cmd) return null
  let prev: string
  do {
    prev = cmd
    cmd = cmd.replace(ASSIGN_RE, '').trim()
    cmd = cmd.replace(WRAP_RE, '').trim()
  } while (cmd !== prev)
  if (!cmd) return null

  const core = cmd.replace(RUNNER_RE, '').trim()
  const match = scriptPathVariants(measureScript).find(v =>
    process.platform === 'win32'
      ? core.toLowerCase() === v.toLowerCase() || core.toLowerCase().startsWith(`${v.toLowerCase()} `)
      : core === v || core.startsWith(`${v} `),
  )
  if (!match) return null

  const rest = core.slice(match.length)
  if (!/^[\w./\\:=+ \t-]*$/.test(rest)) return null
  return cmd
}

/**
 * Decide whether the loop has reached its iteration cap or consecutive-failure threshold.
 * Both `keep` and `noop` reset the failure streak.
 * @param runs - segment runs in order.
 * @param maxIterations - maximum runs allowed in the segment.
 * @param consecutiveFailures - consecutive failure threshold (default `3`).
 * @returns whether a stop condition is active.
 */
export function isStopReached(
  runs: readonly RunLike[],
  maxIterations: number | undefined,
  consecutiveFailures: number = 3,
): boolean {
  if (maxIterations != null && runs.length >= maxIterations) return true
  if (runs.length === 0) return false
  let streak = 0
  for (let i = runs.length - 1; i >= 0; i--) {
    const s = runs[i]?.status
    if (s === 'discard' || s === 'crash' || s === 'checks_failed') streak += 1
    else break
  }
  return streak >= consecutiveFailures
}

/**
 * Normalize a hypothesis or description for similarity checks.
 * @param text - raw hypothesis or description text.
 * @returns sorted lowercase token string, or `null` when empty.
 */
export function normalizeHypothesis(text: unknown): string | null {
  const tokens = toText(text)
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ')
    .split(/\s+/)
    .filter(t => t.length >= 2)
  if (tokens.length === 0) return null
  return [...tokens].sort().join(' ')
}

/**
 * Compare two normalized hypotheses by subset inclusion or Jaccard similarity ≥ 0.5.
 * @param a - first normalized hypothesis string.
 * @param b - second normalized hypothesis string.
 * @returns whether the two hypotheses are similar.
 */
export function hypothesesSimilar(a: string | null | undefined, b: string | null | undefined): boolean {
  if (a === b) return true
  if (!a || !b) return false
  const setA = new Set(a.split(' '))
  const setB = new Set(b.split(' '))
  const inter = [...setA].filter(t => setB.has(t)).length
  const union = new Set([...setA, ...setB]).size
  if (inter === Math.min(setA.size, setB.size)) return true
  return union > 0 && inter / union >= 0.5
}

/**
 * Derive a concise direction label from a run's `asi.hypothesis` or `description`.
 * @param run - run record to summarize.
 * @returns first clause capped at 40 characters.
 */
export function directionLabel(run: RunLike): string {
  const raw = run.asi?.hypothesis || run.description || ''
  const clause = raw.split(/[,.;，。；]/)[0]?.trim() || ''
  if (clause.length > 40) return `${clause.slice(0, 40)}…`
  return clause || (run.status ?? '?')
}

/**
 * Detect repeated (A→A→A) or oscillating (A→B→A→B) hypotheses in recent runs.
 * @param runs - segment runs in order.
 * @param options - sliding window size (default `6`).
 * @returns doom-loop diagnosis, or `null` when no loop is detected.
 */
export function detectDoomLoop(
  runs: readonly RunLike[],
  options: { window?: number } = {},
): { doomLoop: boolean; pattern: 'repeat' | 'oscillate' } | null {
  const window = options.window ?? 6
  const norm = runs
    .filter(r => r.description || r.asi?.hypothesis)
    .slice(-window)
    .map(r => normalizeHypothesis(r.asi?.hypothesis || r.description))
    .filter((n): n is string => n != null)
  if (norm.length < 3) return null

  const last3 = norm.slice(-3)
  if (hypothesesSimilar(last3[0], last3[1]) && hypothesesSimilar(last3[1], last3[2])) {
    return { doomLoop: true, pattern: 'repeat' }
  }

  if (norm.length >= 4) {
    const [a, b, c, d] = norm.slice(-4)
    if (hypothesesSimilar(a, c) && hypothesesSimilar(b, d) && !hypothesesSimilar(a, b)) {
      return { doomLoop: true, pattern: 'oscillate' }
    }
  }

  return null
}

/**
 * Detect whether recent valid runs improved by less than `minImprovement`.
 * @param runs - segment runs in order.
 * @param options - window length (default `5`), minimum relative improvement (default `0.01`), and direction.
 * @returns whether the segment has plateaued.
 */
export function detectPlateau(
  runs: readonly RunLike[],
  options: {
    window?: number
    minImprovement?: number
    direction?: Direction
  } = {},
): boolean {
  const window = options.window ?? 5
  const minImprovement = options.minImprovement ?? 0.01
  const direction = options.direction ?? 'lower'
  const valid = runs
    .filter((r): r is RunLike & { metric: number } => r.metric != null && Number.isFinite(r.metric))
    .slice(-window)
  if (valid.length < window) return false
  const first = valid[0]?.metric
  if (first == null) return false
  let best = first
  for (const r of valid) {
    if (direction === 'higher' ? r.metric > best : r.metric < best) best = r.metric
  }
  const improvement = first === 0 ? Math.abs(best - first) : Math.abs(best - first) / Math.abs(first)
  return improvement < minImprovement
}
