/**
 * Pure ledger audit invariants ensuring `.auto/log.jsonl` remains a replayable state machine.
 * @module @muou000/dsh-autoresearch/validate
 */

import { isBetter } from './experiment.ts'
import type { LedgerConfig } from './types.ts'

const VALID_STATUS = new Set(['keep', 'discard', 'crash', 'checks_failed', 'noop'])

/** Loose ledger row accepted by the auditor so malformed rows are reported rather than rejected at type level. */
export interface LedgerRow {
  type?: string
  run?: number | undefined
  segment?: number | undefined
  direction?: LedgerConfig['direction'] | undefined
  status?: string | undefined
  metric?: number | null | undefined
  commit?: string | null | undefined
}

/** One audit violation found by {@link validateLedger}. */
export interface LedgerViolation {
  code: string
  run?: number | undefined
  message: string
}

/**
 * Audit run order and require each keep to improve on the initial baseline or prior keep.
 * @param runs - sequence of config and run rows to check.
 * @param config - initial segment and direction, superseded by any config row.
 * @returns list of violations; empty means the ledger satisfies all invariants.
 */
export function validateLedger(
  runs: ReadonlyArray<LedgerConfig | LedgerRow>,
  config: Pick<LedgerConfig, 'segment' | 'direction'> | null | undefined,
): LedgerViolation[] {
  const violations: LedgerViolation[] = []
  let direction = config?.direction ?? 'lower'
  let segment = config?.segment
  let retained: number | null = null
  let expectedRun = 1

  const push = (code: string, run: number | undefined, message: string): void => {
    violations.push({ code, run, message })
  }

  for (const r of runs) {
    if (r.type === 'config') {
      segment = r.segment
      direction = r.direction ?? config?.direction ?? 'lower'
      retained = null
      expectedRun = 1
      continue
    }

    if (r.type !== 'run') {
      push('event_order', undefined, `unknown row type ${String(r.type)}`)
      continue
    }
    if (!VALID_STATUS.has(r.status ?? '')) {
      push('event_order', r.run, `invalid status ${String(r.status)}`)
    }
    if (r.run !== expectedRun) {
      push('event_order', r.run, `run number ${String(r.run)} != expected ${expectedRun}`)
    }
    expectedRun += 1
    if (r.segment !== segment) {
      push('event_order', r.run, `segment ${String(r.segment)} != config segment ${String(segment)}`)
    }

    if (r.status !== 'keep' && r.commit) {
      push('commit_field', r.run, 'non-keep row must not carry a commit')
    }

    const metric = r.metric
    if (metric == null || !Number.isFinite(metric)) {
      if (r.status !== 'crash') push('event_order', r.run, 'non-crash row missing metric')
      continue
    }

    if (r.status === 'noop') retained ??= metric
    if (r.status !== 'keep') continue
    if (retained == null || isBetter(metric, retained, direction)) {
      retained = metric
    } else {
      push(
        'keep_without_improvement',
        r.run,
        `keep metric ${metric} does not beat retained ${retained} (${direction})`,
      )
    }
  }

  return violations
}
