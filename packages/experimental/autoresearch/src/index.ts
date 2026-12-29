/**
 * Native Cordis plugin for autonomous metric-driven experiment loops (`@muou000/dsh-autoresearch`).
 * @module @muou000/dsh-autoresearch
 */

import type { Context } from '@deepseek-ai/cordis'
import { registerAutoresearchCommand } from './commands.ts'
import { registerAutoresearchAgentHooks, registerAutoresearchToolGuards } from './guards.ts'
import { AutoresearchService, Config, resolveConfig } from './service.ts'
import type { InitExperimentInput, LogExperimentInput, ResolvedConfig, RunExperimentInput } from './service.ts'
import { registerAutoresearchSkills } from './skills.ts'
import { AUTORESEARCH_TOOL_NAMES, registerAutoresearchTools } from './tools.ts'

export const name = 'autoresearch'
export const inject = ['workingDirectory']

export { Config, resolveConfig, AutoresearchService, AUTORESEARCH_TOOL_NAMES }
export type { AutoresearchResolvedConfig } from './service.ts'
export type { InitExperimentInput, LogExperimentInput, ResolvedConfig, RunExperimentInput }
export { AutoresearchError, type AutoresearchErrorCode } from './error.ts'
export {
  AUTO_DIR,
  BENCHMARK_SCRIPT_NAMES,
  CHECKS_SCRIPT_NAMES,
  CONFIG_FILE,
  DASHBOARD_FILE,
  HOOK_EXTENSIONS,
  IDEAS_FILE,
  LOG_FILE,
  PROMPT_FILE,
  autoPaths,
  findChecksScript,
  findIterationHook,
  findMeasureScript,
  isFrozenBenchmarkPath,
  resolveWorkCwd,
  type AutoPaths,
} from './paths.ts'
export {
  METRIC_RE,
  computeConfidence,
  detectDoomLoop,
  detectPlateau,
  directionLabel,
  hypothesesSimilar,
  isBetter,
  isStopReached,
  median,
  normalizeHypothesis,
  parseMetricLines,
  unwrapMeasureCommand,
} from './experiment.ts'
export {
  appendLedgerEntry,
  confidenceForSegment,
  deltaFor,
  ensureAutoDir,
  patchSessionConfig,
  readLedger,
  readSessionConfig,
  rebuildState,
  writeDashboard,
  type RebuildStateOptions,
} from './ledger.ts'
export { validateLedger, type LedgerRow, type LedgerViolation } from './validate.ts'
export {
  commitExperiment,
  createInPlaceGitIsolation,
  currentBranch,
  git,
  isDirty,
  isGitRepo,
  rollbackWorkingTree,
  shortHash,
} from './git.ts'
export {
  assertInLinkedWorktree,
  createNativeWorktree,
  createWorktreeGitIsolation,
  findPoolWorktree,
  formatWorktreeRef,
  generateWorktreeName,
  inspectWorktree,
  isLinkedWorktree,
  listWorktrees,
  normalizeCanonicalPath,
  sameCanonicalPath,
  syncAutoScaffold,
  validateRelativePoolDirectory,
  validateWorktreeName,
  type GitWorktreeEntry,
} from './worktree.ts'
export { finalizeExperiments, finalizeFromFile } from './finalize.ts'
export {
  checkBenchmarkDrift,
  createShellScriptEvaluator,
  currentBenchmarkHashes,
  resolveBashExecutable,
  runAfterHook,
  runBeforeHook,
  runCommand,
  runScript,
  scriptInvocation,
  truncateTail,
} from './runner.ts'
export { escapeHtml } from './html.ts'
export { renderDashboard, renderLiveDashboard } from './dashboard.ts'
export { DashboardServerManager } from './dashboard-server.ts'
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
