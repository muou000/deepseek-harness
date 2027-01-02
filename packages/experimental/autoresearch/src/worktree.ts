/**
 * Git worktree inspection, validation, native worktree fallback, `.auto/`
 * scaffold synchronization, and linked-worktree isolation provider.
 * @module @muou000/dsh-autoresearch/worktree
 */

import { randomBytes } from 'node:crypto'
import {
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { AutoresearchError } from './error.ts'
import {
  commitExperiment,
  currentBranch,
  git,
  gitProbe,
  isDirty,
  isGitRepo,
  rollbackWorkingTree,
  shortHash,
} from './git.ts'
import { readSessionConfig, writeDashboard } from './ledger.ts'
import {
  AUTO_DIR,
  BENCHMARK_SCRIPT_NAMES,
  CHECKS_SCRIPT_NAMES,
  CONFIG_FILE,
  IDEAS_FILE,
  LOG_FILE,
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
  const raw = git(cwd, ['worktree', 'list', '--porcelain', '-z'])
  if (!raw) return []
  const entries: GitWorktreeEntry[] = []
  let current: { path: string; head: string; branch: string | null; bare: boolean } | null = null
  const flush = (): void => {
    if (current !== null) entries.push(current)
    current = null
  }
  for (const line of raw.split('\0')) {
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

type Checkout = Pick<WorktreeInfo, 'path' | 'repositoryRoot' | 'isLinkedWorktree'>

/**
 * Read checkout paths without resolving HEAD or the current branch.
 * @param cwd - directory to inspect.
 * @returns checkout locations, or null outside Git.
 */
export function inspectCheckout(cwd: string): Checkout | null {
  const paths = gitProbe(cwd, ['rev-parse', '--show-toplevel', '--git-dir', '--git-common-dir'], 128)?.split(/\r?\n/)
  if (!paths && !isGitRepo(cwd)) return null
  // Git emits unescaped paths. Query separately for embedded newlines or to surface a bare repository error.
  const [
    root = git(cwd, ['rev-parse', '--show-toplevel']),
    dir = git(cwd, ['rev-parse', '--git-dir']),
    common = git(cwd, ['rev-parse', '--git-common-dir']),
  ] = paths?.length === 3 ? paths : []
  const topLevel = normalizeCanonicalPath(root)
  const linked = !sameCanonicalPath(resolve(cwd, dir), resolve(cwd, common))
  let repositoryRoot = topLevel
  if (linked) {
    const primary = listWorktrees(cwd)[0]
    if (!primary) {
      throw new AutoresearchError('Git did not list the primary checkout', 'AUTORESEARCH_WORKTREE_FAILED')
    }
    repositoryRoot = primary.path
  }
  return { path: topLevel, repositoryRoot, isLinkedWorktree: linked }
}

/**
 * Inspect whether `cwd` is inside a main checkout or a linked Git worktree.
 * @param cwd - directory to inspect.
 * @returns worktree snapshot, or `null` when `cwd` is not a Git repository.
 */
export function inspectWorktree(cwd: string): WorktreeInfo | null {
  const checkout = inspectCheckout(cwd)
  if (!checkout) return null
  const commit = gitProbe(cwd, ['rev-parse', '--short=7', '--verify', '--quiet', 'HEAD'], 1) ?? ''
  return { ...checkout, branch: currentBranch(cwd), commit }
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
  if (repoCwd !== undefined && gitProbe(repoCwd, ['check-ref-format', '--branch', trimmed], 128) !== trimmed) {
    throw new AutoresearchError(`invalid Git branch/worktree name "${trimmed}"`, 'AUTORESEARCH_INVALID_ARGS')
  }
  return trimmed
}

/**
 * Generate a flat hyphenated worktree and branch name that will not collide
 * with `finalize_experiments`'s `autoresearch/<goal>/NN-<slug>` ref namespace.
 * @param prefix - validated branch/directory prefix (e.g. `autoresearch-`).
 * @param _hint - accepted for compatibility but never copied into a Git ref or directory.
 * @returns generated branch and checkout directory name.
 */
export function generateWorktreeName(prefix: string, _hint?: string): string {
  return `${prefix}${randomBytes(4).toString('hex')}`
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
  const info = inspectCheckout(repoCwd)
  return info && findPoolWorktreeIn(info, poolDir, name)
}

/**
 * Find a named worktree using the checkout inspected for this operation.
 * @param info - source checkout paths.
 * @param poolDir - relative pool directory.
 * @param name - worktree name.
 * @returns registered worktree or null.
 */
export function findPoolWorktreeIn(info: Checkout, poolDir: string, name: string): ReturnType<typeof findPoolWorktree> {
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
  return gitProbe(cwd, ['show-ref', '--verify', '--quiet', `refs/heads/${name}`], 1) !== null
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
  const info = inspectCheckout(repoCwd)
  if (info === null) {
    throw new AutoresearchError(
      'research directory is not a git repository; run git init there first',
      'AUTORESEARCH_NOT_GIT_REPO',
    )
  }
  return createNativeWorktreeIn(info, options)
}

/**
 * Create a linked checkout using paths inspected for this operation.
 * @param info - source checkout paths.
 * @param options - pool, branch name and optional base revision.
 * @returns created worktree and base commit.
 */
export function createNativeWorktreeIn(
  info: Checkout,
  options: Parameters<typeof createNativeWorktree>[1],
): ReturnType<typeof createNativeWorktree> {
  const poolDir = validateRelativePoolDirectory(options.poolDir)
  const name = validateWorktreeName(options.name, info.path)
  const from = options.from?.trim() || 'HEAD'

  let baseCommit: string
  try {
    baseCommit = git(info.path, ['rev-parse', '--verify', '--end-of-options', `${from}^{commit}`])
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
    git(info.repositoryRoot, [
      '-c', 'filter.lfs.smudge=',
      '-c', 'filter.lfs.required=false',
      'worktree', 'add', '-b', name, targetPath, baseCommit,
    ])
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

/**
 * Validate the workspace-relative name of a frozen benchmark input.
 * @param file - candidate input path using either path separator.
 * @returns POSIX path under `.auto/`, excluding session configuration and history.
 * @throws {AutoresearchError} when the input is not a portable relative file path.
 */
export function validateBenchmarkFile(file: string): string {
  const path = toPosixPath(file)
  const parts = path.split('/')
  if (parts[0] !== AUTO_DIR || parts.length < 2 || /[:\0]/.test(path)
    || parts.some(part => !part || /[. ]$/.test(part))
    || /^\.auto\/(?:log\.jsonl|config\.json)$/i.test(path)) {
    throw new AutoresearchError(
      'Invalid benchmark input. Use a relative file under .auto/ without dot segments, excluding log.jsonl and config.json.',
      'AUTORESEARCH_INVALID_ARGS',
    )
  }
  return path
}

function scaffoldPath(cwd: string, rel: string): string {
  let path = cwd
  for (const part of rel.split(sep)) {
    path = join(path, part)
    if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new AutoresearchError(`Cannot sync through a symbolic link: ${rel}`, 'AUTORESEARCH_WORKTREE_FAILED')
    }
  }
  return path
}

/**
 * Save a delivery copy outside a temporary checkout on explicit request.
 * @param cwd - Experiment checkout containing the ledger.
 * @param html - Static rendering of the current segment.
 * @returns Paths of the archive files in the primary checkout.
 */
export function archiveExperiment(cwd: string, html: string): { file: string; ledger: string } {
  const info = inspectWorktree(cwd)
  if (!info) throw new AutoresearchError('Archive requires a Git checkout.', 'AUTORESEARCH_NOT_GIT_REPO')
  const source = scaffoldPath(cwd, LOG_FILE)
  if (!existsSync(source)) throw new AutoresearchError('No experiment ledger to archive.', 'AUTORESEARCH_NO_SESSION')
  const root = scaffoldPath(info.repositoryRoot, join(AUTO_DIR, 'exports'))
  let directory = root
  try {
    mkdirSync(root, { recursive: true })
    directory = mkdtempSync(join(root, 'experiment-'))
    const ledger = join(directory, 'log.jsonl')
    copyFileSync(source, ledger, constants.COPYFILE_EXCL)
    return { ledger, file: writeDashboard(directory, html) }
  } catch (cause) {
    throw new AutoresearchError(`Archive incomplete; inspect ${directory}. The experiment ledger is unchanged.`, 'AUTORESEARCH_WORKTREE_FAILED', { cause })
  }
}

function copyFileIfAbsent(src: string, dst: string): boolean {
  if (!lstatSync(src, { throwIfNoEntry: false })?.isFile() || existsSync(dst)) return false
  mkdirSync(dirname(dst), { recursive: true })
  copyFileSync(src, dst, constants.COPYFILE_EXCL)
  return true
}

/**
 * Copy missing benchmark scripts, declared inputs, hooks, charter, ideas and portable settings.
 * Existing files remain unchanged. Session history and checkout-specific settings stay in the source.
 * @param sourceCwd - checkout providing the scaffolding files.
 * @param targetCwd - destination worktree checkout.
 * @param benchmarkFiles - additional workspace-relative files under `.auto/`.
 * @returns sorted POSIX relative paths copied into `targetCwd`.
 * @throws {AutoresearchError} on invalid paths, symlinks or copy failure. Earlier copies may remain.
 */
export function syncAutoScaffold(
  sourceCwd: string,
  targetCwd: string,
  benchmarkFiles: readonly string[] = [],
): string[] {
  const helpers = benchmarkFiles.map(file => join(validateBenchmarkFile(file)))
  if (sameCanonicalPath(sourceCwd, targetCwd)) return []
  try {
    const srcAuto = scaffoldPath(sourceCwd, AUTO_DIR)
    if (!existsSync(srcAuto) || !statSync(srcAuto).isDirectory()) return []
    const copied: string[] = []
    const candidates = [
      ...helpers,
      ...BENCHMARK_SCRIPT_NAMES.map(name => join(AUTO_DIR, name)),
      ...CHECKS_SCRIPT_NAMES.map(name => join(AUTO_DIR, name)),
      PROMPT_FILE,
      IDEAS_FILE,
    ]
    const hooks = scaffoldPath(sourceCwd, join(AUTO_DIR, 'hooks'))
    if (existsSync(hooks) && statSync(hooks).isDirectory()) {
      for (const entry of readdirSync(hooks, { recursive: true, withFileTypes: true })) {
        if (entry.isFile()) candidates.push(relative(sourceCwd, join(entry.parentPath, entry.name)))
      }
    }
    for (const rel of candidates) {
      if (copyFileIfAbsent(scaffoldPath(sourceCwd, rel), scaffoldPath(targetCwd, rel))) {
        copied.push(toPosixPath(rel))
      }
    }

    const srcConfigPath = scaffoldPath(sourceCwd, CONFIG_FILE)
    const dstConfigPath = scaffoldPath(targetCwd, CONFIG_FILE)
    if (existsSync(srcConfigPath) && !existsSync(dstConfigPath)) {
      const parsed = readSessionConfig(sourceCwd)
      const portable: Record<string, unknown> = {}
      for (const key of PORTABLE_CONFIG_KEYS) {
        if (parsed[key] !== undefined) portable[key] = parsed[key]
      }
      if (Object.keys(portable).length > 0) {
        mkdirSync(dirname(dstConfigPath), { recursive: true })
        writeFileSync(dstConfigPath, `${JSON.stringify(portable, null, 2)}\n`, { flag: 'wx' })
        copied.push(toPosixPath(CONFIG_FILE))
      }
    }
    return copied.sort()
  } catch (cause) {
    if (cause instanceof AutoresearchError) throw cause
    throw new AutoresearchError('Cannot sync .auto/ files; inspect both checkouts', 'AUTORESEARCH_WORKTREE_FAILED', { cause })
  }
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
