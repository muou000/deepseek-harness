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
 * Validate a run sequence against a segment config.
 * @param runs - sequence of config and run rows to check.
 * @param config - active segment config owning `segment` and `direction`.
 * @returns list of violations; empty means the ledger satisfies all invariants.
 */
export function validateLedger(
  runs: ReadonlyArray<LedgerConfig | LedgerRow>,
  config: Pick<LedgerConfig, 'segment' | 'direction'> | null | undefined,
): LedgerViolation[] {
  const violations: LedgerViolation[] = []
  const direction = config?.direction ?? 'lower'
  let retained: number | null = null
  let expectedRun = 1

  const push = (code: string, run: number | undefined, message: string): void => {
    violations.push({ code, run, message })
  }

  for (const r of runs) {
    if (r.type === 'config') {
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
    if (r.segment !== config?.segment) {
      push('event_order', r.run, `segment ${String(r.segment)} != config segment ${String(config?.segment)}`)
    }

    if (r.status !== 'keep' && r.commit) {
      push('commit_field', r.run, 'non-keep row must not carry a commit')
    }

    const metric = r.metric
    if (metric == null || !Number.isFinite(metric)) {
      if (r.status !== 'crash') push('event_order', r.run, 'non-crash row missing metric')
      continue
    }

    if (r.status === 'keep') {
      if (retained == null) {
        retained = metric
      } else if (!isBetter(metric, retained, direction)) {
        push(
          'keep_without_improvement',
          r.run,
          `keep metric ${metric} does not beat retained ${retained} (${direction})`,
        )
      } else {
        retained = metric
      }
    } else if (r.status === 'noop' || r.status === 'crash') {
      // noop and crash do not change the retained value.
    } else if (retained != null && isBetter(metric, retained, direction) && r.status !== 'checks_failed') {
      push(
        'discarded_improvement',
        r.run,
        `metric ${metric} beats retained ${retained} but status is ${String(r.status)}, not checks_failed`,
      )
    }
  }

  return violations
}
