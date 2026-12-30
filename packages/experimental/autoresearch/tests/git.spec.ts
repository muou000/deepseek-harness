import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AutoresearchError } from '../src/error.ts'
import {
  commitExperiment, currentBranch, experimentFingerprint, git, isDirty, isGitRepo, rollbackWorkingTree,
} from '../src/git.ts'

const dirs: string[] = []
function initRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ar-git-'))
  dirs.push(dir)
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['config', 'core.autocrlf', 'false'], { cwd: dir, stdio: 'ignore' })
  writeFileSync(join(dir, 'app.txt'), 'v1\n', 'utf8')
  execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' })
  return dir
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('git isolation', () => {
  it('distinguishes branches, detached checkouts and commits with identical files', () => {
    const repo = initRepo()
    const base = experimentFingerprint(repo)
    git(repo, ['switch', '-c', 'trial'])
    const branch = experimentFingerprint(repo)
    expect(branch).not.toBe(base)
    git(repo, ['commit', '--allow-empty', '-m', 'new HEAD'])
    const next = experimentFingerprint(repo)
    expect(next).not.toBe(branch)
    git(repo, ['switch', '--detach'])
    expect(experimentFingerprint(repo)).not.toBe(next)
  })

  it('includes untracked bytes but excludes ignored files and staged session artifacts', () => {
    const repo = initRepo()
    const clean = experimentFingerprint(repo)
    git(repo, ['config', 'status.showUntrackedFiles', 'no'])
    writeFileSync(join(repo, '.git/info/exclude'), '*.cache\n')
    writeFileSync(join(repo, 'ignore.cache'), 'cache')
    mkdirSync(join(repo, '.auto'))
    writeFileSync(join(repo, '.auto/log.jsonl'), 'ledger')
    writeFileSync(join(repo, 'autoresearch-dashboard.html'), 'dashboard')
    git(repo, ['add', '--force', '.auto', 'autoresearch-dashboard.html'])
    expect(experimentFingerprint(repo)).toBe(clean)

    const extra = join(repo, 'new [1].bin')
    writeFileSync(extra, Buffer.from([0, 0xff]))
    const added = experimentFingerprint(repo)
    expect(added).not.toBe(clean)
    writeFileSync(extra, Buffer.from([0, 0xfe]))
    expect(experimentFingerprint(repo)).not.toBe(added)
  })

  it('fingerprints staged and unstaged bytes independently', () => {
    const repo = initRepo()
    const clean = experimentFingerprint(repo)
    const app = join(repo, 'app.txt')
    writeFileSync(app, 'stage 1')
    git(repo, ['add', 'app.txt'])
    writeFileSync(app, 'working 1')
    const staged = experimentFingerprint(repo)
    writeFileSync(app, 'stage 2')
    git(repo, ['add', 'app.txt'])
    writeFileSync(app, 'working 1')
    const restaged = experimentFingerprint(repo)
    expect(restaged).not.toBe(staged)
    writeFileSync(app, 'working 2')
    expect(experimentFingerprint(repo)).not.toBe(restaged)
    rollbackWorkingTree(repo)
    expect(experimentFingerprint(repo)).toBe(clean)
  })

  it('stops on an unreadable index instead of reporting a clean checkout', () => {
    const repo = initRepo()
    const index = join(repo, '.git/index')
    const original = readFileSync(index)
    writeFileSync(index, 'damaged')
    for (const read of [isDirty, experimentFingerprint]) {
      expect(() => read(repo)).toThrow(expect.objectContaining({
        name: 'AutoresearchError', code: 'AUTORESEARCH_WORKTREE_FAILED',
      }))
    }
    writeFileSync(index, original)
    expect(isDirty(repo)).toBe(false)
  })

  it('reports a newly visible untracked file after restore without cleaning it', () => {
    const repo = initRepo()
    writeFileSync(join(repo, '.gitignore'), 'hidden.txt\n')
    git(repo, ['add', '.gitignore'])
    writeFileSync(join(repo, 'hidden.txt'), 'keep')
    expect(() => { rollbackWorkingTree(repo) }).toThrow(/Rollback incomplete/)
    expect(readFileSync(join(repo, 'hidden.txt'), 'utf8')).toBe('keep')
    expect(isDirty(repo)).toBe(true)
  })

  it('restores a staged deletion when its path has also reappeared as untracked', () => {
    const repo = initRepo()
    git(repo, ['rm', 'app.txt'])
    writeFileSync(join(repo, 'app.txt'), 'replacement')
    writeFileSync(join(repo, 'intent.txt'), 'new')
    git(repo, ['add', '--intent-to-add', 'intent.txt'])
    rollbackWorkingTree(repo)
    expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('v1\n')
    expect(existsSync(join(repo, 'intent.txt'))).toBe(false)
    expect(isDirty(repo)).toBe(false)
  })

  it('does not restore a file over a directory with ignored data', () => {
    const repo = initRepo()
    rmSync(join(repo, 'app.txt'))
    mkdirSync(join(repo, 'app.txt'))
    writeFileSync(join(repo, '.git/info/exclude'), '*.cache\n')
    writeFileSync(join(repo, 'app.txt/result.cache'), 'keep')
    expect(() => { rollbackWorkingTree(repo) }).toThrow(AutoresearchError)
    expect(readFileSync(join(repo, 'app.txt/result.cache'), 'utf8')).toBe('keep')
  })

  it('keeps nested session artifacts out of commits and rollback', () => {
    const repo = initRepo()
    const log = join(repo, 'child/.auto/log.jsonl')
    const dashboard = join(repo, 'child/autoresearch-dashboard.html')
    mkdirSync(join(repo, 'child/.auto'), { recursive: true })
    writeFileSync(log, 'keep')
    writeFileSync(dashboard, 'keep')
    expect(commitExperiment(repo, { description: 'noop', result: {} })).toBeNull()
    writeFileSync(join(repo, 'child/ordinary.txt'), 'discard')
    rollbackWorkingTree(repo)
    expect(readFileSync(log, 'utf8')).toBe('keep')
    expect(readFileSync(dashboard, 'utf8')).toBe('keep')
    expect(existsSync(join(repo, 'child/ordinary.txt'))).toBe(false)
  })

  it('keeps the original index when staged changes cancel out on disk', () => {
    const repo = initRepo()
    writeFileSync(join(repo, 'app.txt'), 'stage')
    git(repo, ['add', 'app.txt'])
    writeFileSync(join(repo, 'app.txt'), 'v1\n')
    expect(commitExperiment(repo, { description: 'empty', result: {} })).toBeNull()
    expect(git(repo, ['show', ':app.txt'])).toBe('stage')
  })

  it('leaves staged artifacts and sibling edits intact on commit and rollback', () => {
    const repo = initRepo()
    const work = join(repo, 'experiment')
    mkdirSync(join(work, '.auto'), { recursive: true })
    writeFileSync(join(work, '.auto/log.jsonl'), 'base')
    writeFileSync(join(work, 'autoresearch-dashboard.html'), 'base')
    writeFileSync(join(work, 'old.txt'), 'old')
    git(repo, ['add', '.'])
    git(repo, ['commit', '-m', 'tracked artifacts'])

    writeFileSync(join(repo, 'app.txt'), 'unrelated')
    writeFileSync(join(work, '.auto/log.jsonl'), 'staged')
    writeFileSync(join(work, 'autoresearch-dashboard.html'), 'staged')
    git(repo, ['add', '.'])
    writeFileSync(join(work, 'autoresearch-dashboard.html'), 'edited')
    const staged = git(repo, ['diff', '--cached'])
    expect(isDirty(work)).toBe(false)
    expect(commitExperiment(work, { description: 'noop', result: {} })).toBeNull()

    git(work, ['rm', 'old.txt'])
    writeFileSync(join(work, 'new [1].txt'), 'keep')
    expect(commitExperiment(work, { description: 'keep', result: {} })).not.toBeNull()
    expect(git(repo, ['show', '--pretty=', '--name-only', '--no-renames'])).toBe(
      'experiment/new [1].txt\nexperiment/old.txt',
    )
    expect(git(repo, ['diff', '--cached'])).toBe(staged)

    writeFileSync(join(work, 'new [1].txt'), 'discard')
    git(work, ['add', '--', 'new [1].txt'])
    rollbackWorkingTree(work)
    expect(git(repo, ['diff', '--cached'])).toBe(staged)
    expect(readFileSync(join(work, 'new [1].txt'), 'utf8')).toBe('keep')
    expect(readFileSync(join(work, '.auto/log.jsonl'), 'utf8')).toBe('staged')
    expect(readFileSync(join(work, 'autoresearch-dashboard.html'), 'utf8')).toBe('edited')
    expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('unrelated')
  })

  it('restores deletions and removes staged additions without cleaning ignored files or empty folders', () => {
    const repo = initRepo()
    git(repo, ['config', 'status.showUntrackedFiles', 'no'])
    writeFileSync(join(repo, '.git/info/exclude'), '*.cache\n.auto/\n')
    mkdirSync(join(repo, 'trial'))
    mkdirSync(join(repo, 'empty'))
    mkdirSync(join(repo, '.auto'))
    writeFileSync(join(repo, '.auto/log.jsonl'), 'keep')
    writeFileSync(join(repo, 'trial/result.cache'), 'keep')
    git(repo, ['rm', 'app.txt'])
    writeFileSync(join(repo, 'trial/staged.txt'), 'staged')
    git(repo, ['add', 'trial/staged.txt'])
    writeFileSync(join(repo, 'trial/staged.txt'), 'edited')
    writeFileSync(join(repo, 'trial/extra.txt'), 'untracked')
    rollbackWorkingTree(repo)
    expect(isDirty(repo)).toBe(false)
    expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('v1\n')
    expect(existsSync(join(repo, 'trial/staged.txt'))).toBe(false)
    expect(existsSync(join(repo, 'trial/extra.txt'))).toBe(false)
    expect(readFileSync(join(repo, 'trial/result.cache'), 'utf8')).toBe('keep')
    expect(readFileSync(join(repo, '.auto/log.jsonl'), 'utf8')).toBe('keep')
    expect(existsSync(join(repo, 'empty'))).toBe(true)
  })

  it('reports Git read and restore failures and can retry after the index lock clears', () => {
    const repo = initRepo()
    const missing = join(repo, 'missing')
    expect(() => isDirty(missing)).toThrow(AutoresearchError)
    expect(() => currentBranch(missing)).toThrow(AutoresearchError)
    writeFileSync(join(repo, 'app.txt'), 'pending')
    writeFileSync(join(repo, '.git/index.lock'), '')
    expect(() => commitExperiment(repo, { description: 'locked', result: {} })).toThrow(AutoresearchError)
    expect(() => { rollbackWorkingTree(repo) }).toThrow(AutoresearchError)
    expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('pending')
    rmSync(join(repo, '.git/index.lock'))
    rollbackWorkingTree(repo)
    expect(isDirty(repo)).toBe(false)
  })

  it('commits non-.auto changes and excludes .auto/', () => {
    const repo = initRepo()
    expect(isGitRepo(repo)).toBe(true)
    expect(currentBranch(repo)).toBe('main')

    mkdirSync(join(repo, '.auto'), { recursive: true })
    writeFileSync(join(repo, '.auto', 'log.jsonl'), '{"type":"config"}\n', 'utf8')
    expect(isDirty(repo)).toBe(false)
    expect(commitExperiment(repo, { description: 'noop', result: { metric: 1 } })).toBeNull()

    writeFileSync(join(repo, 'app.txt'), 'v2\n', 'utf8')
    expect(isDirty(repo)).toBe(true)
    const hash = commitExperiment(repo, { description: 'improve', result: { metric: 1 } })
    expect(hash).toMatch(/^[0-9a-f]{7}$/)
    expect(isDirty(repo)).toBe(false)
  })

  it('rolls back tracked and untracked edits while keeping .auto/ and dashboard', () => {
    const repo = initRepo()
    mkdirSync(join(repo, '.auto'), { recursive: true })
    writeFileSync(join(repo, '.auto', 'log.jsonl'), 'keep-me\n', 'utf8')
    writeFileSync(join(repo, 'autoresearch-dashboard.html'), '<html>ok</html>', 'utf8')
    writeFileSync(join(repo, 'app.txt'), 'broken\n', 'utf8')
    writeFileSync(join(repo, 'scratch.tmp'), 'remove-me\n', 'utf8')
    execFileSync('git', ['add', 'app.txt'], { cwd: repo, stdio: 'ignore' })

    rollbackWorkingTree(repo)
    expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('v1\n')
    expect(existsSync(join(repo, 'scratch.tmp'))).toBe(false)
    expect(readFileSync(join(repo, '.auto', 'log.jsonl'), 'utf8')).toBe('keep-me\n')
    expect(existsSync(join(repo, 'autoresearch-dashboard.html'))).toBe(true)
  })
})
