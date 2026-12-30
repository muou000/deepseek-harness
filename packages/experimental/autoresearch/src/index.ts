/**
 * Native Cordis plugin for autonomous metric-driven experiment loops (`@muou000/dsh-autoresearch`).
 * @module @muou000/dsh-autoresearch
 */

import type { Context } from '@deepseek-ai/cordis'
import { registerAutoresearchCommand } from './commands.ts'
import { registerAutoresearchAgentHooks, registerAutoresearchToolGuards } from './guards.ts'
import { AutoresearchService, Config } from './service.ts'
import type { InitExperimentInput, LogExperimentInput, ResolvedConfig, RunExperimentInput } from './service.ts'
import { registerAutoresearchSkills } from './skills.ts'
import { registerAutoresearchTools } from './tools.ts'

export const name = 'autoresearch'
export const inject = ['workingDirectory']

export { Config, AutoresearchService }
export type { AutoresearchResolvedConfig } from './service.ts'
export type { InitExperimentInput, LogExperimentInput, ResolvedConfig, RunExperimentInput }
export { AutoresearchError, type AutoresearchErrorCode } from './error.ts'
export type { AutoPaths } from './paths.ts'
export type { RebuildStateOptions } from './ledger.ts'
export type { LedgerRow, LedgerViolation } from './validate.ts'
export type { GitWorktreeEntry } from './worktree.ts'
export type * from './types.ts'

/**
 * Mount the `autoresearch` service and attach native tools, guards, commands,
 * skills, and agent lifecycle hooks as their owning services become available.
 * @param ctx - Cordis plugin context.
 * @param config - validated plugin configuration.
 */
export function apply(ctx: Context, config: Config = {}): void {
  // Instantiate synchronously so `ctx.autoresearch` and its child injections
  // are ready before `await ctx.plugin(autoresearch)` resolves.
  new AutoresearchService(ctx, config)

  ctx.inject(['tools'], (toolCtx) => {
    registerAutoresearchTools(toolCtx)
    registerAutoresearchToolGuards(toolCtx)
  })

  ctx.inject(['commands'], (cmdCtx) => {
    registerAutoresearchCommand(cmdCtx)
  })

  ctx.inject(['skills'], (skillCtx) => {
    registerAutoresearchSkills(skillCtx)
  })

  ctx.inject(['agents'], (agentCtx) => {
    registerAutoresearchAgentHooks(agentCtx)
  })
}
