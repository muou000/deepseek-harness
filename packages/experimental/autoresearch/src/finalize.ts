/**
 * Cross-platform pure Node/TS implementation of experiment branch finalization.
 * Splits kept commits on the active feature branch into non-overlapping topic
 * branches (`autoresearch/<goal>/NN-<slug>`) with union verification and full rollback.
 * @module @muou000/dsh-autoresearch/finalize
 */

import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { AutoresearchError } from './error.ts'
import { currentBranch, git } from './git.ts'
import type { FinalizeGroupsSpec, FinalizeResult } from './types.ts'

interface DiffEntry {
  readonly status: string
  readonly path: string
}

function isSessionFile(filePath: string): boolean {
  const norm = filePath.replaceAll('\\', '/')
  return norm.startsWith('.auto/')
    || norm.includes('/.auto/')
    || norm === 'autoresearch-dashboard.html'
    || norm.endsWith('/autoresearch-dashboard.html')
}

function diffNameStatus(cwd: string, fromRef: string, toRef: string): DiffEntry[] {
  const raw = execFileSync('git', ['diff', '--name-status', '-z', '--no-renames', fromRef, toRef], {
    cwd,
    encoding: 'utf8',
  })
  const tokens = raw.split('\0').filter(t => t.length > 0)
  const entries: DiffEntry[] = []
  for (let i = 0; i + 1 < tokens.length; i += 2) {
    const status = tokens[i]
    const filePath = tokens[i + 1]
    if (status === undefined || filePath === undefined) break
    if (isSessionFile(filePath)) continue
    entries.push({ status, path: filePath })
  }
  return entries
}

function diffNameOnly(cwd: string, fromRef: string, toRef: string): string[] {
  const raw = execFileSync('git', ['diff', '--name-only', '-z', fromRef, toRef], {
    cwd,
    encoding: 'utf8',
  })
  return raw
    .split('\0')
    .filter(p => p.length > 0 && !isSessionFile(p))
}

function branchExists(cwd: string, name: string): boolean {
  try {
    execFileSync('git', ['rev-parse', '--verify', `refs/heads/${name}`], { cwd, stdio: 'ignore' })
    return true
  } catch (_missingRef) {
    return false
  }
}

function hasStagedChanges(cwd: string): boolean {
  try {
    execFileSync('git', ['diff', '--cached', '--quiet'], { cwd, stdio: 'ignore' })
    return false
  } catch (_hasDiff) {
    return true
  }
}

function formatError(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/**
 * Split kept experiment commits into clean, non-overlapping topic branches.
 * On any failure (validation, branch collision, Git error, or union mismatch),
 * checks out the original branch and deletes every branch created during the call.
 * @param projectCwd - Git repository root (effective research directory).
 * @param spec - target base branch, goal slug, and ordered commit groups.
 * @returns created branch names and base metadata.
 * @throws {AutoresearchError} with code `AUTORESEARCH_FINALIZE_FAILED` on any violation.
 */
export function finalizeExperiments(projectCwd: string, spec: FinalizeGroupsSpec): FinalizeResult {
  const origBranch = currentBranch(projectCwd)
  if (!origBranch || origBranch === 'HEAD') {
    throw new AutoresearchError(
      'must be on a feature branch (not detached HEAD) to finalize experiments',
      'AUTORESEARCH_FINALIZE_FAILED',
    )
  }

  const base = spec.base?.trim() || 'main'
  const goal = spec.goal?.trim() || 'experiment'
  if (!Array.isArray(spec.groups) || spec.groups.length === 0) {
    throw new AutoresearchError('at least one group is required to finalize experiments', 'AUTORESEARCH_FINALIZE_FAILED')
  }

  let mergeBase: string
  try {
    mergeBase = git(projectCwd, ['merge-base', base, 'HEAD'])
  } catch (err: unknown) {
    throw new AutoresearchError(
      `failed to resolve merge-base between "${base}" and HEAD: ${formatError(err)}`,
      'AUTORESEARCH_FINALIZE_FAILED',
      { cause: err },
    )
  }

  const allFiles = new Set<string>()
  const prepared: Array<{
    name: string
    title: string
    body: string
    lastCommit: string
    entries: DiffEntry[]
  }> = []

  let prev = mergeBase
  for (let i = 0; i < spec.groups.length; i++) {
    const group = spec.groups[i]
    if (!group || !group.last_commit?.trim()) {
      throw new AutoresearchError(`group ${i} is missing last_commit`, 'AUTORESEARCH_FINALIZE_FAILED')
    }
    const lastCommit = group.last_commit.trim()
    const slug = group.slug?.trim() || String(i)
    const title = group.title?.trim() || 'experiment'
    const body = group.body ?? ''
    const branchName = `autoresearch/${goal}/${String(i + 1).padStart(2, '0')}-${slug}`

    let entries: DiffEntry[]
    try {
      entries = diffNameStatus(projectCwd, prev, lastCommit)
    } catch (err: unknown) {
      throw new AutoresearchError(
        `failed to diff group ${i} (${prev}..${lastCommit}): ${formatError(err)}`,
        'AUTORESEARCH_FINALIZE_FAILED',
        { cause: err },
      )
    }
    if (entries.length === 0) {
      throw new AutoresearchError(`group ${i} has no non-session files`, 'AUTORESEARCH_FINALIZE_FAILED')
    }
    for (const entry of entries) {
      if (allFiles.has(entry.path)) {
        throw new AutoresearchError(
          `file '${entry.path}' appears in multiple groups (merge groups or re-split)`,
          'AUTORESEARCH_FINALIZE_FAILED',
        )
      }
      allFiles.add(entry.path)
    }
    prepared.push({ name: branchName, title, body, lastCommit, entries })
    prev = lastCommit
  }

  const origChanges = [...new Set(diffNameOnly(projectCwd, mergeBase, 'HEAD'))].sort()
  const created: string[] = []

  const rollback = (): void => {
    try {
      execFileSync('git', ['checkout', '-q', '-f', origBranch], { cwd: projectCwd, stdio: 'ignore' })
    } catch (_restoreFailed) {
      // Best-effort cleanup; original error is rethrown to the caller.
    }
    for (const br of created) {
      try {
        execFileSync('git', ['branch', '-D', br], { cwd: projectCwd, stdio: 'ignore' })
      } catch (_deleteFailed) {
        // Best-effort cleanup; continue deleting remaining created branches.
      }
    }
  }

  try {
    for (const group of prepared) {
      if (branchExists(projectCwd, group.name)) {
        throw new AutoresearchError(`branch ${group.name} already exists`, 'AUTORESEARCH_FINALIZE_FAILED')
      }
      execFileSync('git', ['checkout', '-q', '--detach', mergeBase], { cwd: projectCwd, stdio: 'ignore' })
      execFileSync('git', ['checkout', '-q', '-b', group.name], { cwd: projectCwd, stdio: 'ignore' })
      created.push(group.name)

      for (const entry of group.entries) {
        if (entry.status === 'D') {
          execFileSync('git', ['rm', '-q', '--ignore-unmatch', '--', entry.path], {
            cwd: projectCwd,
            stdio: 'ignore',
          })
        } else {
          execFileSync('git', ['checkout', '-q', group.lastCommit, '--', entry.path], {
            cwd: projectCwd,
            stdio: 'ignore',
          })
        }
      }

      if (hasStagedChanges(projectCwd)) {
        const commitArgs = group.body
          ? ['commit', '-q', '-m', group.title, '-m', group.body]
          : ['commit', '-q', '-m', group.title]
        execFileSync('git', commitArgs, { cwd: projectCwd, stdio: 'ignore' })
      }
    }

    const unionSet = new Set<string>()
    for (const br of created) {
      for (const fp of diffNameOnly(projectCwd, mergeBase, br)) unionSet.add(fp)
    }
    const unionSorted = [...unionSet].sort()
    const matches = unionSorted.length === origChanges.length
      && unionSorted.every((val, idx) => val === origChanges[idx])
    if (!matches) {
      throw new AutoresearchError(
        `union of group branches [${unionSorted.join(', ')}] does not match original changes [${origChanges.join(', ')}]`,
        'AUTORESEARCH_FINALIZE_FAILED',
      )
    }

    execFileSync('git', ['checkout', '-q', origBranch], { cwd: projectCwd, stdio: 'ignore' })
    return {
      ok: true,
      branches: created,
      base,
      goal,
      originalBranch: origBranch,
      mergeBase,
    }
  } catch (err: unknown) {
    rollback()
    if (err instanceof AutoresearchError) throw err
    throw new AutoresearchError(
      `finalize failed and rolled back: ${formatError(err)}`,
      'AUTORESEARCH_FINALIZE_FAILED',
      { cause: err },
    )
  }
}

/**
 * Load a `groups.json` specification file and run {@link finalizeExperiments}.
 * @param projectCwd - Git repository root (effective research directory).
 * @param groupsJsonPath - absolute or project-relative path to `groups.json`.
 * @returns created branch names and base metadata.
 */
export function finalizeFromFile(projectCwd: string, groupsJsonPath: string): FinalizeResult {
  const fullPath = resolve(projectCwd, groupsJsonPath)
  let spec: FinalizeGroupsSpec
  try {
    spec = JSON.parse(readFileSync(fullPath, 'utf8')) as FinalizeGroupsSpec
  } catch (err: unknown) {
    throw new AutoresearchError(
      `failed to read groups JSON at "${fullPath}": ${formatError(err)}`,
      'AUTORESEARCH_FINALIZE_FAILED',
      { cause: err },
    )
  }
  return finalizeExperiments(projectCwd, spec)
}
