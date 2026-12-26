/**
 * Git operations and default in-place workspace isolation for autoresearch.
 * Uses `execFileSync('git', ...)` without shell interpolation for cross-platform safety.
 * @module @muou000/dsh-autoresearch/git
 */

import { execFileSync } from 'node:child_process'
import type { AutoresearchWorkspaceIsolation } from './types.ts'

/**
 * Run a Git command synchronously inside `cwd`.
 * @param cwd - repository directory.
 * @param args - literal Git argv.
 * @returns trimmed UTF-8 stdout.
 */
export function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd, encoding: 'utf8' }).trim()
}

/**
 * Check whether `cwd` sits inside a Git repository.
 * @param cwd - directory to inspect.
 * @returns whether `git rev-parse --git-dir` succeeds.
 */
export function isGitRepo(cwd: string): boolean {
  try {
    execFileSync('git', ['rev-parse', '--git-dir'], { cwd, stdio: 'ignore' })
    return true
  } catch (_notGitRepo) {
    return false
  }
}

/**
 * Check whether `cwd` has uncommitted non-session changes (`.auto/` excluded).
 * @param cwd - repository directory.
 * @returns whether tracked or untracked changes exist outside `.auto/`.
 */
export function isDirty(cwd: string): boolean {
  try {
    return git(cwd, ['status', '--porcelain', '--', '.', ':(exclude).auto']).length > 0
  } catch (_statusFailed) {
    return false
  }
}

/**
 * Return the 7-character HEAD commit hash.
 * @param cwd - repository directory.
 * @returns short commit SHA.
 */
export function shortHash(cwd: string): string {
  return git(cwd, ['rev-parse', '--short=7', 'HEAD'])
}

/**
 * Stage and commit all non-`.auto/` changes as one `experiment:` commit.
 * @param cwd - repository directory.
 * @param payload - commit summary description and structured result JSON.
 * @returns short commit hash, or `null` when nothing outside `.auto/` changed.
 */
export function commitExperiment(
  cwd: string,
  payload: { description: string; result: unknown },
): string | null {
  const { description, result } = payload
  git(cwd, ['add', '-A'])
  // Unstage session artifacts without failing when `.auto/` is gitignored
  // (Git 2.46 exits 1 for `git add -A -- . :(exclude).auto` on ignored `.auto/`).
  try {
    execFileSync('git', ['reset', '-q', '--', '.auto', 'autoresearch-dashboard.html'], { cwd, stdio: 'ignore' })
  } catch (_unstageNoop) {
    // HEAD may not yet exist or paths may be absent; cached diff check below decides.
  }
  let hasStaged = false
  try {
    execFileSync('git', ['diff', '--cached', '--quiet'], { cwd, stdio: 'ignore' })
  } catch (_hasDiff) {
    hasStaged = true
  }
  if (!hasStaged) return null
  const body = `experiment: ${description}\n\nResult: ${JSON.stringify(result)}`
  execFileSync('git', ['commit', '-m', body], { cwd, stdio: 'ignore' })
  return shortHash(cwd)
}

/**
 * Discard working-tree and index changes while keeping `.auto/` and
 * `autoresearch-dashboard.html` intact.
 * @param cwd - repository directory.
 */
export function rollbackWorkingTree(cwd: string): void {
  execFileSync(
    'git',
    ['checkout', 'HEAD', '--', '.', ':(exclude,glob)**/.auto/**'],
    { cwd, stdio: 'ignore' },
  )
  execFileSync('git', ['reset', '-q'], { cwd, stdio: 'ignore' })
  execFileSync(
    'git',
    ['clean', '-fd', '-e', '.auto', '-e', '.auto/', '-e', 'autoresearch-dashboard.html'],
    { cwd, stdio: 'ignore' },
  )
}

/**
 * Return the checked-out branch name, or empty string when detached or unavailable.
 * @param cwd - repository directory.
 * @returns branch name or `''`.
 */
export function currentBranch(cwd: string): string {
  try {
    return git(cwd, ['branch', '--show-current'])
  } catch (_branchFailed) {
    return ''
  }
}

/**
 * Create the default single-checkout Git isolation provider.
 * @returns in-place {@link AutoresearchWorkspaceIsolation} implementation.
 */
export function createInPlaceGitIsolation(): AutoresearchWorkspaceIsolation {
  return {
    id: 'in-place',
    isGitRepo,
    isDirty,
    currentBranch,
    shortHash,
    commit: commitExperiment,
    rollback: rollbackWorkingTree,
  }
}
