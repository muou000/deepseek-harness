/**
 * Cross-platform `.auto/` path resolution, script discovery, and frozen-file matching.
 * @module @muou000/dsh-autoresearch/paths
 */

import { existsSync, readFileSync, statSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'

/** Directory holding session state inside a project or research workspace. */
export const AUTO_DIR = '.auto'
/** Append-only ledger path relative to the effective research directory. */
export const LOG_FILE = join(AUTO_DIR, 'log.jsonl')
/** Charter prompt path relative to the effective research directory. */
export const PROMPT_FILE = join(AUTO_DIR, 'prompt.md')
/** Per-project config path relative to the project root. */
export const CONFIG_FILE = join(AUTO_DIR, 'config.json')
/** Optional ideas backlog path relative to the effective research directory. */
export const IDEAS_FILE = join(AUTO_DIR, 'ideas.md')
/** Default static HTML dashboard filename in the effective research directory. */
export const DASHBOARD_FILE = 'autoresearch-dashboard.html'

/** Supported benchmark script filenames in lookup priority order. */
export const BENCHMARK_SCRIPT_NAMES = [
  'measure.sh',
  'measure.ps1',
  'measure.mjs',
  'measure.ts',
  'measure.js',
  'measure.cmd',
  'measure.bat',
] as const

/** Supported correctness-check script filenames in lookup priority order. */
export const CHECKS_SCRIPT_NAMES = [
  'checks.sh',
  'checks.ps1',
  'checks.mjs',
  'checks.ts',
  'checks.js',
  'checks.cmd',
  'checks.bat',
] as const

/** Supported iteration-hook extensions in lookup priority order. */
export const HOOK_EXTENSIONS = ['.sh', '.ps1', '.mjs', '.ts', '.js', '.cmd', '.bat'] as const

const FROZEN_NAMES = new Set<string>([...BENCHMARK_SCRIPT_NAMES, ...CHECKS_SCRIPT_NAMES])

/** Resolved absolute paths for one workspace's `.auto/` directory. */
export interface AutoPaths {
  root: string
  log: string
  prompt: string
  measure: string
  checks: string
  config: string
  ideas: string
  dashboard: string
}

/**
 * Compute standard `.auto/` paths for a research directory.
 * @param cwd - effective research directory.
 * @returns resolved absolute paths for ledger, charter, config, default scripts, and dashboard.
 */
export function autoPaths(cwd: string): AutoPaths {
  return {
    root: join(cwd, AUTO_DIR),
    log: join(cwd, LOG_FILE),
    prompt: join(cwd, PROMPT_FILE),
    measure: join(cwd, AUTO_DIR, 'measure.sh'),
    checks: join(cwd, AUTO_DIR, 'checks.sh'),
    config: join(cwd, CONFIG_FILE),
    ideas: join(cwd, IDEAS_FILE),
    dashboard: join(cwd, DASHBOARD_FILE),
  }
}

/**
 * Resolve the effective research directory from `<projectCwd>/.auto/config.json`.
 * Falls back to `projectCwd` when `workingDir` is absent, invalid, or not an existing directory.
 * @param projectCwd - Session project directory.
 * @returns effective research directory where ledger, benchmark, git, and dashboard operate.
 */
export function resolveWorkCwd(projectCwd: string): string {
  const cfgPath = join(projectCwd, AUTO_DIR, 'config.json')
  if (!existsSync(cfgPath)) return projectCwd
  let raw: string
  try {
    raw = readFileSync(cfgPath, 'utf8')
  } catch (_unreadableConfig) {
    // Unreadable config uses the project directory directly.
    return projectCwd
  }
  let cfg: { workingDir?: unknown }
  try {
    cfg = JSON.parse(raw) as { workingDir?: unknown }
  } catch (_malformedConfig) {
    // Malformed config uses the project directory directly.
    return projectCwd
  }
  const wd = cfg.workingDir
  if (typeof wd !== 'string' || wd.trim().length === 0) return projectCwd
  const target = isAbsolute(wd) ? wd : resolve(projectCwd, wd)
  try {
    return statSync(target).isDirectory() ? target : projectCwd
  } catch (_missingTarget) {
    // Missing or inaccessible workingDir uses the project directory directly.
    return projectCwd
  }
}

/**
 * Locate the active benchmark script under `.auto/`.
 * @param cwd - effective research directory.
 * @returns `{ name, path }` for the first matching script, or `null` when none exists.
 */
export function findMeasureScript(cwd: string): { name: string; path: string } | null {
  for (const name of BENCHMARK_SCRIPT_NAMES) {
    const full = join(cwd, AUTO_DIR, name)
    if (existsSync(full)) return { name, path: full }
  }
  return null
}

/**
 * Locate the active correctness-check script under `.auto/`.
 * @param cwd - effective research directory.
 * @returns `{ name, path }` for the first matching script, or `null` when none exists.
 */
export function findChecksScript(cwd: string): { name: string; path: string } | null {
  for (const name of CHECKS_SCRIPT_NAMES) {
    const full = join(cwd, AUTO_DIR, name)
    if (existsSync(full)) return { name, path: full }
  }
  return null
}

/**
 * Locate an iteration hook script under `.auto/hooks/`.
 * @param cwd - effective research directory.
 * @param stage - hook stage (`before` or `after`).
 * @returns absolute path to the first matching hook script, or `null` when none exists.
 */
export function findIterationHook(cwd: string, stage: 'before' | 'after'): string | null {
  for (const ext of HOOK_EXTENSIONS) {
    const full = join(cwd, AUTO_DIR, 'hooks', `${stage}${ext}`)
    if (existsSync(full)) return full
  }
  return null
}

/**
 * Check whether `filePath` targets a frozen benchmark or correctness-gate file
 * (`.auto/measure.*` or `.auto/checks.*`) inside `workCwd`.
 * @param workCwd - effective research directory.
 * @param filePath - candidate absolute or relative file path.
 * @returns POSIX-normalized relative path (e.g. `.auto/measure.sh`) when frozen, otherwise `null`.
 */
export function isFrozenBenchmarkPath(workCwd: string, filePath: string): string | null {
  if (!filePath.trim()) return null
  const rel = relative(resolve(workCwd), resolve(workCwd, filePath)).replaceAll('\\', '/')
  if (!rel.startsWith(`${AUTO_DIR}/`)) return null
  const base = rel.slice(AUTO_DIR.length + 1)
  if (base.includes('/')) return null
  const normalizedBase = process.platform === 'win32' ? base.toLowerCase() : base
  if (!FROZEN_NAMES.has(normalizedBase)) return null
  return `${AUTO_DIR}/${base}`
}
