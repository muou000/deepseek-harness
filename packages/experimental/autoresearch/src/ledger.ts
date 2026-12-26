/**
 * `.auto/log.jsonl` append-only ledger persistence and segment state reconstruction.
 * @module @muou000/dsh-autoresearch/ledger
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { computeConfidence, detectPlateau, isBetter } from './experiment.ts'
import { AUTO_DIR, CONFIG_FILE, DASHBOARD_FILE, LOG_FILE } from './paths.ts'
import type {
  Confidence,
  Direction,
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
 * Compute MAD confidence over a segment's run list.
 * @param runs - segment runs in order.
 * @param direction - optimization direction.
 * @returns confidence reading, or `null` when insufficient data exists.
 */
export function confidenceForSegment(
  runs: readonly LedgerRun[],
  direction: Direction,
): Confidence | null {
  let baseline: number | null = null
  let best: number | null = null
  const values: number[] = []
  for (const r of runs) {
    if (baseline == null && r.metric != null) baseline = r.metric
    if (r.status === 'keep' && r.metric != null) {
      if (best == null || isBetter(r.metric, best, direction)) best = r.metric
    }
    if (r.metric != null && Number.isFinite(r.metric)) values.push(r.metric)
  }
  if (values.length === 0) return null
  return computeConfidence({ values, baseline, best })
}

/**
 * Rebuild current segment state from `<cwd>/.auto/log.jsonl`.
 * - Each `config` entry advances the segment and resets `runs`, `baseline`, and `best`.
 * - `baseline` is the first non-null metric in the segment; `best` is the best kept metric.
 * - `keep` and `noop` reset the consecutive-failure streak.
 * @param cwd - effective research directory.
 * @param options - iteration cap, failure threshold, and plateau settings.
 * @returns reconstructed session state.
 */
export function rebuildState(cwd: string, options: RebuildStateOptions = {}): SessionState {
  const entries = readLedger(cwd)
  const state: SessionState = {
    config: null,
    segment: 0,
    runs: [],
    baseline: null,
    best: null,
    lastRunChecksFailed: false,
    lastRun: null,
    totalExperiments: 0,
    consecutiveFailures: 0,
    confidence: null,
    plateau: false,
    failureThreshold: options.consecutiveFailures ?? 3,
  }
  for (const e of entries) {
    if (e.type === 'config') {
      state.config = e
      state.segment = e.segment ?? state.segment + 1
      state.runs = []
      state.baseline = null
      state.best = null
    } else if (e.type === 'run') {
      const run: LedgerRun = {
        ...e,
        segment: state.segment,
        config: state.config,
      }
      state.runs.push(run)
      state.totalExperiments += 1
      if (state.baseline == null && run.metric != null) state.baseline = run.metric
      if (run.status === 'keep' && run.metric != null) {
        const dir = state.config?.direction ?? 'lower'
        if (state.best == null || isBetter(run.metric, state.best, dir)) state.best = run.metric
      }
      if (run.status === 'keep' || run.status === 'noop') state.consecutiveFailures = 0
      else state.consecutiveFailures += 1
      state.lastRunChecksFailed = run.checksFailed === true || run.status === 'checks_failed'
      state.lastRun = run
    }
  }
  if (state.config && state.runs.length > 0) {
    state.confidence = confidenceForSegment(state.runs, state.config.direction ?? 'lower')
  }
  if (options.maxIterations !== undefined) state.maxIterations = options.maxIterations
  const plateauWindow = options.plateauWindow ?? 5
  if (state.config && state.runs.length >= plateauWindow) {
    state.plateau = detectPlateau(state.runs, {
      window: plateauWindow,
      minImprovement: options.plateauMinImprovement ?? 0.01,
      direction: state.config.direction ?? 'lower',
    })
  }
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
