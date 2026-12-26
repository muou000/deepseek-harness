import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { SkillProvider } from '@deepseek-ai/dsh-skill'
import type { PreToolDecision, ToolDefinition, ToolExecution, ToolGuard } from '@deepseek-ai/dsh-tools'
import { afterEach, describe, expect, it } from 'vitest'
import * as autoresearch from '../src/index.ts'
import type { AutoresearchEvaluator, AutoresearchWorkspaceIsolation } from '../src/types.ts'

const dirs: string[] = []
function createRepo(): string {
  const repo = mkdtempSync(join(tmpdir(), 'dsh-ar-plugin-'))
  dirs.push(repo)
  execFileSync('git', ['init', '-b', 'main'], { cwd: repo, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: repo, stdio: 'ignore' })
  writeFileSync(join(repo, '.gitignore'), '.auto/\nautoresearch-dashboard.html\n', 'utf8')
  writeFileSync(join(repo, 'factor.txt'), '10\n', 'utf8')
  mkdirSync(join(repo, '.auto'), { recursive: true })
  writeFileSync(
    join(repo, '.auto', 'measure.mjs'),
    [
      "import { readFileSync } from 'node:fs'",
      "const v = Number(readFileSync('factor.txt', 'utf8').trim())",
      'console.log(`METRIC time_ms=${v}`)',
    ].join('\n'),
    'utf8',
  )
  execFileSync('git', ['add', '.'], { cwd: repo, stdio: 'ignore' })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: repo, stdio: 'ignore' })
  return repo
}

function fakeAgent(ctx: Context, cwd: string, id = 'session-test') {
  const injected: string[] = []
  const steered: string[] = []
  const followed: string[] = []
  const sessionId = brandString<SessionId>(id)
  const agent: Agent = {
    id: sessionId,
    options: {},
    session: { header: { id: sessionId, cwd } } as Agent['session'],
    model: { current: () => undefined, select: () => {} },
    inbox: {
      nextTurn: [],
      nextStep: [],
      clear: () => {},
      append: () => {},
      prepend: () => {},
      replace: () => false,
      remove: () => false,
      splice: () => [],
    },
    status: 'idle',
    ctx,
    cancel: () => {},
    wake: () => {},
    whenIdle: async () => {},
    runMaintenance: async task => task(new AbortController().signal),
    send: () => {},
    inject(msg) {
      const text = msg.content.map(c => ('text' in c ? c.text : '')).join('\n')
      injected.push(text)
    },
    steer(msg) {
      const text = msg.content.map(c => ('text' in c ? c.text : '')).join('\n')
      steered.push(text)
    },
    followup(msg) {
      const text = msg.content.map(c => ('text' in c ? c.text : '')).join('\n')
      followed.push(text)
    },
  }
  return { agent, injected, steered, followed }
}

function createHarness(cwd: string) {
  const ctx = new Context()
  const tools = new Map<string, ToolDefinition>()
  const guards: ToolGuard[] = []
  const commands = new Map<string, { name: string; handler: (inv: unknown) => unknown }>()
  const skillProviders: SkillProvider[] = []

  ctx.provide('workingDirectory', {
    get: () => cwd,
  })
  ctx.provide('tools', {
    register(tool: ToolDefinition) {
      tools.set(tool.name, tool)
      return () => tools.delete(tool.name)
    },
    guard(fn: ToolGuard) {
      guards.push(fn)
      return () => {
        const idx = guards.indexOf(fn)
        if (idx >= 0) guards.splice(idx, 1)
      }
    },
  })
  ctx.provide('commands', {
    register(def: { name: string; handler: (inv: unknown) => unknown }) {
      commands.set(def.name, def)
      return () => commands.delete(def.name)
    },
  })
  ctx.provide('skills', {
    registerProvider(factory: () => SkillProvider) {
      const p = factory()
      skillProviders.push(p)
      return () => {
        const idx = skillProviders.indexOf(p)
        if (idx >= 0) skillProviders.splice(idx, 1)
      }
    },
  })
  ctx.provide('agents', {})

  return { ctx, tools, guards, commands, skillProviders }
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('autoresearch Cordis plugin', () => {
  it('runs full experiment lifecycle end-to-end with cross-platform .mjs benchmark', async () => {
    const repo = createRepo()
    const { ctx, tools, guards, commands, skillProviders } = createHarness(repo)
    const { agent, steered } = fakeAgent(ctx, repo)
    const scope = await ctx.plugin(autoresearch, { maxIterations: 10, maxAutoContinuations: 2 })

    try {
      expect([...tools.keys()].sort()).toEqual([...autoresearch.AUTORESEARCH_TOOL_NAMES].sort())
      expect(commands.has('autoresearch')).toBe(true)
      const skillEntries = (await Promise.all(skillProviders.map(p => p.list({})))).flat()
      const skillNames = skillEntries.flatMap(entry => 'name' in entry ? [entry.name] : [])
      expect(skillNames.sort()).toEqual(['autoresearch', 'autoresearch-hooks'])

      // Pre-session gate blocks run_experiment before init.
      const preDeny = await ctx.waterfall(
        'tools/pre-execute',
        { name: 'run_experiment', arguments: { command: 'node .auto/measure.mjs' }, agent } as ToolExecution,
        async (): Promise<PreToolDecision> => ({ kind: 'allow' }),
      )
      expect(preDeny.kind).toBe('deny')

      // Frozen file guard blocks mutating tools across write/edit/str_replace_editor/apply_patch.
      for (const exec of [
        { name: 'write', arguments: { file_path: '.auto/measure.mjs', content: 'x' }, agent },
        { name: 'edit', arguments: { file_path: '.auto/checks.sh', old_string: 'a', new_string: 'b' }, agent },
        { name: 'str_replace_editor', arguments: { command: 'str_replace', path: '.auto/measure.mjs' }, agent },
        { name: 'apply_patch', arguments: { input: '*** Begin Patch\n*** Update File: .auto/measure.mjs\n@@\n-1\n+2\n*** End Patch' }, agent },
      ]) {
        expect(guards.some(g => g(exec as ToolExecution) !== undefined)).toBe(true)
      }
      // View and normal files remain allowed.
      expect(guards.some(g => g({ name: 'str_replace_editor', arguments: { command: 'view', path: '.auto/measure.mjs' }, agent } as ToolExecution) !== undefined)).toBe(false)
      expect(guards.some(g => g({ name: 'write', arguments: { file_path: 'factor.txt', content: '5\n' }, agent } as ToolExecution) !== undefined)).toBe(false)

      // Initialize session and run baseline + improved + discarded.
      const execCtx = { agent, signal: new AbortController().signal }
      const initRes = await tools.get('init_experiment')!.execute({ name: 'perf', metric_name: 'time_ms', direction: 'lower' }, execCtx as never) as { ok: boolean; segment: number }
      expect(initRes.ok).toBe(true)
      expect(initRes.segment).toBe(1)

      const run1 = await tools.get('run_experiment')!.execute({ command: 'node .auto/measure.mjs' }, execCtx as never) as { metric: number }
      expect(run1.metric).toBe(10)
      const log1 = await tools.get('log_experiment')!.execute({ status: 'noop', metric: 10, description: 'baseline' }, execCtx as never) as { ok: boolean; baseline: number }
      expect(log1.ok).toBe(true)
      expect(log1.baseline).toBe(10)

      writeFileSync(join(repo, 'factor.txt'), '6\n', 'utf8')
      const run2 = await tools.get('run_experiment')!.execute({ command: 'node .auto/measure.mjs', repeat: 3 }, execCtx as never) as { metric: number; median_metric: number }
      expect(run2.metric).toBe(6)
      expect(run2.median_metric).toBe(6)
      const log2 = await tools.get('log_experiment')!.execute({ status: 'keep', metric: 6, description: 'optimize factor' }, execCtx as never) as { ok: boolean; best: number; commit: string }
      expect(log2.best).toBe(6)
      expect(log2.commit).toMatch(/^[0-9a-f]{7}$/)

      // Worse run rolls back factor.txt to 6.
      writeFileSync(join(repo, 'factor.txt'), '20\n', 'utf8')
      await tools.get('log_experiment')!.execute({
        status: 'discard',
        metric: 20,
        description: 'bad factor',
        asi: { hypothesis: 'try 20', rollback: 'too slow' },
      }, execCtx as never)
      expect(readFileSync(join(repo, 'factor.txt'), 'utf8').trim()).toBe('6')

      // Pre-step injects aggregated ledger memory.
      const decision = await ctx.waterfall(
        'agent/pre-step',
        { agent, messages: [createUserMessage({ content: [{ type: 'text', text: 'next' }], source: { kind: 'user' } })], turn: 1, step: 1, signal: new AbortController().signal, modelSelection: { provider: 'mock', model: 'mock' } },
        async (): Promise<PreStepDecision> => ({ kind: 'enter', messages: [createUserMessage({ content: [{ type: 'text', text: 'next' }], source: { kind: 'user' } })] }),
      )
      expect(decision.kind).toBe('enter')
      if (decision.kind === 'enter') {
        expect(decision.messages.some(m => m.source.kind === 'autoresearch')).toBe(true)
      }

      // Turn-stopping steers continuation while active, stops after /autoresearch off.
      await ctx.serial('agent/turn-stopping', { agent, turn: 1, signal: new AbortController().signal })
      expect(steered).toHaveLength(1)

      const offResult = await commands.get('autoresearch')!.handler({ agent, rawInput: 'off' }) as { kind: string }
      expect(offResult.kind).toBe('success')
      await ctx.serial('agent/turn-stopping', { agent, turn: 2, signal: new AbortController().signal })
      expect(steered).toHaveLength(1)

      // Export dashboard returns static file and live URL.
      const exported = await tools.get('export_dashboard')!.execute({}, execCtx as never) as { ok: boolean; url: string }
      expect(exported.ok).toBe(true)
      expect(exported.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)

      // Status command returns summary.
      const status = await commands.get('autoresearch')!.handler({ agent, rawInput: 'status' }) as { kind: string; text: string }
      expect(status.kind).toBe('success')
      expect(status.text).toContain('Best: 6')
    } finally {
      await scope.dispose()
    }
  }, 15_000)

  it('supports registering custom RSI evaluator and isolation providers as reversible effects', async () => {
    const repo = createRepo()
    const { ctx } = createHarness(repo)
    const scope = await ctx.plugin(autoresearch)
    try {
      const customEval: AutoresearchEvaluator = {
        id: 'mock-dsh-eval',
        async evaluate() {
          return {
            runs: [],
            exit_code: 0,
            signal: null,
            duration_ms: 1,
            timed_out: false,
            metrics: { score: 99 },
            metric: 99,
            checks: { ran: false },
            output_tail: 'METRIC score=99',
            log_file: null,
          }
        },
      }
      const customIso: AutoresearchWorkspaceIsolation = {
        id: 'worktree',
        isGitRepo: () => true,
        isDirty: () => false,
        currentBranch: () => 'wt/demo',
        shortHash: () => '1234567',
        commit: () => '1234567',
        rollback: () => {},
      }
      const disposeEval = ctx.autoresearch.registerEvaluator(customEval)
      const disposeIso = ctx.autoresearch.registerIsolation(customIso)
      expect(ctx.autoresearch.getEvaluator('mock-dsh-eval')).toBe(customEval)
      expect(ctx.autoresearch.getIsolation('worktree')).toBe(customIso)
      disposeEval()
      disposeIso()
      expect(() => ctx.autoresearch.getEvaluator('mock-dsh-eval')).toThrow(/not registered/)
      expect(() => ctx.autoresearch.getIsolation('worktree')).toThrow(/not registered/)
    } finally {
      await scope.dispose()
    }
  })
})
