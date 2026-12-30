import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { finalizeExperiments } from '../src/finalize.ts'
import { currentBranch, git } from '../src/git.ts'

const dirs: string[] = []
function initFeatureRepo(): { repo: string; c1: string; c2: string } {
  const repo = mkdtempSync(join(tmpdir(), 'dsh-ar-finalize-'))
  dirs.push(repo)
  execFileSync('git', ['init', '-b', 'main'], { cwd: repo, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: repo, stdio: 'ignore' })
  writeFileSync(join(repo, 'a.txt'), 'a0\n', 'utf8')
  writeFileSync(join(repo, 'b.txt'), 'b0\n', 'utf8')
  execFileSync('git', ['add', '.'], { cwd: repo, stdio: 'ignore' })
  execFileSync('git', ['commit', '-m', 'base'], { cwd: repo, stdio: 'ignore' })

  execFileSync('git', ['checkout', '-b', 'exp-demo'], { cwd: repo, stdio: 'ignore' })
  writeFileSync(join(repo, 'a.txt'), 'a1\n', 'utf8')
  execFileSync('git', ['add', 'a.txt'], { cwd: repo, stdio: 'ignore' })
  execFileSync('git', ['commit', '-m', 'experiment: a'], { cwd: repo, stdio: 'ignore' })
  const c1 = git(repo, ['rev-parse', 'HEAD'])

  writeFileSync(join(repo, 'b.txt'), 'b1\n', 'utf8')
  execFileSync('git', ['add', 'b.txt'], { cwd: repo, stdio: 'ignore' })
  execFileSync('git', ['commit', '-m', 'experiment: b'], { cwd: repo, stdio: 'ignore' })
  const c2 = git(repo, ['rev-parse', 'HEAD'])
  return { repo, c1, c2 }
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('finalizeExperiments (pure Node/TS)', () => {
  it('splits kept commits into clean non-overlapping topic branches', () => {
    const { repo, c1, c2 } = initFeatureRepo()
    const result = finalizeExperiments(repo, {
      base: 'main',
      goal: 'demo',
      groups: [
        { title: 'perf: a', last_commit: c1, slug: 'a' },
        { title: 'perf: b', body: 'details', last_commit: c2, slug: 'b' },
      ],
    })
    expect(result.ok).toBe(true)
    expect(result.branches).toEqual(['autoresearch/demo/01-a', 'autoresearch/demo/02-b'])
    expect(currentBranch(repo)).toBe('exp-demo')
    expect(git(repo, ['diff', '--name-only', 'main', 'autoresearch/demo/01-a'])).toBe('a.txt')
    expect(git(repo, ['diff', '--name-only', 'main', 'autoresearch/demo/02-b'])).toBe('b.txt')
  }, 20_000)

  it('rejects overlapping files and empty groups', () => {
    const { repo, c1 } = initFeatureRepo()
    writeFileSync(join(repo, 'a.txt'), 'a2\n', 'utf8')
    execFileSync('git', ['add', 'a.txt'], { cwd: repo, stdio: 'ignore' })
    execFileSync('git', ['commit', '-m', 'experiment: a2'], { cwd: repo, stdio: 'ignore' })
    const c3 = git(repo, ['rev-parse', 'HEAD'])

    expect(() => finalizeExperiments(repo, {
      base: 'main',
      goal: 'demo',
      groups: [
        { title: 'g1', last_commit: c1, slug: 'g1' },
        { title: 'g2', last_commit: c3, slug: 'g2' },
      ],
    })).toThrow(/multiple groups/)
    expect(() => finalizeExperiments(repo, { base: 'main', goal: 'demo', groups: [] })).toThrow(/at least one group/)
  }, 20_000)

  it('rolls back created branches on branch-name collision', () => {
    const { repo, c1, c2 } = initFeatureRepo()
    execFileSync('git', ['branch', 'autoresearch/demo/02-b', 'main'], { cwd: repo, stdio: 'ignore' })
    expect(() => finalizeExperiments(repo, {
      base: 'main',
      goal: 'demo',
      groups: [
        { title: 'g1', last_commit: c1, slug: 'a' },
        { title: 'g2', last_commit: c2, slug: 'b' },
      ],
    })).toThrow(/already exists/)
    expect(currentBranch(repo)).toBe('exp-demo')
    expect(git(repo, ['branch', '--list', 'autoresearch/demo/01-a'])).toBe('')
  }, 20_000)
})
