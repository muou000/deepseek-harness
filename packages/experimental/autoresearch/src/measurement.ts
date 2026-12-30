/** Frozen benchmark inputs and measured candidate checks for an experiment segment. */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { AutoresearchError } from './error.ts'
import { findChecksScript, findMeasureScript } from './paths.ts'
import type { LogExperimentInput } from './service.ts'
import type { LedgerConfig, SessionState } from './types.ts'
import { validateBenchmarkFile } from './worktree.ts'

/**
 * Snapshot the selected scripts and declared helper files under `.auto/`.
 * @param cwd - Research checkout.
 * @param helpers - Workspace-relative helper paths.
 * @returns Content digests indexed by normalized path.
 */
export function freezeInputs(cwd: string, helpers: readonly string[]): Record<string, string> {
  const measure = findMeasureScript(cwd)
  const checks = findChecksScript(cwd)
  const files = [...helpers]
  if (measure) files.push(`.auto/${measure.name}`)
  if (checks) files.push(`.auto/${checks.name}`)
  const inputs: Record<string, string> = {}
  for (const file of new Set(files)) {
    const path = validateBenchmarkFile(file)
    try {
      inputs[path] = createHash('sha256').update(readFileSync(resolve(cwd, path))).digest('hex')
    } catch (cause) {
      throw new AutoresearchError(`Cannot read benchmark input ${path}. Restore it before measuring.`, 'AUTORESEARCH_BENCHMARK_LOCKED', { cause })
    }
  }
  return inputs
}

/**
 * Refuse results from another checkout revision or changed benchmark.
 * @param cwd - Research checkout.
 * @param state - Current ledger state.
 * @param config - Active experiment segment.
 * @param head - Current Git revision.
 * @param branch - Current Git branch.
 */
export function checkInputs(cwd: string, state: SessionState, config: LedgerConfig, head: string, branch: string): void {
  const expected = state.runs.findLast(r => r.status === 'keep')?.commit ?? config.baseCommit
  if (!config.benchmark || !expected || expected !== head || config.baseBranch !== branch) {
    throw new AutoresearchError('Unbound segment or checkout changed. Review Git status and start a new segment with init_experiment.', 'AUTORESEARCH_MEASUREMENT_MISMATCH')
  }
  assertFrozenFiles(cwd, config)
}

/**
 * Reject drift before executing a frozen script and before accepting its result.
 * @param cwd - Research checkout.
 * @param config - Segment with the initialized input hashes.
 */
export function assertFrozenFiles(cwd: string, config: LedgerConfig): void {
  const original = config.benchmark
  if (!original) throw new AutoresearchError('Initialize a bound segment before measuring.', 'AUTORESEARCH_NO_SESSION')
  const paths = Object.keys(original)
  const actual = freezeInputs(cwd, paths)
  if (Object.keys(actual).length !== paths.length || paths.some(p => original[p] !== actual[p])) {
    throw new AutoresearchError('Benchmark changed. Restore the frozen scripts and inputs or start a new segment.', 'AUTORESEARCH_BENCHMARK_LOCKED')
  }
}

/** An in-memory receipt is valid only until the candidate changes or the service restarts. */
export interface Measurement {
  id: string
  session: string | undefined
  segment: number
  run: number
  fingerprint: string
  head: string
  outcome: 'passed' | 'crash' | 'checks_failed'
  metric: number | null
  metrics: Record<string, number>
}

/**
 * Check the decision against the measured outcome and any caller-supplied values.
 * @param receipt - Latest successful tool dispatch, including benchmark failures.
 * @param input - Requested decision.
 * @returns Only the metrics reported by the evaluator.
 */
export function decisionMetrics(receipt: Measurement, input: LogExperimentInput): Record<string, number> {
  const { outcome, metric, metrics } = receipt
  const failed = input.status === 'crash' || input.status === 'checks_failed'
  if (outcome === 'passed' ? failed : input.status !== outcome) {
    throw new AutoresearchError(`Invalid decision: measurement outcome is ${outcome}.`, 'AUTORESEARCH_CHECKS_FAILED')
  }
  if (input.metric !== undefined && input.metric !== metric) {
    throw new AutoresearchError('Primary metric differs from the measurement. Omit metric to use the measured value.', 'AUTORESEARCH_MEASUREMENT_MISMATCH')
  }
  for (const [key, value] of Object.entries(input.metrics ?? {})) {
    if (!Number.isFinite(value) || !Object.hasOwn(metrics, key) || metrics[key] !== value) {
      throw new AutoresearchError(`Invalid or conflicting metric: ${key}`, 'AUTORESEARCH_MEASUREMENT_MISMATCH')
    }
  }
  return metrics
}
