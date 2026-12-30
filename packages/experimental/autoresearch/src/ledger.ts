/**
 * `.auto/log.jsonl` append-only ledger persistence and segment state reconstruction.
 * @module @muou000/dsh-autoresearch/ledger
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { segmentStats } from './experiment.ts'
import { AUTO_DIR, CONFIG_FILE, DASHBOARD_FILE, LOG_FILE } from './paths.ts'
import type {
  LedgerConfig,
  LedgerEntry,
  LedgerRun,
  SessionConfig,
  SessionState,
} from './types.ts'

/**
 * Create `<cwd>/.auto` if it does not already exist.
 * @param cwd - effective research or project directory.
 */
export function ensureAutoDir(cwd: string): void {
  mkdirSync(join(cwd, AUTO_DIR), { recursive: true })
}

/**
 * Append one JSONL entry to `<cwd>/.auto/log.jsonl`.
 * @param cwd - effective research directory.
 * @param entry - config, run, or hook row to persist.
 */
export function appendLedgerEntry(cwd: string, entry: LedgerEntry): void {
  ensureAutoDir(cwd)
  appendFileSync(join(cwd, LOG_FILE), `${JSON.stringify(entry)}\n`, 'utf8')
}

/**
 * Read all valid JSONL entries from `<cwd>/.auto/log.jsonl`.
 * Unparseable lines are skipped so a partial trailing write never corrupts history.
 * @param cwd - effective research directory.
 * @returns parsed ledger entries in file order.
 */
export function readLedger(cwd: string): LedgerEntry[] {
  const log = join(cwd, LOG_FILE)
  if (!existsSync(log)) return []
  return readFileSync(log, 'utf8')
    .split('\n')
    .filter(line => line.trim().length > 0)
    .map((line) => {
      try {
        return JSON.parse(line) as LedgerEntry
      } catch (_malformedLine) {
        return null
      }
    })
    .filter((entry): entry is LedgerEntry => entry != null)
}

/** Options controlling derived metrics during {@link rebuildState}. */
export interface RebuildStateOptions {
  maxIterations?: number | undefined
  consecutiveFailures?: number | undefined
  plateauWindow?: number | undefined
  plateauMinImprovement?: number | undefined
}

/**
 * Rebuild the active segment from `.auto/log.jsonl`. Only the attempt total spans segments.
 * @param cwd - effective research directory.
 * @param options - iteration cap, failure threshold, and plateau settings.
 * @returns current runs, retained metrics and stop conditions. Legacy confidence snapshots stay on their rows.
 */
export function rebuildState(cwd: string, options: RebuildStateOptions = {}): SessionState {
  let config: LedgerConfig | null = null
  let runs: LedgerRun[] = []
  let totalExperiments = 0
  for (const entry of readLedger(cwd)) {
    if (entry.type === 'config') {
      config = entry
      runs = []
    } else if (entry.type === 'run') {
      runs.push({ ...entry, segment: config?.segment ?? 0, config })
      if (entry.status !== 'noop') totalExperiments += 1
    }
  }

  const lastRun = runs.at(-1) ?? null
  const state: SessionState = {
    config,
    segment: config?.segment ?? 0,
    runs,
    ...segmentStats(runs, {
      direction: config?.direction,
      window: options.plateauWindow,
      minImprovement: options.plateauMinImprovement,
    }),
    lastRun,
    lastRunChecksFailed: lastRun?.checksFailed === true || lastRun?.status === 'checks_failed',
    totalExperiments,
    confidence: null,
    failureThreshold: options.consecutiveFailures ?? 3,
  }
  if (options.maxIterations !== undefined) state.maxIterations = options.maxIterations
  return state
}

/**
 * Compute direction-aware delta against the segment baseline (positive = improvement).
 * @param state - reconstructed session state.
 * @param metric - candidate metric value.
 * @returns signed delta where positive indicates improvement, or `null` if unavailable.
 */
export function deltaFor(state: SessionState, metric: number | null | undefined): number | null {
  if (metric == null || state.baseline == null) return null
  const dir = state.config?.direction ?? 'lower'
  const raw = metric - state.baseline
  return dir === 'higher' ? raw : -raw
}

/**
 * Read `<projectCwd>/.auto/config.json` safely.
 * @param projectCwd - project root directory holding `config.json`.
 * @returns parsed config object, or `{}` when missing or malformed.
 */
export function readSessionConfig(projectCwd: string): SessionConfig {
  const cfgPath = join(projectCwd, CONFIG_FILE)
  if (!existsSync(cfgPath)) return {}
  try {
    return JSON.parse(readFileSync(cfgPath, 'utf8')) as SessionConfig
  } catch (_invalidConfig) {
    return {}
  }
}

/**
 * Merge a patch into `<projectCwd>/.auto/config.json`, creating `.auto/` if absent.
 * @param projectCwd - project root directory holding `config.json`.
 * @param patch - keys to merge into the existing config object.
 */
export function patchSessionConfig(projectCwd: string, patch: Record<string, unknown>): void {
  ensureAutoDir(projectCwd)
  const cfgPath = join(projectCwd, CONFIG_FILE)
  let cfg: Record<string, unknown> = {}
  try {
    cfg = JSON.parse(readFileSync(cfgPath, 'utf8')) as Record<string, unknown>
  } catch (_missingOrInvalidConfig) {
    // Start a fresh config object when absent or unparseable.
  }
  Object.assign(cfg, patch)
  writeFileSync(cfgPath, `${JSON.stringify(cfg, null, 2)}\n`, 'utf8')
}

/**
 * Write rendered static HTML to `<cwd>/autoresearch-dashboard.html`.
 * @param cwd - effective research directory.
 * @param html - rendered HTML content.
 * @returns absolute path to the written dashboard file.
 */
export function writeDashboard(cwd: string, html: string): string {
  const file = join(cwd, DASHBOARD_FILE)
  writeFileSync(file, html, 'utf8')
  return file
}
