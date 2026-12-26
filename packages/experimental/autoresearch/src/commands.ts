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
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { AutoresearchError } from './error.ts'
import { autoPaths } from './paths.ts'

const DEFINITION_ID = brandString<CommandDefinitionId>('@muou000/dsh-autoresearch')

function renderStatus(ctx: Context, projectCwd: string): string {
  const workCwd = ctx.autoresearch.resolveWorkDir(projectCwd)
  const off = ctx.autoresearch.isOff(projectCwd)
  const state = ctx.autoresearch.getState(projectCwd)
  const maxIter = state.maxIterations ?? ctx.autoresearch.resolvedConfig.maxIterations
  const lines = [
    `Autoresearch status (${off ? 'paused' : 'active'})`,
    `Research dir: ${workCwd}`,
  ]
  if (!state.config) {
    lines.push('No active experiment segment (.auto/log.jsonl).')
    lines.push('Start with: /autoresearch <goal>')
    return lines.join('\n')
  }
  const kept = state.runs.filter(r => r.status === 'keep').length
  lines.push(`Segment ${state.segment}: ${state.config.name}`)
  lines.push(`Metric: ${state.config.metricName} (${state.config.direction})`)
  lines.push(`Runs: ${state.runs.length}/${maxIter} (kept: ${kept})`)
  lines.push(`Baseline: ${state.baseline ?? '—'} | Best: ${state.best ?? '—'}`)
  if (state.confidence) {
    lines.push(`Confidence: ${state.confidence.level} (${state.confidence.confidence.toFixed(2)})`)
  }
  if (state.plateau) lines.push('Plateau: detected (<1% improvement over trailing window)')
  const dash = ctx.autoresearch.dashboards.info(workCwd)
  if (dash) lines.push(`Live dashboard: ${dash.url}`)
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
    if (sub === 'off') {
      ctx.autoresearch.setOff(projectCwd, true)
      return {
        kind: 'success',
        text: 'Autoresearch auto-resume and loop continuation paused (autoresearchOff: true). Resume anytime with /autoresearch or /autoresearch on.',
      }
    }
    if (sub === 'on') {
      ctx.autoresearch.setOff(projectCwd, false)
      return {
        kind: 'success',
        text: 'Autoresearch auto-resume and loop continuation enabled (autoresearchOff: false).',
      }
    }
    if (sub === 'export') {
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
    ctx.autoresearch.armSession(invocation.agent.id)
    if (ctx.autoresearch.isOff(projectCwd)) {
      ctx.autoresearch.setOff(projectCwd, false)
    }
    const paths = autoPaths(workCwd)
    const canResume = existsSync(paths.log) && existsSync(paths.prompt)
    const promptText = canResume
      ? [
        'Enter autoresearch mode and RESUME the active experiment session:',
        '1. Read `.auto/prompt.md` and the current ledger summary.',
        '2. Continue the loop: one focused change → `run_experiment` → `log_experiment` (`keep`/`discard`/`crash`/`checks_failed`).',
        '3. Respect frozen benchmark files (`.auto/measure.*`, `.auto/checks.*`).',
        raw ? `\nAdditional context: ${raw}` : '',
      ].filter(Boolean).join('\n')
      : [
        'Enter autoresearch mode and SET UP a new experiment session:',
        '1. Load the `autoresearch` skill for the setup protocol.',
        '2. Pick a mechanical metric (`METRIC name=value`), create frozen `.auto/measure.mjs` (or `.sh`/`.ps1`), optional `.auto/checks.*`, and write `.auto/prompt.md`.',
        '3. Call `init_experiment`, run a baseline pass, log it, and start iterating.',
        raw ? `\nGoal: ${raw}` : '',
      ].filter(Boolean).join('\n')

    invocation.agent.followup(createUserMessage({
      content: [{ type: 'text', text: promptText }],
      source: { kind: 'user' },
    }))
    return {
      kind: 'success',
      text: canResume
        ? 'Autoresearch session armed and resuming.'
        : 'Autoresearch session armed for setup.',
    }
  } catch (err: unknown) {
    if (err instanceof AutoresearchError) {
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
    description: 'Start, resume, inspect, pause, export, clear, or finalize an autoresearch experiment loop',
    input: { hint: '[<goal>|status|off|on|export|clear|finalize [<groups.json>]]' },
    handler: invocation => handleAutoresearchCommand(ctx, invocation),
  })
}
