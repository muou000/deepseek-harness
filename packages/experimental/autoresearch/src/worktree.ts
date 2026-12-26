/**
 * Git worktree inspection, validation, native worktree fallback, `.auto/`
 * scaffold synchronization, and linked-worktree isolation provider.
 * @module @muou000/dsh-autoresearch/worktree
 */

import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { AutoresearchError } from './error.ts'
import {
  commitExperiment,
  currentBranch,
  git,
  isDirty,
  isGitRepo,
  rollbackWorkingTree,
  shortHash,
} from './git.ts'
import { readSessionConfig } from './ledger.ts'
import {
  AUTO_DIR,
  BENCHMARK_SCRIPT_NAMES,
  CHECKS_SCRIPT_NAMES,
  CONFIG_FILE,
  IDEAS_FILE,
  PROMPT_FILE,
} from './paths.ts'
import type {
  AutoresearchWorkspaceIsolation,
  WorktreeInfo,
} from './types.ts'

/** Entry returned by {@link listWorktrees} from `git worktree list --porcelain`. */
export interface GitWorktreeEntry {
  readonly path: string
  readonly head: string
  readonly branch: string | null
  readonly bare: boolean
}

const PORTABLE_CONFIG_KEYS = [
  'maxIterations',
  'consecutiveFailures',
  'auditBypass',
  'isolationMode',
] as const

function formatError(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function toPosixPath(value: string): string {
  return value.replaceAll('\\', '/')
}

/**
 * Canonicalize a filesystem path via `realpathSync.native`, falling back to
 * `path.resolve` when the target does not exist yet.
 * @param filePath - path to canonicalize.
 * @returns canonical absolute path when available, otherwise resolved path.
 */
export function normalizeCanonicalPath(filePath: string): string {
  try {
    return realpathSync.native(filePath)
  } catch (_missingOrInaccessible) {
    // Callers validate existence separately when required; keep a resolved path for comparisons.
    return resolve(filePath)
  }
}

/**
 * Compare two paths by canonical identity, ignoring ASCII/case differences on Windows.
 * @param a - first path.
 * @param b - second path.
 * @returns whether both paths refer to the same canonical location.
 */
export function sameCanonicalPath(a: string, b: string): boolean {
  const left = normalizeCanonicalPath(a)
  const right = normalizeCanonicalPath(b)
  return process.platform === 'win32'
    ? left.toLowerCase() === right.toLowerCase()
    : left === right
}

/**
 * Parse registered Git worktrees from `git worktree list --porcelain`.
 * @param cwd - directory inside the repository.
 * @returns registered worktree entries with canonicalized paths.
 */
export function listWorktrees(cwd: string): GitWorktreeEntry[] {
  const raw = git(cwd, ['worktree', 'list', '--porcelain'])
  if (!raw) return []
  const entries: GitWorktreeEntry[] = []
  let current: { path: string; head: string; branch: string | null; bare: boolean } | null = null
  const flush = (): void => {
    if (current !== null) entries.push(current)
    current = null
  }
  for (const line of raw.split(/\r?\n/)) {
    if (line.length === 0) {
      flush()
      continue
    }
    if (line.startsWith('worktree ')) {
      flush()
      current = {
        path: normalizeCanonicalPath(line.slice('worktree '.length)),
        head: '',
        branch: null,
        bare: false,
      }
      continue
    }
    if (current === null) continue
    if (line.startsWith('HEAD ')) {
      current.head = line.slice('HEAD '.length).trim()
    } else if (line.startsWith('branch ')) {
      const ref = line.slice('branch '.length).trim()
      current.branch = ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref
    } else if (line === 'bare') {
      current.bare = true
    }
  }
  flush()
  return entries
}

/**
 * Inspect whether `cwd` is inside a main checkout or a linked Git worktree.
 * @param cwd - directory to inspect.
 * @returns worktree snapshot, or `null` when `cwd` is not a Git repository.
 */
export function inspectWorktree(cwd: string): WorktreeInfo | null {
  if (!isGitRepo(cwd)) return null
  const topLevel = normalizeCanonicalPath(git(cwd, ['rev-parse', '--show-toplevel']))
  const gitDir = normalizeCanonicalPath(resolve(cwd, git(cwd, ['rev-parse', '--git-dir'])))
  const commonDir = normalizeCanonicalPath(resolve(cwd, git(cwd, ['rev-parse', '--git-common-dir'])))
  const linked = !sameCanonicalPath(gitDir, commonDir)
  let repositoryRoot = topLevel
  if (linked) {
    let entries: GitWorktreeEntry[] = []
    try {
      entries = listWorktrees(cwd)
    } catch (_worktreeListFailed) {
      // Fall back to the parent directory of the shared Git directory when listing fails.
    }
    const primary = entries[0]
    repositoryRoot = primary !== undefined ? primary.path : dirname(commonDir)
  }
  let commit = ''
  try {
    commit = shortHash(cwd)
  } catch (_unbornHead) {
    // Unborn repositories have no HEAD commit yet.
  }
  return {
    path: topLevel,
    repositoryRoot,
    isLinkedWorktree: linked,
    branch: currentBranch(cwd),
    commit,
  }
}

/**
 * Check whether `cwd` sits inside a linked Git worktree rather than the main checkout.
 * @param cwd - directory to inspect.
 * @returns `true` when `cwd` belongs to a linked worktree.
 */
export function isLinkedWorktree(cwd: string): boolean {
  return inspectWorktree(cwd)?.isLinkedWorktree === true
}

/**
 * Format a worktree path for ledger persistence: POSIX-normalized relative path
 * when inside `repositoryRoot`, otherwise the canonical absolute path.
 * @param worktreePath - linked worktree checkout path.
 * @param repositoryRoot - source repository root path.
 * @returns compact portable path string for `.auto/log.jsonl`.
 */
export function formatWorktreeRef(worktreePath: string, repositoryRoot: string): string {
  const canonicalWt = normalizeCanonicalPath(worktreePath)
  const canonicalRoot = normalizeCanonicalPath(repositoryRoot)
  const rel = relative(canonicalRoot, canonicalWt)
  const outside = rel.startsWith('..') || isAbsolute(rel)
  if (rel.length > 0 && !outside) {
    return toPosixPath(rel)
  }
  return canonicalWt
}

/**
 * Validate a relative worktree pool directory (rejecting traversal, drive letters, and backslashes).
 * @param value - candidate relative directory such as `.agents/worktrees`.
 * @returns validated relative directory string.
 * @throws {AutoresearchError} `AUTORESEARCH_INVALID_ARGS` when invalid.
 */
export function validateRelativePoolDirectory(value: string): string {
  const trimmed = value.trim()
  const parts = trimmed.split('/')
  const valid = trimmed.length > 0
    && !trimmed.includes('\\')
    && !trimmed.includes(':')
    && parts.every(part => part.length > 0 && part !== '.' && part !== '..')
  if (!valid) {
    throw new AutoresearchError(
      `worktreeDirectory "${value}" must be a relative path without dot segments, backslashes, or colons`,
      'AUTORESEARCH_INVALID_ARGS',
    )
  }
  return trimmed
}

/**
 * Validate a worktree name used for both branch creation and pool subdirectory naming.
 * @param name - candidate worktree name.
 * @param repoCwd - optional Git repository directory to run `git check-ref-format --branch`.
 * @returns trimmed valid name.
 * @throws {AutoresearchError} `AUTORESEARCH_INVALID_ARGS` when invalid.
 */
export function validateWorktreeName(name: string, repoCwd?: string): string {
  const trimmed = name.trim()
  const parts = trimmed.split('/')
  const validShape = trimmed.length > 0
    && !trimmed.startsWith('-')
    && !trimmed.includes('\\')
    && !trimmed.includes(':')
    && !trimmed.includes('..')
    && !/\s/.test(trimmed)
    && parts.every(part => part.length > 0 && part !== '.' && part !== '..')
  if (!validShape) {
    throw new AutoresearchError(
      `invalid worktree name "${name}": use a relative branch name without leading "-", whitespace, dot segments, backslashes, or colons`,
      'AUTORESEARCH_INVALID_ARGS',
    )
  }
  if (repoCwd !== undefined) {
    try {
      execFileSync('git', ['check-ref-format', '--branch', trimmed], { cwd: repoCwd, stdio: 'ignore' })
    } catch (err: unknown) {
      throw new AutoresearchError(
        `invalid Git branch/worktree name "${trimmed}"`,
        'AUTORESEARCH_INVALID_ARGS',
        { cause: err },
      )
    }
  }
  return trimmed
}

/**
 * Generate a flat hyphenated worktree and branch name that will not collide
 * with `finalize_experiments`'s `autoresearch/<goal>/NN-<slug>` ref namespace.
 * @param prefix - validated branch/directory prefix (e.g. `autoresearch-`).
 * @param hint - optional goal or segment name to slugify.
 * @returns generated branch and checkout directory name.
 */
export function generateWorktreeName(prefix: string, hint?: string): string {
  const slug = (hint ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24)
    .replace(/-+$/g, '')
  if (slug.length === 0) {
    return `${prefix}${randomBytes(4).toString('hex')}`
  }
  return `${prefix}${slug}-${randomBytes(2).toString('hex')}`
}

/**
 * Locate an existing registered worktree by name inside `<repositoryRoot>/<poolDir>`.
 * @param repoCwd - directory inside the repository.
 * @param poolDir - relative pool directory inside the repository root.
 * @param name - worktree directory/branch name inside the pool.
 * @returns matching registered worktree metadata, or `null` when absent.
 */
export function findPoolWorktree(
  repoCwd: string,
  poolDir: string,
  name: string,
): { path: string; branch: string; repositoryRoot: string } | null {
  const info = inspectWorktree(repoCwd)
  if (info === null) return null
  const validatedPool = validateRelativePoolDirectory(poolDir)
  const validatedName = validateWorktreeName(name, info.path)
  const target = normalizeCanonicalPath(join(info.repositoryRoot, validatedPool, validatedName))
  const found = listWorktrees(info.repositoryRoot).find(entry => sameCanonicalPath(entry.path, target))
  if (found === undefined) return null
  return {
    path: found.path,
    branch: found.branch ?? '',
    repositoryRoot: info.repositoryRoot,
  }
}

function branchRefExists(cwd: string, name: string): boolean {
  try {
    execFileSync('git', ['show-ref', '--verify', '--quiet', `refs/heads/${name}`], { cwd, stdio: 'ignore' })
    return true
  } catch (_missingBranch) {
    return false
  }
}

/**
 * Create a linked Git worktree natively when `@deepseek-ai/dsh-experimental-worktree`
 * is not mounted. Writes `<poolDir>/.gitignore` with `*\n` only when creating the pool.
 * @param repoCwd - directory inside the source Git repository.
 * @param options - pool directory, new worktree/branch name, and optional base revision (`from`).
 * @returns canonical checkout path, branch name, resolved base commit, and repository root.
 * @throws {AutoresearchError} when not a Git repo, target/branch exists, revision is missing, or Git fails.
 */
export function createNativeWorktree(
  repoCwd: string,
  options: { poolDir: string; name: string; from?: string | undefined },
): { path: string; branch: string; baseCommit: string; repositoryRoot: string } {
  const info = inspectWorktree(repoCwd)
  if (info === null) {
    throw new AutoresearchError(
      'research directory is not a git repository; run git init there first',
      'AUTORESEARCH_NOT_GIT_REPO',
    )
  }
  const poolDir = validateRelativePoolDirectory(options.poolDir)
  const name = validateWorktreeName(options.name, info.path)
  const from = options.from?.trim() || 'HEAD'

  let baseCommit: string
  try {
    baseCommit = git(info.path, ['rev-parse', '--verify', `${from}^{commit}`])
  } catch (err: unknown) {
    throw new AutoresearchError(
      `cannot resolve base revision "${from}" to a local commit (make an initial commit first if HEAD is unborn)`,
      'AUTORESEARCH_WORKTREE_FAILED',
      { cause: err },
    )
  }

  if (branchRefExists(info.repositoryRoot, name)) {
    throw new AutoresearchError(
      `branch "${name}" already exists; choose a different worktree_name or enter the existing worktree`,
      'AUTORESEARCH_WORKTREE_FAILED',
    )
  }

  const poolRoot = join(info.repositoryRoot, poolDir)
  const targetPath = join(poolRoot, name)
  if (existsSync(targetPath)) {
    throw new AutoresearchError(
      `worktree path "${targetPath}" already exists; choose a different worktree_name`,
      'AUTORESEARCH_WORKTREE_FAILED',
    )
  }

  mkdirSync(dirname(poolRoot), { recursive: true })
  let createdPool = false
  try {
    mkdirSync(poolRoot)
    createdPool = true
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException).code
    if (code !== 'EEXIST' || !statSync(poolRoot).isDirectory()) {
      throw new AutoresearchError(
        `failed to prepare worktree pool directory "${poolRoot}": ${formatError(err)}`,
        'AUTORESEARCH_WORKTREE_FAILED',
        { cause: err },
      )
    }
  }
  if (createdPool) {
    writeFileSync(join(poolRoot, '.gitignore'), '*\n', { flag: 'wx' })
  }
  mkdirSync(dirname(targetPath), { recursive: true })

  try {
    execFileSync(
      'git',
      [
        '-c', 'filter.lfs.smudge=',
        '-c', 'filter.lfs.required=false',
        'worktree', 'add',
        '-b', name,
        targetPath,
        baseCommit,
      ],
      {
        cwd: info.repositoryRoot,
        env: { ...process.env, GIT_NO_LAZY_FETCH: '1' },
        stdio: 'pipe',
      },
    )
  } catch (err: unknown) {
    throw new AutoresearchError(
      `failed to create git worktree "${name}" at "${targetPath}": ${formatError(err)}`,
      'AUTORESEARCH_WORKTREE_FAILED',
      { cause: err },
    )
  }

  return {
    path: normalizeCanonicalPath(targetPath),
    branch: name,
    baseCommit,
    repositoryRoot: info.repositoryRoot,
  }
}

function copyFileIfAbsent(src: string, dst: string): boolean {
  if (!existsSync(src) || existsSync(dst)) return false
  if (!statSync(src).isFile()) return false
  mkdirSync(dirname(dst), { recursive: true })
  copyFileSync(src, dst)
  try {
    chmodSync(dst, statSync(src).mode)
  } catch (_chmodUnsupported) {
    // Windows filesystems may ignore POSIX mode bits.
  }
  return true
}

function copyDirRecursiveIfAbsent(srcDir: string, dstDir: string, rootDir: string, copied: string[]): void {
  if (!existsSync(srcDir) || !statSync(srcDir).isDirectory()) return
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    const src = join(srcDir, entry.name)
    const dst = join(dstDir, entry.name)
    if (entry.isDirectory()) {
      copyDirRecursiveIfAbsent(src, dst, rootDir, copied)
    } else if (entry.isFile() && copyFileIfAbsent(src, dst)) {
      copied.push(toPosixPath(relative(rootDir, dst)))
    }
  }
}

/**
 * Copy missing `.auto/` scaffolding (benchmark scripts, checks scripts, charter,
 * ideas, hooks, and portable config fields) from `sourceCwd` into `targetCwd`.
 * Never overwrites existing target files and never copies `log.jsonl`, `workingDir`,
 * `autoresearchOff`, `pendingChecksFailed`, or `benchmarkHashes`.
 * @param sourceCwd - checkout providing the scaffolding files.
 * @param targetCwd - destination worktree checkout.
 * @returns sorted POSIX relative paths copied into `targetCwd`.
 */
export function syncAutoScaffold(sourceCwd: string, targetCwd: string): string[] {
  if (sameCanonicalPath(sourceCwd, targetCwd)) return []
  const srcAuto = join(sourceCwd, AUTO_DIR)
  if (!existsSync(srcAuto) || !statSync(srcAuto).isDirectory()) return []
  const copied: string[] = []

  const candidates = [
    ...BENCHMARK_SCRIPT_NAMES.map(name => join(AUTO_DIR, name)),
    ...CHECKS_SCRIPT_NAMES.map(name => join(AUTO_DIR, name)),
    PROMPT_FILE,
    IDEAS_FILE,
  ]
  for (const rel of candidates) {
    if (copyFileIfAbsent(join(sourceCwd, rel), join(targetCwd, rel))) {
      copied.push(toPosixPath(rel))
    }
  }

  copyDirRecursiveIfAbsent(
    join(srcAuto, 'hooks'),
    join(targetCwd, AUTO_DIR, 'hooks'),
    targetCwd,
    copied,
  )

  const srcConfigPath = join(sourceCwd, CONFIG_FILE)
  const dstConfigPath = join(targetCwd, CONFIG_FILE)
  if (existsSync(srcConfigPath) && !existsSync(dstConfigPath)) {
    const parsed = readSessionConfig(sourceCwd)
    const portable: Record<string, unknown> = {}
    for (const key of PORTABLE_CONFIG_KEYS) {
      if (parsed[key] !== undefined) portable[key] = parsed[key]
    }
    if (Object.keys(portable).length > 0) {
      mkdirSync(dirname(dstConfigPath), { recursive: true })
      writeFileSync(dstConfigPath, `${JSON.stringify(portable, null, 2)}\n`, 'utf8')
      copied.push(toPosixPath(CONFIG_FILE))
    }
  }

  return copied.sort()
}

/**
 * Require `cwd` to sit inside a linked Git worktree before mutating Git state.
 * @param cwd - directory to validate.
 * @param operation - short operation label included in the error message.
 * @returns verified linked-worktree snapshot.
 * @throws {AutoresearchError} `AUTORESEARCH_WORKTREE_REQUIRED` when outside a linked worktree.
 */
export function assertInLinkedWorktree(cwd: string, operation: string): WorktreeInfo {
  const info = inspectWorktree(cwd)
  if (info === null || !info.isLinkedWorktree) {
    throw new AutoresearchError(
      `refusing to ${operation} in main checkout "${cwd}" while isolation_mode is "worktree"; enter a linked worktree with /autoresearch worktree or pass isolation_mode: "in-place"`,
      'AUTORESEARCH_WORKTREE_REQUIRED',
    )
  }
  return info
}

/**
 * Create the default linked-worktree Git isolation provider.
 * Refuses `commit` and `rollback` outside a linked Git worktree.
 * @returns linked-worktree {@link AutoresearchWorkspaceIsolation} implementation.
 */
export function createWorktreeGitIsolation(): AutoresearchWorkspaceIsolation {
  return {
    id: 'worktree',
    isGitRepo,
    isDirty,
    currentBranch,
    shortHash,
    inspectWorktree,
    commit(cwd, payload) {
      assertInLinkedWorktree(cwd, 'commit')
      return commitExperiment(cwd, payload)
    },
    rollback(cwd) {
      assertInLinkedWorktree(cwd, 'rollback')
      rollbackWorkingTree(cwd)
    },
  }
}
