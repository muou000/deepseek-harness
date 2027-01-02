import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AutoresearchError } from '../src/error.ts'
import { finalizeExperiments } from '../src/finalize.ts'
import { currentBranch, git } from '../src/git.ts'
import {
  createNativeWorktree,
  createWorktreeGitIsolation,
  findPoolWorktree,
  formatWorktreeRef,
  generateWorktreeName,
  inspectWorktree,
  isLinkedWorktree,
  listWorktrees,
  sameCanonicalPath,
  syncAutoScaffold,
  validateRelativePoolDirectory,
  validateWorktreeName,
} from '../src/worktree.ts'

const dirs: string[] = []
function initRepo(commit = true): string {
  const repo = mkdtempSync(join(tmpdir(), 'dsh-ar-wt-'))
  dirs.push(repo)
  execFileSync('git', ['init', '-b', 'main'], { cwd: repo, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: repo, stdio: 'ignore' })
  execFileSync('git', ['config', 'core.autocrlf', 'false'], { cwd: repo, stdio: 'ignore' })
  writeFileSync(join(repo, 'a.txt'), 'a0\n', 'utf8')
  writeFileSync(join(repo, 'b.txt'), 'b0\n', 'utf8')
  if (commit) {
    execFileSync('git', ['add', '.'], { cwd: repo, stdio: 'ignore' })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repo, stdio: 'ignore' })
  }
  return repo
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('worktree helpers', () => {
  it('inspects non-git dirs, main checkouts, and linked worktrees accurately', () => {
    const plain = mkdtempSync(join(tmpdir(), 'dsh-ar-plain-'))
    dirs.push(plain)
    expect(inspectWorktree(plain)).toBeNull()
    expect(isLinkedWorktree(plain)).toBe(false)

    const repo = initRepo()
    const mainInfo = inspectWorktree(repo)
    expect(mainInfo).not.toBeNull()
    expect(mainInfo!.isLinkedWorktree).toBe(false)
    expect(mainInfo!.branch).toBe('main')
    expect(sameCanonicalPath(mainInfo!.path, mainInfo!.repositoryRoot)).toBe(true)

    const created = createNativeWorktree(repo, { poolDir: '.agents/worktrees', name: 'autoresearch-inspect' })
    const wtInfo = inspectWorktree(created.path)
    expect(wtInfo).not.toBeNull()
    expect(wtInfo!.isLinkedWorktree).toBe(true)
    expect(wtInfo!.branch).toBe('autoresearch-inspect')
    const nested = join(created.path, 'nested folder')
    mkdirSync(nested)
    expect(inspectWorktree(nested)).toEqual(wtInfo)
    expect(sameCanonicalPath(wtInfo!.repositoryRoot, repo)).toBe(true)
    expect(formatWorktreeRef(wtInfo!.path, wtInfo!.repositoryRoot)).toBe('.agents/worktrees/autoresearch-inspect')
    expect(listWorktrees(repo)).toHaveLength(2)
  }, 15_000)

  it('validates pool directories, worktree names, and generates flat non-colliding names', () => {
    expect(validateRelativePoolDirectory('.agents/worktrees')).toBe('.agents/worktrees')
    expect(() => validateRelativePoolDirectory('../escape')).toThrow(AutoresearchError)
    expect(() => validateRelativePoolDirectory('C:\\abs')).toThrow(AutoresearchError)
    expect(() => validateRelativePoolDirectory('')).toThrow(AutoresearchError)

    expect(validateWorktreeName('autoresearch-perf-12ab')).toBe('autoresearch-perf-12ab')
    expect(() => validateWorktreeName('-bad')).toThrow(AutoresearchError)
    expect(() => validateWorktreeName('bad name')).toThrow(AutoresearchError)
    expect(() => validateWorktreeName('bad..name')).toThrow(AutoresearchError)

    const name = generateWorktreeName('autoresearch-', 'Optimize /home/user/private-project')
    expect(name).toMatch(/^autoresearch-[0-9a-f]{8}$/)
    expect(name.includes('/')).toBe(false)

    const fallback = generateWorktreeName('autoresearch-', '优化性能')
    expect(fallback).toMatch(/^autoresearch-[0-9a-f]{8}$/)
  })

  it('creates native worktrees with pool .gitignore and rejects duplicate branch/path or unborn HEAD', () => {
    const unborn = initRepo(false)
    expect(inspectWorktree(unborn)?.commit).toBe('')
    let unbornErr: unknown
    try {
      createNativeWorktree(unborn, { poolDir: '.agents/worktrees', name: 'first' })
    } catch (err) {
      unbornErr = err
    }
    expect(unbornErr).toBeInstanceOf(AutoresearchError)
    expect((unbornErr as AutoresearchError).code).toBe('AUTORESEARCH_WORKTREE_FAILED')

    const repo = initRepo()
    const created = createNativeWorktree(repo, { poolDir: '.agents/worktrees', name: 'trial-1' })
    const ignoreFile = join(repo, '.agents', 'worktrees', '.gitignore')
    expect(existsSync(ignoreFile)).toBe(true)
    expect(readFileSync(ignoreFile, 'utf8')).toBe('*\n')

    const found = findPoolWorktree(repo, '.agents/worktrees', 'trial-1')
    expect(found).not.toBeNull()
    expect(sameCanonicalPath(found!.path, created.path)).toBe(true)
    expect(found!.branch).toBe('trial-1')

    // Preserves existing pool .gitignore when creating a second worktree.
    writeFileSync(ignoreFile, '*\n# custom\n', 'utf8')
    createNativeWorktree(repo, { poolDir: '.agents/worktrees', name: 'trial-2' })
    expect(readFileSync(ignoreFile, 'utf8')).toBe('*\n# custom\n')

    // Duplicate branch fails with AUTORESEARCH_WORKTREE_FAILED.
    let dupErr: unknown
    try {
      createNativeWorktree(repo, { poolDir: '.agents/worktrees', name: 'trial-1' })
    } catch (err) {
      dupErr = err
    }
    expect(dupErr).toBeInstanceOf(AutoresearchError)
    expect((dupErr as AutoresearchError).code).toBe('AUTORESEARCH_WORKTREE_FAILED')

    // Pre-existing path without branch fails with AUTORESEARCH_WORKTREE_FAILED.
    mkdirSync(join(repo, '.agents', 'worktrees', 'occupied'), { recursive: true })
    let pathErr: unknown
    try {
      createNativeWorktree(repo, { poolDir: '.agents/worktrees', name: 'occupied' })
    } catch (err) {
      pathErr = err
    }
    expect(pathErr).toBeInstanceOf(AutoresearchError)
    expect((pathErr as AutoresearchError).code).toBe('AUTORESEARCH_WORKTREE_FAILED')
  }, 15_000)

  it('copies only declared benchmark inputs, retaining existing target files', () => {
    const source = mkdtempSync(join(tmpdir(), 'dsh-ar-inputs-'))
    dirs.push(source)
    const target = join(source, 'target')
    mkdirSync(join(source, '.auto/data'), { recursive: true })
    mkdirSync(join(target, '.auto'), { recursive: true })
    writeFileSync(join(source, '.auto/data/test.bin'), Buffer.from([0, 0xff]))
    writeFileSync(join(source, '.auto/data/other.bin'), 'untouched')
    writeFileSync(join(source, '.auto/keep.txt'), 'source')
    writeFileSync(join(target, '.auto/keep.txt'), 'target')
    const inputs = ['.auto\\data\\test.bin', '.auto/keep.txt']
    expect(syncAutoScaffold(source, target, inputs)).toEqual(['.auto/data/test.bin'])
    expect(syncAutoScaffold(source, target, inputs)).toEqual([])
    expect(readFileSync(join(target, '.auto/data/test.bin'))).toEqual(Buffer.from([0, 0xff]))
    expect(readFileSync(join(target, '.auto/keep.txt'), 'utf8')).toBe('target')
    expect(existsSync(join(target, '.auto/data/other.bin'))).toBe(false)
  })

  it('rejects absolute, traversing and session-state inputs before copying files', () => {
    const source = mkdtempSync(join(tmpdir(), 'dsh-ar-inputs-'))
    dirs.push(source)
    mkdirSync(join(source, '.auto'))
    writeFileSync(join(source, '.auto/data.txt'), 'source')
    const target = join(source, 'target')
    for (const file of [
      'outside', '.auto/../outside', '.auto/data/../file', '.auto\\..\\outside', '/.auto/file', 'C:\\.auto\\file',
      '.auto/config.json', '.auto/LOG.jsonl', '.auto/', '.auto/x:stream', join(source, '.auto/data.txt'),
    ]) {
      expect(() => syncAutoScaffold(source, target, ['.auto/data.txt', file])).toThrow(AutoresearchError)
    }
    expect(existsSync(target)).toBe(false)
  })

  it('rejects links in the source or target path of a declared input', () => {
    const source = mkdtempSync(join(tmpdir(), 'dsh-ar-links-'))
    dirs.push(source)
    const external = join(source, 'outside')
    const target = join(source, 'target')
    mkdirSync(external)
    mkdirSync(join(source, '.auto/real'), { recursive: true })
    mkdirSync(join(target, '.auto'), { recursive: true })
    writeFileSync(join(source, '.auto/real/input'), 'source')
    writeFileSync(join(external, 'data'), 'external')
    symlinkSync(external, join(source, '.auto/link'), 'junction')
    symlinkSync(external, join(target, '.auto/real'), 'junction')
    expect(() => syncAutoScaffold(source, target, ['.auto/link/data'])).toThrow(AutoresearchError)
    expect(() => syncAutoScaffold(source, target, ['.auto/real/input'])).toThrow(AutoresearchError)
    expect(existsSync(join(target, '.auto/link/data'))).toBe(false)
    expect(existsSync(join(external, 'input'))).toBe(false)
  })

  it('syncs .auto/ scaffolding without copying log.jsonl or non-portable config keys and never overwrites', () => {
    const repo = initRepo()
    mkdirSync(join(repo, '.auto', 'hooks'), { recursive: true })
    writeFileSync(join(repo, '.auto', 'measure.mjs'), 'console.log("METRIC time_ms=1")\n', 'utf8')
    writeFileSync(join(repo, '.auto', 'checks.mjs'), 'process.exit(0)\n', 'utf8')
    writeFileSync(join(repo, '.auto', 'prompt.md'), '# Charter\n', 'utf8')
    writeFileSync(join(repo, '.auto', 'ideas.md'), '- idea 1\n', 'utf8')
    writeFileSync(join(repo, '.auto', 'log.jsonl'), '{"type":"config","segment":1}\n', 'utf8')
    writeFileSync(join(repo, '.auto', 'hooks', 'before.mjs'), '// before hook\n', 'utf8')
    writeFileSync(
      join(repo, '.auto', 'config.json'),
      JSON.stringify({
        maxIterations: 12,
        consecutiveFailures: 4,
        isolationMode: 'worktree',
        workingDir: '/should/not/copy',
        autoresearchOff: true,
        benchmarkHashes: { measure: 'abc', checks: 'def' },
      }),
      'utf8',
    )

    const wt = createNativeWorktree(repo, { poolDir: '.agents/worktrees', name: 'sync-test' })
    mkdirSync(join(wt.path, '.auto'), { recursive: true })
    writeFileSync(join(wt.path, '.auto', 'ideas.md'), '# Existing ideas\n', 'utf8')

    const copied = syncAutoScaffold(repo, wt.path)
    expect(copied).toEqual([
      '.auto/checks.mjs',
      '.auto/config.json',
      '.auto/hooks/before.mjs',
      '.auto/measure.mjs',
      '.auto/prompt.md',
    ])
    expect(existsSync(join(wt.path, '.auto', 'log.jsonl'))).toBe(false)
    expect(readFileSync(join(wt.path, '.auto', 'ideas.md'), 'utf8')).toBe('# Existing ideas\n')
    expect(JSON.parse(readFileSync(join(wt.path, '.auto', 'config.json'), 'utf8'))).toEqual({
      maxIterations: 12,
      consecutiveFailures: 4,
      isolationMode: 'worktree',
    })
  })

  it('refuses commit/rollback in main checkout and isolates mutations inside a linked worktree', () => {
    const repo = initRepo()
    const iso = createWorktreeGitIsolation()

    let commitErr: unknown
    try {
      iso.commit(repo, { description: 'unsafe', result: { metric: 1 } })
    } catch (err) {
      commitErr = err
    }
    expect(commitErr).toBeInstanceOf(AutoresearchError)
    expect((commitErr as AutoresearchError).code).toBe('AUTORESEARCH_WORKTREE_REQUIRED')

    let rollbackErr: unknown
    try {
      iso.rollback(repo)
    } catch (err) {
      rollbackErr = err
    }
    expect(rollbackErr).toBeInstanceOf(AutoresearchError)
    expect((rollbackErr as AutoresearchError).code).toBe('AUTORESEARCH_WORKTREE_REQUIRED')

    const wt = createNativeWorktree(repo, { poolDir: '.agents/worktrees', name: 'autoresearch-iso' })
    writeFileSync(join(wt.path, 'a.txt'), 'a1\n', 'utf8')
    const hash = iso.commit(wt.path, { description: 'safe update', result: { metric: 1 } })
    expect(hash).toMatch(/^[0-9a-f]{7}$/)
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('a0\n')
    expect(readFileSync(join(wt.path, 'a.txt'), 'utf8')).toBe('a1\n')

    writeFileSync(join(wt.path, 'a.txt'), 'broken\n', 'utf8')
    iso.rollback(wt.path)
    expect(readFileSync(join(wt.path, 'a.txt'), 'utf8')).toBe('a1\n')
  }, 15_000)

  it('finalizes kept commits inside a linked worktree without touching the main checkout', () => {
    const repo = initRepo()
    const wt = createNativeWorktree(repo, { poolDir: '.agents/worktrees', name: 'autoresearch-fin' })

    writeFileSync(join(wt.path, 'a.txt'), 'a1\n', 'utf8')
    execFileSync('git', ['add', 'a.txt'], { cwd: wt.path, stdio: 'ignore' })
    execFileSync('git', ['commit', '-m', 'experiment: a'], { cwd: wt.path, stdio: 'ignore' })
    const c1 = git(wt.path, ['rev-parse', 'HEAD'])

    writeFileSync(join(wt.path, 'b.txt'), 'b1\n', 'utf8')
    execFileSync('git', ['add', 'b.txt'], { cwd: wt.path, stdio: 'ignore' })
    execFileSync('git', ['commit', '-m', 'experiment: b'], { cwd: wt.path, stdio: 'ignore' })
    const c2 = git(wt.path, ['rev-parse', 'HEAD'])

    const result = finalizeExperiments(wt.path, {
      base: 'main',
      goal: 'wt-demo',
      groups: [
        { title: 'perf: a', last_commit: c1, slug: 'a' },
        { title: 'perf: b', last_commit: c2, slug: 'b' },
      ],
    })
    expect(result.ok).toBe(true)
    expect(result.branches).toEqual(['autoresearch/wt-demo/01-a', 'autoresearch/wt-demo/02-b'])
    expect(currentBranch(wt.path)).toBe('autoresearch-fin')
    expect(currentBranch(repo)).toBe('main')
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('a0\n')
    expect(readFileSync(join(repo, 'b.txt'), 'utf8')).toBe('b0\n')
  }, 15_000)
})
