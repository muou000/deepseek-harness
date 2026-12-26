import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { commitExperiment, currentBranch, isDirty, isGitRepo, rollbackWorkingTree } from '../src/git.ts'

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
