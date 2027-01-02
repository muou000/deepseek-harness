/**
 * Human-facing `/autoresearch` slash command registered on `ctx.commands`.
 * Deterministic subcommands (`status`, `off`, `on`, `export`, `clear`, and
 * `finalize <groups.json>`) execute immediately without a model turn.
 * @module @muou000/dsh-autoresearch/commands
 */

import { existsSync } from 'node:fs'
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { CommandDefinitionId, CommandInvocation, CommandResult } from '@deepseek-ai/dsh-commands'
import { createUserMessage, HarnessError } from '@deepseek-ai/dsh-llm'
import { renderDashboard } from './dashboard.ts'
import { iterationCount, stopReason } from './experiment.ts'
import { AutoresearchError } from './error.ts'
import { currentBranch } from './git.ts'
import { autoPaths } from './paths.ts'
import type { IsolationMode } from './types.ts'
import { archiveExperiment, inspectCheckout, inspectWorktree, listWorktrees } from './worktree.ts'

const DEFINITION_ID = brandString<CommandDefinitionId>('@muou000/dsh-autoresearch')

function renderStatus(
  ctx: Context,
  projectCwd: string,
  state = ctx.autoresearch.getState(projectCwd),
  checkout?: ReturnType<typeof inspectCheckout>,
): string {
  const workCwd = ctx.autoresearch.resolveWorkDir(projectCwd)
  const off = ctx.autoresearch.isOff(projectCwd)
  const maxIter = state.maxIterations ?? ctx.autoresearch.resolvedConfig.maxIterations
  if (!state.config) return 'No active experiment segment. Start with /autoresearch <goal>.'
  const reason = stopReason(state, maxIter)
  const status = off ? 'paused' : 'active'
  const effectiveIsolation = state.config.isolationMode ?? ctx.autoresearch.resolveIsolationMode(projectCwd)
  const wtInfo = checkout === undefined ? inspectCheckout(workCwd) : checkout
  const backend = ctx.autoresearch.hasWorktreeRuntime() ? 'dsh-worktree' : 'git-worktree fallback'
  const lines = [
    `Autoresearch status (${reason ? 'stopped' : status})`,
    `Research dir: ${workCwd}`,
    `Isolation: ${effectiveIsolation}`,
    `Worktree backend: ${backend}`,
  ]
  if (wtInfo !== null) {
    lines.push(`Worktree: ${wtInfo.isLinkedWorktree ? `linked (${wtInfo.path})` : `main checkout (${wtInfo.path})`}`)
    lines.push(`Branch: ${currentBranch(workCwd) || 'detached'}`)
    lines.push(`Repository root: ${wtInfo.repositoryRoot}`)
  }
  const kept = state.runs.filter(r => r.status === 'keep').length
  lines.push(`Segment ${state.segment}: ${state.config.name}`)
  lines.push(`Metric: ${state.config.metricName} (${state.config.direction})`)
  lines.push(`Attempts: ${iterationCount(state.runs)}/${maxIter} (kept: ${kept}, records: ${state.runs.length})`)
  lines.push(`Baseline: ${state.baseline ?? '—'} | Best: ${state.best ?? state.baseline ?? '—'}`)
  if (state.config.target !== undefined) lines.push(`Target: ${state.config.target}`)
  if (reason) lines.push(`Stopped: ${reason}`)
  const dash = ctx.autoresearch.dashboards.info(workCwd)
  if (dash) lines.push(`Live dashboard: ${dash.url}`)
  return lines.join('\n')
}

function renderWorktreeStatus(ctx: Context, projectCwd: string): string {
  const workCwd = ctx.autoresearch.resolveWorkDir(projectCwd)
  const wtInfo = inspectWorktree(workCwd)
  const backend = ctx.autoresearch.hasWorktreeRuntime() ? 'dsh-worktree' : 'git-worktree fallback'
  if (wtInfo === null) {
    return `Not a Git repository: ${workCwd}\nWorktree backend: ${backend}`
  }
  const lines = [
    'Worktree status',
    `Checkout: ${wtInfo.isLinkedWorktree ? 'linked worktree' : 'main checkout'}`,
    `Path: ${wtInfo.path}`,
    `Branch: ${wtInfo.branch || 'detached'}`,
    `Repository root: ${wtInfo.repositoryRoot}`,
    `Backend: ${backend}`,
  ]
  const registered = listWorktrees(wtInfo.repositoryRoot)
  if (registered.length > 0) {
    lines.push('Registered worktrees:')
    for (const entry of registered) {
      const marker = entry.path === wtInfo.path ? '*' : '-'
      let label = entry.bare ? '[bare]' : '[detached]'
      if (entry.branch) label = `[${entry.branch}]`
      lines.push(`  ${marker} ${entry.path} ${label}`)
    }
  }
  return lines.join('\n')
}

async function handleAutoresearchCommand(ctx: Context, invocation: CommandInvocation): Promise<CommandResult> {
  const raw = invocation.rawInput.trim()
  const parts = raw.length > 0 ? raw.split(/\s+/) : []
  const sub = parts[0]?.toLowerCase() ?? ''
  const rest = raw.slice(sub.length).trim()
  const projectCwd = ctx.autoresearch.resolveProjectDir(invocation.agent)
  const workCwd = ctx.autoresearch.resolveWorkDir(projectCwd)

  try {
    if (sub === 'status') {
      return { kind: 'success', text: renderStatus(ctx, projectCwd) }
    }
    if (sub === 'worktree') {
      const wtParts = rest.length > 0 ? rest.split(/\s+/) : []
      const wtAction = wtParts[0]?.toLowerCase() ?? ''
      if (wtAction === 'status') {
        return { kind: 'success', text: renderWorktreeStatus(ctx, projectCwd) }
      }
      if (wtAction === 'exit') {
        const left = await ctx.autoresearch.exitWorktree(invocation.agent)
        return {
          kind: 'success',
          text: `Exited worktree (${left.backend}):\n  Left: ${left.path}${left.branch ? ` [${left.branch}]` : ''}\n  Returned to: ${left.repositoryRoot}`,
        }
      }
      const targetName = rest.length > 0 ? rest : undefined
      const wt = await ctx.autoresearch.ensureWorktree(invocation.agent, {
        ...targetName !== undefined ? { name: targetName } : {},
      })
      const synced = wt.syncedFiles.length > 0
        ? `\n  Synced .auto/: ${wt.syncedFiles.join(', ')}`
        : ''
      return {
        kind: 'success',
        text: `${wt.created ? 'Created' : 'Using'} linked worktree (${wt.backend}):\n  Path: ${wt.path}\n  Branch: ${wt.branch || 'detached'}\n  Repository root: ${wt.repositoryRoot}${synced}`,
      }
    }
    if (sub === 'off') {
      ctx.autoresearch.setOff(projectCwd, true)
      return {
        kind: 'success',
        text: 'Automatic continuation paused. Use /autoresearch to explicitly resume.',
      }
    }
    if (sub === 'on') {
      ctx.autoresearch.setOff(projectCwd, false)
      return {
        kind: 'success',
        text: 'Pause cleared. Use /autoresearch to explicitly resume.',
      }
    }
    if (sub === 'export') {
      if (rest === '--archive') {
        const { file, ledger } = archiveExperiment(workCwd, renderDashboard(ctx.autoresearch.getState(projectCwd)))
        return { kind: 'success', text: `Static file: ${file}\nLedger: ${ledger}` }
      }
      if (rest) return { kind: 'error', text: 'Usage: /autoresearch export [--archive]' }
      const exported = await ctx.autoresearch.exportDashboard(projectCwd)
      return {
        kind: 'success',
        text: `Dashboard exported.\nStatic file: ${exported.file}\nLive URL: ${exported.url}\nExperiments: ${exported.experiments}`,
      }
    }
    if (sub === 'clear') {
      const res = ctx.autoresearch.clearExperiments(projectCwd)
      return { kind: 'success', text: res.message }
    }
    if (sub === 'finalize' && rest.length > 0) {
      const finalized = ctx.autoresearch.finalizeFromFile(projectCwd, rest)
      return {
        kind: 'success',
        text: `Created ${finalized.branches.length} branch(es) from ${finalized.base}:\n${finalized.branches.map(b => `  - ${b}`).join('\n')}`,
      }
    }
    if (sub === 'finalize') {
      invocation.agent.followup(createUserMessage({
        content: [{
          type: 'text',
          text: 'Finalize the autoresearch session: inspect `.auto/log.jsonl`, group kept commits with non-overlapping changed files in order, then call `finalize_experiments` with `base`, `goal`, and `groups`. Report the created branches and overall metric improvement.',
        }],
        source: { kind: 'user' },
      }))
      return {
        kind: 'success',
        text: 'Queued finalization turn. The agent will group kept commits and call finalize_experiments.',
      }
    }

    // Default: start or resume autoresearch mode.
    let requestedMode: IsolationMode | undefined
    let requestedWorktreeName: string | undefined
    let goal = raw
    if (sub === '--in-place') {
      requestedMode = 'in-place'
      goal = rest
    } else if (sub === '--worktree') {
      requestedMode = 'worktree'
      if (parts[1] !== undefined && parts[1].length > 0) {
        requestedWorktreeName = parts[1]
        goal = rest.slice(parts[1].length).trim()
      } else {
        goal = ''
      }
    }

    let activeProjectCwd = projectCwd
    const hasLog = existsSync(autoPaths(workCwd).log)
    const effectiveMode = ctx.autoresearch.resolveIsolationMode(activeProjectCwd, requestedMode)
    let worktreeNote = ''

    let checkout: ReturnType<typeof inspectCheckout> | undefined
    if (requestedMode === 'worktree' || (!hasLog && effectiveMode === 'worktree')) {
      const wt = await ctx.autoresearch.ensureWorktree(invocation.agent, {
        name: requestedWorktreeName,
        hint: goal,
      }).catch((error: unknown) => {
        // A setup prompt can help initialize a project outside Git.
        if (error instanceof AutoresearchError && error.code === 'AUTORESEARCH_NOT_GIT_REPO') return null
        throw error
      })
      if (wt && (wt.backend !== 'existing' || requestedWorktreeName !== undefined)) {
        activeProjectCwd = ctx.autoresearch.resolveProjectDir(invocation.agent)
        const synced = wt.syncedFiles.length > 0 ? ` (synced: ${wt.syncedFiles.join(', ')})` : ''
        worktreeNote = `Worktree: ${wt.path} [${wt.branch || 'detached'}] (${wt.backend})${synced}`
      }
    } else if (hasLog && effectiveMode === 'worktree') {
      checkout = inspectCheckout(workCwd)
      if (checkout && !checkout.isLinkedWorktree) {
        worktreeNote = 'Note: resuming existing ledger in main checkout; run `/autoresearch worktree` to isolate future trials.'
      }
    }

    const state = ctx.autoresearch.getState(activeProjectCwd)
    const reason = stopReason(state, state.maxIterations ?? ctx.autoresearch.resolvedConfig.maxIterations)
    if (reason && !goal) {
      return { kind: 'success', text: `${renderStatus(ctx, activeProjectCwd, state, checkout)}\nUse /autoresearch <new goal> to start a new segment.` }
    }
    ctx.autoresearch.armSession(invocation.agent.id)
    if (ctx.autoresearch.isOff(activeProjectCwd)) ctx.autoresearch.setOff(activeProjectCwd, false)
    const canResume = Boolean(state.config?.benchmark && !reason)
    const isolation = requestedMode === 'in-place' ? ' with isolation_mode: "in-place"' : ''
    const steps = canResume
      ? [
        'Resume only if the goal and benchmark still match. Otherwise initialize a new segment.',
        renderStatus(ctx, activeProjectCwd, state, checkout),
        `Last decision: ${state.lastRun?.status ?? 'no baseline'}; ${state.lastRun?.asi?.next_action_hint?.slice(0, 180) ?? ''}`,
      ]
      : [
        'Prepare .auto/measure.* and optional checks.* on a clean checkout. Set target for bounded metrics.',
        `Call init_experiment${isolation}, measure the unchanged baseline and record it as noop.`,
      ]
    const promptText = [
      'Load the autoresearch skill. Use one focused change per attempt. Respect the agreed scope and stop conditions.',
      ...steps,
      'Run experiments in this turn. Stop when further gains are not worthwhile. Summarize once; export only on request.',
      worktreeNote,
      goal ? `Goal: ${goal}` : '',
    ].filter(Boolean).join('\n')

    invocation.agent.followup(createUserMessage({
      content: [{ type: 'text', text: promptText }],
      source: { kind: 'user' },
    }))
    const statusSuffix = worktreeNote ? `\n${worktreeNote}` : ''
    return {
      kind: 'success',
      text: `${canResume
        ? 'Autoresearch session armed and resuming.'
        : 'Autoresearch session armed for setup.'}${statusSuffix}`,
    }
  } catch (err: unknown) {
    if (err instanceof HarnessError) {
      return { kind: 'error', text: `${err.code}: ${err.message}` }
    }
    throw err
  }
}

/**
 * Register the `/autoresearch` slash command on `ctx.commands`.
 * @param ctx - plugin context providing `commands` and `autoresearch`.
 */
export function registerAutoresearchCommand(ctx: Context): void {
  ctx.commands.register({
    definitionId: DEFINITION_ID,
    name: 'autoresearch',
    description: 'Start, resume, inspect, manage worktrees, pause, export, clear, or finalize an autoresearch experiment loop',
    input: { hint: '[<goal>|--in-place <goal>|--worktree [<name>] <goal>|status|worktree [status|exit|<name>]|off|on|export [--archive]|clear|finalize [<groups.json>]]' },
    handler: invocation => handleAutoresearchCommand(ctx, invocation),
  })
}
