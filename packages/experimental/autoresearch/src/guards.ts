/**
 * Protect active benchmarks and optionally continue a turn that made measurable progress.
 * @module @muou000/dsh-autoresearch/guards
 */

import { existsSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { PreToolDecision, ToolExecution, ToolGuardDenial } from '@deepseek-ai/dsh-tools'
import { stopReason } from './experiment.ts'
import { autoPaths, isFrozenBenchmarkPath } from './paths.ts'

const GATED_EXPERIMENT_TOOLS = new Set([
  'run_experiment',
  'log_experiment',
  'export_dashboard',
  'clear_experiments',
  'finalize_experiments',
])

const PATCH_PATH_RE = /^\*\*\* (?:Add File|Update File|Move to|Delete File):\s*(.+)$/gm

function extractTargetPaths(exec: ToolExecution): string[] {
  const args = exec.arguments
  if (typeof args !== 'object' || args === null) return []
  const record = args as Record<string, unknown>
  if (exec.name === 'write' || exec.name === 'edit') {
    return typeof record.file_path === 'string' ? [record.file_path] : []
  }
  if (exec.name === 'str_replace_editor') {
    if (record.command === 'view') return []
    return typeof record.path === 'string' ? [record.path] : []
  }
  if (exec.name === 'apply_patch') {
    const input = typeof record.input === 'string' ? record.input : ''
    const targets: string[] = []
    for (const match of input.matchAll(PATCH_PATH_RE)) {
      const target = match[1]?.trim()
      if (target) targets.push(target)
    }
    return targets
  }
  return []
}

/**
 * Install the monotonic frozen-file write guard and strict session tool gate.
 * @param ctx - plugin context providing `tools` and `autoresearch`.
 */
export function registerAutoresearchToolGuards(ctx: Context): void {
  // Monotonic final denial: writes to `.auto/measure.*` or `.auto/checks.*`
  // cannot be bypassed by reordering pre-execute listeners.
  ctx.tools.guard((exec: ToolExecution): ToolGuardDenial | undefined => {
    if (exec.agent === undefined) return undefined
    const targets = extractTargetPaths(exec)
    if (targets.length === 0) return undefined
    const projectCwd = ctx.autoresearch.resolveProjectDir(exec.agent)
    const workCwd = ctx.autoresearch.resolveWorkDir(projectCwd)
    for (const target of targets) {
      const path = relative(workCwd, resolve(projectCwd, target)).replaceAll('\\', '/')
      const key = process.platform === 'win32' ? path.toLowerCase() : path
      if (!key.startsWith('.auto/') || !existsSync(autoPaths(workCwd).log)) continue
      const state = ctx.autoresearch.getState(projectCwd)
      if (!state.config?.benchmark || stopReason(state, state.maxIterations ?? ctx.autoresearch.resolvedConfig.maxIterations)) continue
      const helper = Object.keys(state.config.benchmark).some(file => (process.platform === 'win32' ? file.toLowerCase() : file) === key)
      if (helper || isFrozenBenchmarkPath(workCwd, key) !== null) {
        return {
          reason: `[autoresearch] ${path} is frozen. Finish the current segment before preparing another benchmark.`,
          info: { name: 'AutoresearchError', code: 'AUTORESEARCH_BENCHMARK_LOCKED' },
        }
      }
    }
    return undefined
  })

  // Strict session tool gate (not an approximation like PermissionRequest).
  ctx.on('tools/pre-execute', async (exec, next): Promise<PreToolDecision> => {
    if (exec.agent === undefined) return next()
    const isGated = GATED_EXPERIMENT_TOOLS.has(exec.name)
    const isInit = exec.name === 'init_experiment'
    if (!isGated && !isInit) return next()

    const projectCwd = ctx.autoresearch.resolveProjectDir(exec.agent)
    const workCwd = ctx.autoresearch.resolveWorkDir(projectCwd)
    const paths = autoPaths(workCwd)
    const hasLog = existsSync(paths.log)

    if (isGated && !hasLog) {
      return {
        kind: 'deny',
        reason: `[autoresearch] 当前工作区没有实验会话（.auto/log.jsonl 不存在），${exec.name} 已被拦截。请先通过 /autoresearch 建立会话。`,
        info: { name: 'AutoresearchError', code: 'AUTORESEARCH_NO_SESSION' },
      }
    }
    if (isInit && !hasLog && !existsSync(paths.prompt) && !existsSync(paths.root) && !ctx.autoresearch.isSessionArmed(exec.agent.id)) {
      return {
        kind: 'deny',
        reason: '[autoresearch] 尚未初始化实验会话（无 .auto/ 目录或 /autoresearch 激活）。请先运行 /autoresearch <goal> 或创建 .auto/prompt.md。',
        info: { name: 'AutoresearchError', code: 'AUTORESEARCH_NO_SESSION' },
      }
    }
    return next()
  })
}

/**
 * Opt-in fallback for a turn that logged a new decision but stopped early.
 * @param ctx - Agent lifecycle and experiment service context.
 */
export function registerAutoresearchAgentHooks(ctx: Context): void {
  const cfg = ctx.autoresearch.resolvedConfig
  if (!cfg.autoContinue || cfg.maxAutoContinuations === 0) return
  const turns = new WeakMap<Agent, { turn: number; used: number; progressed: boolean }>()
  ctx.on('agent/pre-step', ({ agent, messages, turn }, next) => {
    const current = turns.get(agent)
    if (current?.turn !== turn) {
      turns.set(agent, { turn, used: 0, progressed: false })
    } else if (messages.some(m => m.source.kind === 'user')) {
      current.progressed = false
    }
    return next()
  })
  ctx.on('tools/result', (exec, result) => {
    if (exec.name !== 'log_experiment' || !exec.agent || result.isError) return
    const current = turns.get(exec.agent)
    if (current) current.progressed = true
  })
  ctx.on('agent/turn-stopping', ({ agent, turn, signal }) => {
    const current = turns.get(agent)
    if (!current?.progressed || current.turn !== turn || current.used >= cfg.maxAutoContinuations || signal.aborted) return
    current.progressed = false
    const cwd = ctx.autoresearch.resolveProjectDir(agent)
    if (ctx.autoresearch.isOff(cwd)) return
    const state = ctx.autoresearch.getState(cwd)
    if (state.lastRun?.agentSessionId !== agent.id || stopReason(state, state.maxIterations ?? cfg.maxIterations)) return
    current.used += 1
    agent.steer(createUserMessage({
      content: [{ type: 'text', text: 'Continue only if another focused experiment is worthwhile. Otherwise summarize and stop.' }],
      source: { kind: 'autoresearch' },
    }))
  })
}
