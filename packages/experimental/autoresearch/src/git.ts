/**
 * Git candidate snapshots and path-scoped commit and rollback for autoresearch.
 * @module @muou000/dsh-autoresearch/git
 */

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, lstatSync, openSync, readlinkSync, readSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { AutoresearchError } from './error.ts'
import { AUTO_DIR, DASHBOARD_FILE } from './paths.ts'
import type { AutoresearchWorkspaceIsolation } from './types.ts'

const CANDIDATES = [
  '--', '.', `:(exclude,glob)**/${AUTO_DIR}`, `:(exclude,glob)**/${AUTO_DIR}/**`, `:(exclude,glob)**/${DASHBOARD_FILE}`,
]

function gitOutput(cwd: string, args: readonly string[], input?: string): string {
  // Inherited checkout or pathspec selectors could direct a mutation outside the measured tree.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^GIT_(DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|.*_PATHSPECS)$/i.test(key)
    && !/^GIT_CONFIG(?:_COUNT|_PARAMETERS|_VALUE_\d+)?$/i.test(key)
    && !/KEY|SECRET|TOKEN|PASSWORD/i.test(key),
  ))
  env.GIT_NO_LAZY_FETCH = '1'
  try {
    const output = execFileSync('git', args, { cwd, env, input, stdio: 'pipe' })
    return new TextDecoder('utf-8', { fatal: true }).decode(output)
  } catch (cause) {
    throw new AutoresearchError(
      `git ${args[0]} failed; inspect the checkout and index before continuing`,
      'AUTORESEARCH_WORKTREE_FAILED',
      { cause },
    )
  }
}

/**
 * Run Git synchronously without shell interpolation. Failures retain their original cause.
 * @param cwd - repository directory.
 * @param args - literal Git argv.
 * @returns trimmed UTF-8 stdout.
 */
export function git(cwd: string, args: readonly string[]): string {
  return gitOutput(cwd, args).trim()
}

/**
 * Query an optional Git ref or checkout; propagate unexpected exit codes and launch failures.
 * @param cwd - directory to inspect.
 * @param args - literal Git argv.
 * @param absent - exit code indicating a missing result.
 * @returns trimmed stdout on success, or null for the specified absence.
 */
export function gitProbe(cwd: string, args: readonly string[], absent: number): string | null {
  try {
    return git(cwd, args)
  } catch (error) {
    if (error instanceof AutoresearchError && error.cause instanceof Error
      && 'status' in error.cause && error.cause.status === absent) return null
    throw error
  }
}

/**
 * Check whether Git can locate a repository at `cwd`.
 * @param cwd - directory to inspect.
 * @returns whether `git rev-parse --git-dir` succeeds.
 */
export function isGitRepo(cwd: string): boolean {
  return gitProbe(cwd, ['rev-parse', '--git-dir'], 128) !== null
}

function candidateStatus(cwd: string, ...options: string[]): string {
  return gitOutput(cwd, [
    'status', '--porcelain=v2', '-z', '--no-renames', '--untracked-files=all', '--ignore-submodules=none',
    ...options, ...CANDIDATES,
  ])
}

/**
 * Check for changes in the research directory, excluding experiment artifacts.
 * @param cwd - research directory.
 * @returns whether staged, unstaged or non-ignored untracked changes exist.
 * @throws {AutoresearchError} when Git cannot read status.
 */
export function isDirty(cwd: string): boolean {
  return candidateStatus(cwd).length > 0
}

/**
 * Return the abbreviated HEAD commit hash.
 * @param cwd - repository directory.
 * @returns short commit SHA.
 */
export function shortHash(cwd: string): string {
  return git(cwd, ['rev-parse', '--short=7', '--verify', 'HEAD'])
}

/**
 * Return the checked-out branch name.
 * @param cwd - repository directory.
 * @returns branch name or `''` for a detached HEAD.
 * @throws {AutoresearchError} when Git cannot read the current branch.
 */
export function currentBranch(cwd: string): string {
  return git(cwd, ['branch', '--show-current'])
}

function candidatePaths(cwd: string, status: string) {
  // Porcelain v2 names are relative to the repository root even when Git runs in a subdirectory.
  const prefix = status && gitOutput(cwd, ['rev-parse', '--show-prefix']).replace(/\r?\n$/, '')
  const tracked = new Set<string>()
  const untracked = new Set<string>()
  const deleted = new Set<string>()
  for (const entry of status.split('\0')) {
    if (!entry) continue
    const other = entry.startsWith('? ')
    // Ordinary entries: 1 XY submodule HEAD/index/worktree modes HEAD/index object ids path.
    const match = /^1 (..) N\.\.\. (?:\S+ ){5}([\s\S]+)$/.exec(entry)
    const name = other ? entry.slice(2) : match?.[2]
    if (!name?.startsWith(prefix) || name.endsWith('/') || name.length === prefix.length) {
      throw new AutoresearchError(
        'Cannot isolate this Git change; resolve conflicts or nested repository changes first',
        'AUTORESEARCH_WORKTREE_FAILED',
      )
    }
    const path = name.slice(prefix.length)
    if (other) untracked.add(path)
    else tracked.add(path)
    if (match?.[1]?.includes('D')) deleted.add(path)
  }
  const paths = new Set([...tracked, ...untracked])
  const files = []
  for (const path of paths) {
    let stat
    try {
      stat = lstatSync(join(cwd, path), { throwIfNoEntry: false })
    } catch (cause) {
      throw new AutoresearchError('Cannot inspect the candidate files', 'AUTORESEARCH_WORKTREE_FAILED', { cause })
    }
    const removed = deleted.has(path) && !untracked.has(path)
    if (removed && !stat) continue
    if (removed || !stat || (!stat.isFile() && !stat.isSymbolicLink())) {
      throw new AutoresearchError(
        'A candidate changed type or disappeared; inspect the working tree before continuing',
        'AUTORESEARCH_WORKTREE_FAILED',
      )
    }
    files.push({ path, mode: stat.mode, link: stat.isSymbolicLink() })
  }
  return { tracked, untracked, paths, files }
}

function fileDigest(path: string, link: boolean, buffer: Buffer): Buffer {
  const hash = createHash('sha256')
  if (link) return hash.update(readlinkSync(path, 'buffer')).digest()
  const fd = openSync(path, 'r')
  try {
    let size: number
    while ((size = readSync(fd, buffer)) > 0) hash.update(buffer.subarray(0, size))
    return hash.digest()
  } finally {
    closeSync(fd)
  }
}

/**
 * Identify the full HEAD, branch, index and working changes in the research directory.
 * @param cwd - research directory; session artifacts and ignored untracked files are excluded.
 * @returns a digest of Git metadata and candidate bytes, including symlink targets.
 * @throws {AutoresearchError} if any part of the candidate cannot be read.
 */
export function experimentFingerprint(cwd: string): string {
  const records = candidateStatus(cwd, '--branch', '--no-ahead-behind').split('\0')
  const head = records.find(line => /^# branch\.oid [0-9a-f]+$/.test(line))
  const branch = records.find(line => line.startsWith('# branch.head '))
  if (!head || !branch) {
    throw new AutoresearchError('Cannot identify the checkout; verify the HEAD commit', 'AUTORESEARCH_WORKTREE_FAILED')
  }
  // Ignore upstream changes: a fetch does not change the local candidate.
  const status = records.filter(line => !line.startsWith('# ')).join('\0')
  // The status includes full index object ids, modes, paths and both change columns.
  const hash = createHash('sha256').update(`${head}\0${branch}\0${status}\0`)
  const { files } = candidatePaths(cwd, status)
  const buffer = Buffer.allocUnsafe(64 * 1024)
  try {
    for (const { path, mode, link } of files) {
      hash.update(`${mode}\0`).update(fileDigest(join(cwd, path), link, buffer))
    }
  } catch (cause) {
    throw new AutoresearchError('Cannot read experiment files; inspect the checkout', 'AUTORESEARCH_WORKTREE_FAILED', { cause })
  }
  return hash.digest('hex')
}

function gitPaths(cwd: string, args: readonly string[], paths: Set<string>): void {
  if (!paths.size) return
  const input = Array.from(paths, path => `:(literal)${path}\0`).join('')
  gitOutput(cwd, [...args, '--pathspec-from-file=-', '--pathspec-file-nul'], input)
}

/**
 * Commit the candidate working files only. Other staged paths retain their index state.
 * @param cwd - research directory.
 * @param payload - commit summary description and structured result JSON.
 * @returns short commit hash, or null when no candidate changed.
 * @throws {AutoresearchError} on Git failure. A rejected commit can leave new files marked intent-to-add.
 */
export function commitExperiment(
  cwd: string,
  payload: { description: string; result: unknown },
): string | null {
  const status = candidateStatus(cwd)
  if (!status) return null
  const { untracked, paths } = candidatePaths(cwd, status)
  if (!untracked.size) {
    const diff = gitProbe(cwd, ['diff', '--quiet', '--no-ext-diff', 'HEAD', ...CANDIDATES], 1)
    if (diff !== null) return null
  }
  const body = `experiment: ${payload.description}\n\nResult: ${JSON.stringify(payload.result)}`
  gitPaths(cwd, ['add', '--intent-to-add'], untracked)
  gitPaths(cwd, ['commit', '--only', '--quiet', '-m', body], paths)
  return shortHash(cwd)
}

/**
 * Restore changed index and working files to HEAD, unlinking only listed untracked candidates.
 * @param cwd - research directory.
 * @throws {AutoresearchError} on partial or unverifiable rollback. Inspect the checkout before retrying.
 */
export function rollbackWorkingTree(cwd: string): void {
  const status = candidateStatus(cwd)
  if (!status) return
  const head = git(cwd, ['rev-parse', '--verify', 'HEAD^{commit}'])
  try {
    const { tracked, untracked } = candidatePaths(cwd, status)
    gitPaths(cwd, ['restore', `--source=${head}`, '--staged', '--worktree'], tracked)
    for (const path of untracked) {
      // A staged deletion can also appear as untracked; restore already replaced that path.
      if (!tracked.has(path)) unlinkSync(join(cwd, path))
    }
  } catch (cause) {
    if (cause instanceof AutoresearchError) throw cause
    throw new AutoresearchError('Rollback failed; inspect remaining changes', 'AUTORESEARCH_WORKTREE_FAILED', { cause })
  }
  if (isDirty(cwd) || git(cwd, ['rev-parse', '--verify', 'HEAD']) !== head) {
    throw new AutoresearchError(
      'Rollback incomplete; inspect the working tree and index before continuing',
      'AUTORESEARCH_WORKTREE_FAILED',
    )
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
