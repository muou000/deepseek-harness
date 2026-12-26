/**
 * Native DSH guardrails, memory injection, session-start hints, and loop continuation.
 * Replaces all five external ZCode hook scripts with typed Cordis extension points.
 * @module @muou000/dsh-autoresearch/guards
 */

import { existsSync } from 'node:fs'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { PreToolDecision, ToolExecution, ToolGuardDenial } from '@deepseek-ai/dsh-tools'
import {
  detectDoomLoop,
  directionLabel,
  hypothesesSimilar,
  isStopReached,
  normalizeHypothesis,
} from './experiment.ts'
import { autoPaths, isFrozenBenchmarkPath } from './paths.ts'
import type { SessionState, WorktreeInfo } from './types.ts'
import { formatWorktreeRef } from './worktree.ts'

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

function buildMemorySummary(state: SessionState, maxIterations: number, wtInfo: WorktreeInfo | null): string {
  const cfg = state.config
  const lines: string[] = [
    `[autoresearch 记忆] segment ${state.segment}（metric=${cfg?.metricName ?? '—'}，direction=${cfg?.direction ?? 'lower'}）`
    + `已跑 ${state.runs.length}/${maxIterations} 次，baseline=${state.baseline ?? '—'}，best=${state.best ?? '—'}。`,
  ]
  if (wtInfo?.isLinkedWorktree) {
    lines.push(`当前隔离工作树：${formatWorktreeRef(wtInfo.path, wtInfo.repositoryRoot)}（branch=${wtInfo.branch || 'detached'}）。`)
  }

  const tried: string[] = []
  const triedNorm: string[] = []
  for (const r of state.runs) {
    const label = directionLabel(r)
    const norm = normalizeHypothesis(label) ?? label
    if (triedNorm.some(t => hypothesesSimilar(t, norm))) continue
    triedNorm.push(norm)
    tried.push(label)
  }
  const triedList = tried.slice(-8)
  if (triedList.length > 0) {
    lines.push(`已尝试方向：${triedList.join('、')}（避免重复尝试）。`)
  }

  const kept = state.runs.filter(r => r.status === 'keep' && r.metric != null)
  const steps = kept.filter(r => r.metric !== state.baseline).slice(-6)
  if (steps.length > 0) {
    const traj = steps.map(r => `${r.metric}(${directionLabel(r).slice(0, 14)})`)
    lines.push(`best 轨迹：${state.baseline ?? '—'} → ${traj.join(' → ')}。`)
  }

  const discardItems: string[] = []
  for (const r of state.runs) {
    if (r.status !== 'discard' && r.status !== 'checks_failed') continue
    const raw = r.asi?.rollback
    if (typeof raw !== 'string' || raw.trim().length === 0) continue
    const trimmed = raw.trim()
    discardItems.push(`#${r.run} ${trimmed.length > 60 ? `${trimmed.slice(0, 60)}…` : trimmed}`)
  }
  const discardList = discardItems.slice(-8)
  if (discardList.length > 0) {
    lines.push(`弃用方向与理由：${discardList.join('；')}。`)
  }

  const recent = state.runs
    .slice(-3)
    .map((r) => {
      let line = `#${r.run} ${r.status} metric=${r.metric ?? '—'} ${r.description ?? ''}`
      if (r.asi && typeof r.asi === 'object') {
        const parts: string[] = []
        if (r.asi.hypothesis) parts.push(`hyp: ${r.asi.hypothesis}`)
        if (r.asi.next_action_hint) parts.push(`next: ${r.asi.next_action_hint}`)
        if (r.asi.rollback) parts.push(`rollback: ${r.asi.rollback}`)
        if (parts.length > 0) line += `\n    ${parts.join('\n    ')}`
      }
      return line
    })
    .join('\n')
  lines.push(`最近记录：\n${recent}`)

  const doom = detectDoomLoop(state.runs)
  if (doom !== null) {
    lines.push(
      doom.pattern === 'oscillate'
        ? '检测到 A→B→A→B 震荡尝试：请停止在两个方向上反复，换一个结构性不同的方向。'
        : '检测到连续重复尝试：请停止重复同一假设，换一个结构性不同的方向。',
    )
  }

  lines.push('如果你在运行 autoresearch 循环，请基于上述进度选择下一个假设并继续 run_experiment → log_experiment。')
  return lines.join('\n')
}

function buildContinuationPrompt(state: SessionState, maxIterations: number, wtInfo: WorktreeInfo | null): string {
  const dir = state.config?.direction ?? 'lower'
  const tail = state.runs
    .slice(-3)
    .map((r) => {
      let line = `#${r.run} ${r.status} metric=${r.metric ?? '—'} ${r.description ?? ''}`
      if (r.asi && typeof r.asi === 'object') {
        const parts: string[] = []
        if (r.asi.hypothesis) parts.push(`hyp: ${r.asi.hypothesis}`)
        if (r.asi.next_action_hint) parts.push(`next: ${r.asi.next_action_hint}`)
        if (r.asi.rollback) parts.push(`rollback: ${r.asi.rollback}`)
        if (parts.length > 0) line += `\n    ${parts.join('\n    ')}`
      }
      return line
    })
    .join('\n')

  const doom = detectDoomLoop(state.runs)
  const wtLine = wtInfo?.isLinkedWorktree
    ? `工作树：${formatWorktreeRef(wtInfo.path, wtInfo.repositoryRoot)}（branch=${wtInfo.branch || 'detached'}）\n`
    : ''
  return `[autoresearch] 实验循环未结束：segment ${state.segment} 已跑 ${state.runs.length}/${maxIterations} 次，`
    + `direction=${dir}，baseline=${state.baseline ?? '—'}，best=${state.best ?? '—'}。\n`
    + wtLine
    + `最近记录：\n${tail}\n`
    + (doom !== null ? '检测到重复/震荡尝试：请停止重复同一假设，换一个结构性不同的方向。\n' : '')
    + '请继续下一个假设：修改代码 → run_experiment → log_experiment（keep/discard）。'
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
      const frozen = isFrozenBenchmarkPath(workCwd, target)
      if (frozen !== null) {
        return {
          reason: `[autoresearch] ${frozen} is frozen: the benchmark metric must not change during the loop. Start a new segment with init_experiment if the metric truly needs to change.`,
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
 * Install SessionStart context, pre-step ledger memory injection, and bounded
 * same-session loop continuation.
 * @param ctx - plugin context providing `agents` and `autoresearch`.
 */
export function registerAutoresearchAgentHooks(ctx: Context): void {
  const autoContinuations = new WeakMap<Agent, number>()

  ctx.on('agent/created', ({ agent }) => {
    const projectCwd = ctx.autoresearch.resolveProjectDir(agent)
    if (ctx.autoresearch.isOff(projectCwd)) return undefined
    const workCwd = ctx.autoresearch.resolveWorkDir(projectCwd)
    if (!existsSync(autoPaths(workCwd).log)) return undefined
    agent.inject(createUserMessage({
      content: [{
        type: 'text',
        text: '本工作区存在 autoresearch 会话（.auto/log.jsonl）。可用 /autoresearch 继续循环，/autoresearch export 导出看板，/autoresearch off 暂停续跑，/autoresearch clear 重置账本。',
      }],
      source: { kind: 'autoresearch' },
    }))
    return undefined
  })

  ctx.on('agent/pre-step', async ({ agent, messages }, next): Promise<PreStepDecision> => {
    if (messages.some(msg => msg.source.kind === 'user')) {
      autoContinuations.set(agent, 0)
    }
    const downstream = await next()
    if (downstream.kind !== 'enter') return downstream
    const projectCwd = ctx.autoresearch.resolveProjectDir(agent)
    if (ctx.autoresearch.isOff(projectCwd)) return downstream
    const state = ctx.autoresearch.getState(projectCwd)
    if (!state.config || state.runs.length === 0) return downstream
    const maxIter = state.maxIterations ?? ctx.autoresearch.resolvedConfig.maxIterations
    const wtInfo = ctx.autoresearch.getWorktreeInfo(projectCwd)
    const summary = buildMemorySummary(state, maxIter, wtInfo)
    return {
      ...downstream,
      messages: [
        ...downstream.messages,
        createUserMessage({
          content: [{ type: 'text', text: summary }],
          source: { kind: 'autoresearch' },
        }),
      ],
    }
  })

  ctx.on('agent/turn-stopping', ({ agent }) => {
    const cfg = ctx.autoresearch.resolvedConfig
    if (!cfg.autoContinue) return
    const projectCwd = ctx.autoresearch.resolveProjectDir(agent)
    if (ctx.autoresearch.isOff(projectCwd)) return
    const state = ctx.autoresearch.getState(projectCwd)
    if (!state.config || state.runs.length === 0) return
    const maxIter = state.maxIterations ?? cfg.maxIterations
    if (isStopReached(state.runs, maxIter, state.failureThreshold)) return
    if (state.plateau) return
    const used = autoContinuations.get(agent) ?? 0
    if (used >= cfg.maxAutoContinuations) return
    autoContinuations.set(agent, used + 1)
    const wtInfo = ctx.autoresearch.getWorktreeInfo(projectCwd)
    agent.steer(createUserMessage({
      content: [{ type: 'text', text: buildContinuationPrompt(state, maxIter, wtInfo) }],
      source: { kind: 'autoresearch' },
    }))
  })
}
