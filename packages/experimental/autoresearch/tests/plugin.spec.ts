import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { createUserMessage, HarnessError } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { SkillProvider } from '@deepseek-ai/dsh-skill'
import type { PreToolDecision, ToolDefinition, ToolExecution, ToolGuard } from '@deepseek-ai/dsh-tools'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as api from '../src/api.ts'
import * as autoresearch from '../src/index.ts'
import type { AutoresearchEvaluator, AutoresearchWorkspaceIsolation, LedgerRun } from '../src/types.ts'

vi.mock(import('node:child_process'), async (importOriginal) => {
  const childProcess = { ...await importOriginal() }
  vi.spyOn(childProcess, 'execFileSync')
  return childProcess
})

const dirs: string[] = []
function createRepo(): string {
  const repo = mkdtempSync(join(tmpdir(), 'dsh-ar-plugin-'))
  dirs.push(repo)
  execFileSync('git', ['init', '-b', 'main'], { cwd: repo, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: repo, stdio: 'ignore' })
  execFileSync('git', ['config', 'core.autocrlf', 'false'], { cwd: repo, stdio: 'ignore' })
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

function createHarness(initialCwd: string, worktreesService?: Record<string, unknown>) {
  const ctx = new Context()
  const tools = new Map<string, ToolDefinition>()
  const guards: ToolGuard[] = []
  const commands = new Map<string, { name: string; handler: (inv: unknown) => unknown }>()
  const skillProviders: SkillProvider[] = []
  let currentCwd = initialCwd

  ctx.provide('workingDirectory', {
    get: () => currentCwd,
    set: async (_agent: Agent, nextPath: string) => {
      currentCwd = nextPath
      return nextPath
    },
  })
  if (worktreesService !== undefined) {
    ctx.provide('worktrees', worktreesService)
  }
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

  return {
    ctx,
    tools,
    guards,
    commands,
    skillProviders,
    getCwd: () => currentCwd,
    setCwd: (next: string) => { currentCwd = next },
  }
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('autoresearch Cordis plugin', () => {
  it('separates experiment helpers from the loader entry', () => {
    expect(Object.keys(autoresearch).sort()).toEqual([
      'AutoresearchError', 'AutoresearchService', 'Config', 'apply', 'inject', 'name',
    ])
    expect(api.parseMetricLines).toBeTypeOf('function')
    expect(api.resolveConfig).toBeTypeOf('function')
  })

  it('runs full experiment lifecycle in default worktree isolation mode without mutating main checkout', async () => {
    const repo = createRepo()
    const { ctx, tools, guards, commands, skillProviders, getCwd, setCwd } = createHarness(repo)
    const { agent, steered } = fakeAgent(ctx, repo)
    const scope = ctx.use(autoresearch, { maxIterations: 10, maxAutoContinuations: 2 })

    try {
      await scope
      expect([...tools.keys()].sort()).toEqual([...api.AUTORESEARCH_TOOL_NAMES].sort())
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

      // Setup creates the scripts before the new segment locks their contents.
      expect(guards.some(g => g({ name: 'write', arguments: { file_path: '.auto/measure.mjs' }, agent } as ToolExecution))).toBe(false)
      // Default init_experiment creates and enters a linked worktree and syncs .auto/measure.mjs.
      const execCtx = { agent, signal: new AbortController().signal }
      const initRes = await tools.get('init_experiment')!.execute({ name: 'perf', metric_name: 'time_ms', direction: 'lower' }, execCtx as never) as {
        ok: boolean
        segment: number
        isolation_mode: string
        worktree: string
        branch: string
      }
      expect(initRes.ok).toBe(true)
      expect(initRes.segment).toBe(1)
      expect(initRes.isolation_mode).toBe('worktree')
      expect(initRes.branch).toMatch(/^autoresearch-[0-9a-f]{8}$/)
      expect(api.sameCanonicalPath(getCwd(), repo)).toBe(false)
      expect(api.isLinkedWorktree(getCwd())).toBe(true)
      expect(existsSync(join(getCwd(), '.auto', 'measure.mjs'))).toBe(true)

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


      const wtCwd = getCwd()
      const run1 = await tools.get('run_experiment')!.execute({ command: 'node .auto/measure.mjs' }, execCtx as never) as { metric: number; worktree: string; branch: string }
      expect(run1.metric).toBe(10)
      expect(run1.branch).toBe(initRes.branch)
      const log1 = await tools.get('log_experiment')!.execute({ status: 'noop', metric: 10, description: 'baseline' }, execCtx as never) as { ok: boolean; baseline: number; worktree: string; branch: string }
      expect(log1.ok).toBe(true)
      expect(log1.baseline).toBe(10)
      expect(log1.worktree).toBe(initRes.worktree)
      expect(log1.branch).toBe(initRes.branch)

      writeFileSync(join(wtCwd, 'factor.txt'), '6\n', 'utf8')
      const run2 = await tools.get('run_experiment')!.execute({ command: 'node .auto/measure.mjs', repeat: 3 }, execCtx as never) as { metric: number; median_metric: number }
      expect(run2.metric).toBe(6)
      expect(run2.median_metric).toBe(6)
      const log2 = await tools.get('log_experiment')!.execute({ status: 'keep', metric: 6, description: 'optimize factor' }, execCtx as never) as { ok: boolean; best: number; commit: string }
      expect(log2.best).toBe(6)
      expect(log2.commit).toMatch(/^[0-9a-f]{7}$/)

      // Main checkout remains completely untouched.
      expect(readFileSync(join(repo, 'factor.txt'), 'utf8').trim()).toBe('10')

      // Worse run rolls back factor.txt to 6 inside the worktree.
      writeFileSync(join(wtCwd, 'factor.txt'), '20\n', 'utf8')
      await tools.get('run_experiment')!.execute({}, execCtx as never)
      await tools.get('log_experiment')!.execute({
        status: 'discard',
        metric: 20,
        description: 'bad factor',
        asi: { hypothesis: 'try 20', rollback: 'too slow' },
      }, execCtx as never)
      expect(readFileSync(join(wtCwd, 'factor.txt'), 'utf8').trim()).toBe('6')

      // Ledger rows automatically record worktree and branch.
      const ledgerRuns = api.readLedger(wtCwd).filter((e): e is LedgerRun => e.type === 'run')
      expect(ledgerRuns[0]?.worktree).toBe(initRes.worktree)
      expect(ledgerRuns[1]?.branch).toBe(initRes.branch)

      // Refuses run_experiment/log_experiment in main checkout when segment is worktree-isolated.
      const mainCopy = api.createNativeWorktree(repo, { poolDir: '.agents/worktrees', name: 'temp-check' })
      expect(mainCopy.branch).toBe('temp-check')
      api.appendLedgerEntry(repo, { type: 'config', segment: 1, name: 'perf', metricName: 'time_ms', direction: 'lower', isolationMode: 'worktree' })
      setCwd(repo)
      await expect(ctx.autoresearch.runExperiment(repo, { command: 'node .auto/measure.mjs' })).rejects.toMatchObject({ code: 'AUTORESEARCH_WORKTREE_REQUIRED' })
      await expect(ctx.autoresearch.logExperiment(repo, { status: 'noop', metric: 10, description: 'blocked' })).rejects.toMatchObject({ code: 'AUTORESEARCH_WORKTREE_REQUIRED' })
      setCwd(wtCwd)

      // Ordinary prompts do not carry experiment history or initiate new work.
      const decision = await ctx.waterfall(
        'agent/pre-step',
        { agent, messages: [createUserMessage({ content: [{ type: 'text', text: 'next' }], source: { kind: 'user' } })], turn: 1, step: 1, signal: new AbortController().signal, modelSelection: { provider: 'mock', model: 'mock' } },
        async (): Promise<PreStepDecision> => ({ kind: 'enter', messages: [createUserMessage({ content: [{ type: 'text', text: 'next' }], source: { kind: 'user' } })] }),
      )
      expect(decision.kind).toBe('enter')
      if (decision.kind === 'enter') {
        expect(decision.messages.some(m => m.source.kind === 'autoresearch')).toBe(false)
      }

      await ctx.serial('agent/turn-stopping', { agent, turn: 1, signal: new AbortController().signal })
      expect(steered).toHaveLength(0)

      const offResult = await commands.get('autoresearch')!.handler({ agent, rawInput: 'off' }) as { kind: string }
      expect(offResult.kind).toBe('success')
      await ctx.serial('agent/turn-stopping', { agent, turn: 2, signal: new AbortController().signal })
      expect(steered).toHaveLength(0)

      // Export dashboard returns static file and live URL.
      const exported = await tools.get('export_dashboard')!.execute({}, execCtx as never) as { ok: boolean; url: string }
      expect(exported.ok).toBe(true)
      expect(exported.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)

      expect(existsSync(join(repo, '.auto', 'exports'))).toBe(false)
      const archive = await commands.get('autoresearch')!.handler({ agent, rawInput: 'export --archive' }) as { text: string }
      const [file, ledger] = archive.text.split('\n').map(line => line.slice(line.indexOf(': ') + 2))
      expect(ledger).toContain(join('.auto', 'exports'))
      expect(readFileSync(ledger!, 'utf8')).toBe(readFileSync(join(wtCwd, '.auto', 'log.jsonl'), 'utf8'))
      expect(readFileSync(file!, 'utf8')).not.toContain('EventSource')

      // Status and worktree commands report linked checkout and return to source checkout cleanly.
      const status = await commands.get('autoresearch')!.handler({ agent, rawInput: 'status' }) as { kind: string; text: string }
      expect(status.kind).toBe('success')
      expect(status.text).toContain('Best: 6')
      expect(status.text).toContain('Isolation: worktree')

      const wtStatus = await commands.get('autoresearch')!.handler({ agent, rawInput: 'worktree status' }) as { kind: string; text: string }
      expect(wtStatus.kind).toBe('success')
      expect(wtStatus.text).toContain('linked worktree')

      const wtExit = await commands.get('autoresearch')!.handler({ agent, rawInput: 'worktree exit' }) as { kind: string; text: string }
      expect(wtExit.kind).toBe('success')
      expect(api.sameCanonicalPath(getCwd(), repo)).toBe(true)
    } finally {
      await scope.dispose()
    }
  }, 45_000)

  it('supports explicit in-place isolation mode via init_experiment and /autoresearch --in-place', async () => {
    const repo = createRepo()
    const { ctx, tools, commands, getCwd } = createHarness(repo)
    const { agent, followed } = fakeAgent(ctx, repo)
    const scope = ctx.use(autoresearch)
    try {
      await scope
      const start = await commands.get('autoresearch')!.handler({ agent, rawInput: '--in-place speed up factor' }) as { kind: string }
      expect(start.kind).toBe('success')
      expect(api.sameCanonicalPath(getCwd(), repo)).toBe(true)
      expect(followed[0]).toContain('isolation_mode: "in-place"')

      const execCtx = { agent, signal: new AbortController().signal }
      const initRes = await tools.get('init_experiment')!.execute({
        name: 'in-place-demo',
        metric_name: 'time_ms',
        direction: 'lower',
        isolation_mode: 'in-place',
      }, execCtx as never) as { ok: boolean; isolation_mode: string }
      expect(initRes.ok).toBe(true)
      expect(initRes.isolation_mode).toBe('in-place')
      expect(api.sameCanonicalPath(getCwd(), repo)).toBe(true)

      await tools.get('run_experiment')!.execute({}, execCtx as never)
      await tools.get('log_experiment')!.execute({ status: 'noop', description: 'baseline' }, execCtx as never)
      writeFileSync(join(repo, 'factor.txt'), '4\n', 'utf8')
      await tools.get('run_experiment')!.execute({}, execCtx as never)
      const logRes = await tools.get('log_experiment')!.execute({ status: 'keep', metric: 4, description: 'direct edit' }, execCtx as never) as { commit: string }
      expect(logRes.commit).toMatch(/^[0-9a-f]{7}$/)
      expect(readFileSync(join(repo, 'factor.txt'), 'utf8').trim()).toBe('4')
    } finally {
      await scope.dispose()
    }
  }, 30_000)

  it('queues setup outside Git but reports an invalid worktree without queuing another turn', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-ar-setup-'))
    dirs.push(dir)
    const { ctx, commands, setCwd } = createHarness(dir)
    const { agent, followed } = fakeAgent(ctx, dir)
    const scope = ctx.use(autoresearch)
    try {
      await scope
      const command = commands.get('autoresearch')!
      await command.handler({ agent, rawInput: 'optimize json' })
      expect(followed[0]).toContain('init_experiment')
      setCwd(createRepo())
      const result = await command.handler({ agent, rawInput: '--worktree ../invalid optimize json' }) as { kind: string; text: string }
      expect(result.kind).toBe('error')
      expect(result.text).toContain('AUTORESEARCH_INVALID_ARGS')
      expect(followed).toHaveLength(1)
    } finally {
      await scope.dispose()
    }
  }, 15_000)

  it('bounds Git launches before queuing setup and resume in the selected worktree', async () => {
    const repo = createRepo()
    const { ctx, commands, getCwd } = createHarness(repo)
    const { agent, followed } = fakeAgent(ctx, repo)
    const scope = ctx.use(autoresearch)
    try {
      await scope
      const command = commands.get('autoresearch')!
      const launches = vi.mocked(execFileSync).mockClear()
      const start = await command.handler({ agent, rawInput: 'optimize json' }) as { kind: string; text: string }
      expect(start.kind).toBe('success')
      expect(start.text).toContain('Worktree:')
      expect(launches).toHaveBeenCalledWith('git', expect.any(Array), expect.any(Object))
      expect(launches.mock.calls.length).toBeLessThanOrEqual(5)
      expect(api.isLinkedWorktree(getCwd())).toBe(true)
      expect(existsSync(join(getCwd(), '.auto', 'measure.mjs'))).toBe(true)
      expect(followed[0]).toContain('Worktree:')

      const linked = getCwd()
      ctx.autoresearch.initExperiment(linked, { metricName: 'time_ms' })
      launches.mockClear()
      await command.handler({ agent, rawInput: '' })
      expect(launches.mock.calls.length).toBeLessThanOrEqual(3)
      expect(followed[1]).toContain(`Worktree: linked (${linked})`)
      expect(followed[1]).toContain('Metric: time_ms')
      expect(getCwd()).toBe(linked)
    } finally {
      await scope.dispose()
    }
  }, 15_000)

  it('delegates to optional ctx.worktrees when mounted and falls back gracefully on NOT_FOUND / NOT_ENTERED', async () => {
    const repo = createRepo()
    const wt = api.createNativeWorktree(repo, { poolDir: '.agents/worktrees', name: 'dsh-wt-1' })
    const calls: string[] = []
    let throwOnEnter: Error | undefined
    let throwOnExit: Error | undefined

    const mockWorktrees = {
      async enter(_agent: Agent, req: { name: string }) {
        calls.push(`enter:${req.name}`)
        if (throwOnEnter) throw throwOnEnter
        return { path: wt.path, branch: wt.branch, repositoryRoot: repo }
      },
      async create(_agent: Agent, req: { name?: string; from?: string }) {
        calls.push(`create:${req.name ?? ''}:${req.from ?? ''}`)
        return { path: wt.path, branch: req.name ?? wt.branch, baseCommit: wt.baseCommit, repositoryRoot: repo }
      },
      async exit(_agent: Agent) {
        calls.push('exit')
        if (throwOnExit) throw throwOnExit
        return { path: wt.path, branch: wt.branch, repositoryRoot: repo }
      },
    }

    const { ctx, setCwd, getCwd } = createHarness(repo, mockWorktrees)
    const { agent } = fakeAgent(ctx, repo)
    const scope = ctx.use(autoresearch)
    try {
      await scope
      expect(ctx.autoresearch.hasWorktreeRuntime()).toBe(true)

      // WORKTREE_NOT_FOUND on enter falls through to create.
      throwOnEnter = new HarnessError('missing', 'WORKTREE_NOT_FOUND')
      const created = await ctx.autoresearch.ensureWorktree(agent, { name: 'dsh-wt-1' })
      expect(created.backend).toBe('dsh-worktree')
      expect(created.created).toBe(true)
      expect(calls).toEqual(['enter:dsh-wt-1', 'create:dsh-wt-1:'])

      // HOST_UNSUPPORTED is rethrown directly without falling back.
      throwOnEnter = new HarnessError('host unsupported', 'WORKTREE_HOST_UNSUPPORTED')
      await expect(ctx.autoresearch.ensureWorktree(agent, { name: 'dsh-wt-1' })).rejects.toMatchObject({ code: 'WORKTREE_HOST_UNSUPPORTED' })

      // WORKTREE_NOT_ENTERED on exit falls back to native workingDirectory.set.
      setCwd(wt.path)
      throwOnExit = new HarnessError('not entered', 'WORKTREE_NOT_ENTERED')
      const exited = await ctx.autoresearch.exitWorktree(agent)
      expect(exited.backend).toBe('git-worktree')
      expect(api.sameCanonicalPath(getCwd(), repo)).toBe(true)
    } finally {
      await scope.dispose()
    }
    expect(ctx.autoresearch).toBeUndefined()
  }, 15_000)

  it('locks helper inputs while active and does not restart a saturated benchmark', async () => {
    const repo = createRepo()
    const { ctx, guards, commands } = createHarness(repo)
    const { agent, followed } = fakeAgent(ctx, repo)
    const scope = ctx.use(autoresearch, { autoContinue: true, maxIterations: 1 })
    try {
      await scope
      const helper = '.auto/samples.json'
      const locked = () => guards.some(g => g({ agent, name: 'write', arguments: { file_path: helper } } as ToolExecution) !== undefined)
      api.appendLedgerEntry(repo, { type: 'config', segment: 1, name: 'legacy', metricName: 'score', direction: 'higher' })
      expect(guards.some(g => g({ agent, name: 'write', arguments: { file_path: '.auto/measure.mjs' } } as ToolExecution))).toBe(false)
      expect(locked()).toBe(false)
      writeFileSync(join(repo, helper), '[]')
      const service = ctx.autoresearch
      service.initExperiment(repo, { metricName: 'time_ms', target: 10, isolationMode: 'in-place', benchmarkFiles: [helper] })
      expect(locked()).toBe(true)
      writeFileSync(join(repo, helper), '[1]')
      await expect(service.runExperiment(repo, {})).rejects.toMatchObject({ code: 'AUTORESEARCH_BENCHMARK_LOCKED' })
      writeFileSync(join(repo, helper), '[]')
      await service.runExperiment(repo, {})
      const logged = await service.logExperiment(repo, { status: 'noop', description: 'already meets target' })
      expect(logged).toMatchObject({ attempts: 0, stop_reason: 'target reached (10)' })
      expect(locked()).toBe(false)
      await expect(service.runExperiment(repo, {})).rejects.toMatchObject({ code: 'AUTORESEARCH_SEGMENT_STOPPED' })
      const command = commands.get('autoresearch')!
      const status = await command.handler({ agent, rawInput: '' }) as { text: string }
      expect(status.text).toContain('target reached')
      expect(followed).toHaveLength(0)
      await command.handler({ agent, rawInput: 'reduce memory' })
      expect(followed[0]).toContain('init_experiment')
    } finally {
      await scope.dispose()
    }
  }, 30_000)

  it('binds decisions to one session and candidate and allows discarding a measured gain', async () => {
    const repo = createRepo()
    const { ctx } = createHarness(repo)
    const scope = ctx.use(autoresearch)
    try {
      await scope
      const service = ctx.autoresearch
      const input = { metricName: 'time_ms', isolationMode: 'in-place' as const }
      const factor = join(repo, 'factor.txt')
      writeFileSync(factor, '30\n')
      expect(() => service.initExperiment(repo, input)).toThrow(/clean checkout/)
      writeFileSync(factor, '10\n')
      service.initExperiment(repo, input)
      const baseline = { status: 'noop' as const, description: 'baseline' }
      const mismatch = { code: 'AUTORESEARCH_MEASUREMENT_MISMATCH' }
      await expect(service.logExperiment(repo, baseline)).rejects.toMatchObject(mismatch)
      const measured = await service.runExperiment(repo, {})
      await expect(service.logExperiment(repo, { ...baseline, agentSessionId: 'other' })).rejects.toMatchObject(mismatch)
      await expect(service.logExperiment(repo, { ...baseline, measurementId: 'missing' })).rejects.toMatchObject(mismatch)
      await expect(service.logExperiment(repo, { ...baseline, metric: 5 })).rejects.toMatchObject(mismatch)
      await expect(service.logExperiment(repo, { ...baseline, metrics: { arbitrary: 1 } })).rejects.toMatchObject(mismatch)
      await service.logExperiment(repo, { ...baseline, measurementId: String(measured.measurement_id) })
      await expect(service.logExperiment(repo, baseline)).rejects.toMatchObject(mismatch)
      writeFileSync(factor, '2\n')
      await service.runExperiment(repo, {})
      writeFileSync(factor, '1\n')
      const reject = { status: 'discard' as const, description: 'gain adds too much complexity', finish: true }
      await expect(service.logExperiment(repo, reject)).rejects.toMatchObject(mismatch)
      expect(readFileSync(factor, 'utf8')).toBe('1\n')
      await service.runExperiment(repo, {})
      await expect(service.logExperiment(repo, { ...reject, status: 'checks_failed' })).rejects.toMatchObject({ code: 'AUTORESEARCH_CHECKS_FAILED' })
      await expect(service.logExperiment(repo, { ...reject, status: 'keep', constraints: [{ name: 'unknown', maxPct: 105 }] })).rejects.toMatchObject({ code: 'AUTORESEARCH_CONSTRAINT_VIOLATION' })
      expect(await service.logExperiment(repo, reject)).toMatchObject({ attempts: 1, metric: 1, stop_reason: 'experiment finished' })
      expect(readFileSync(factor, 'utf8')).toBe('10\n')
    } finally {
      await scope.dispose()
    }
  }, 60_000)

  it('allows a new candidate directly after a crash and detects an external commit', async () => {
    const repo = createRepo()
    const { ctx } = createHarness(repo)
    const scope = ctx.use(autoresearch)
    try {
      await scope
      const service = ctx.autoresearch
      service.initExperiment(repo, { metricName: 'time_ms', isolationMode: 'in-place' })
      await service.runExperiment(repo, {})
      await service.logExperiment(repo, { status: 'noop', description: 'baseline' })
      writeFileSync(join(repo, 'factor.txt'), 'not a number\n')
      expect(await service.runExperiment(repo, { repeat: 3 })).toMatchObject({ ok: false, outcome: 'crash', metric: null })
      await expect(service.logExperiment(repo, { status: 'keep', description: 'not valid' })).rejects.toMatchObject({ code: 'AUTORESEARCH_CHECKS_FAILED' })
      await service.logExperiment(repo, { status: 'crash', description: 'missing measurement' })
      writeFileSync(join(repo, 'factor.txt'), '8\n')
      expect(await service.runExperiment(repo, {})).toMatchObject({ ok: true, metric: 8 })
      const decision = await service.logExperiment(repo, { status: 'keep', description: 'lower factor' })
      expect(decision).toMatchObject({ attempts: 2, best: 8, run: 3 })
      execFileSync('git', ['commit', '--allow-empty', '-m', 'external release'], { cwd: repo, stdio: 'ignore' })
      await expect(service.runExperiment(repo, {})).rejects.toMatchObject({ code: 'AUTORESEARCH_MEASUREMENT_MISMATCH' })
    } finally {
      await scope.dispose()
    }
  }, 45_000)

  it('opts into at most one continuation per new decision in the current turn', async () => {
    const repo = createRepo()
    const { ctx } = createHarness(repo)
    const { agent, steered } = fakeAgent(ctx, repo)
    const scope = ctx.use(autoresearch, { autoContinue: true })
    try {
      await scope
      api.appendLedgerEntry(repo, { type: 'config', segment: 1, name: 'demo', metricName: 'score', direction: 'higher' })
      api.appendLedgerEntry(repo, { type: 'run', run: 1, segment: 1, status: 'noop', metric: 1, agentSessionId: agent.id })
      const signal = new AbortController().signal
      const step = (turn: number) => ctx.waterfall('agent/pre-step', { agent, turn, step: 1, signal, messages: [], modelSelection: { provider: 'mock', model: 'mock' } },
        async (): Promise<PreStepDecision> => ({ kind: 'enter', messages: [] }))
      const stop = (turn: number) => ctx.serial('agent/turn-stopping', { agent, turn, signal })
      const log = () => {
        ctx.emit('tools/result', { agent, name: 'log_experiment' } as ToolExecution, { isError: false, content: [], value: {} })
      }
      expect(await step(1)).toEqual({ kind: 'enter', messages: [] })
      await stop(1)
      expect(steered).toHaveLength(0)
      log()
      await stop(1)
      await stop(1)
      expect(steered).toHaveLength(1)
      await step(2)
      await stop(2)
      ctx.autoresearch.setOff(repo, true)
      log()
      await stop(2)
      expect(steered).toHaveLength(1)
    } finally {
      await scope.dispose()
    }
  })

  it('supports registering custom RSI evaluator and isolation providers and restores overridden built-ins', async () => {
    const repo = createRepo()
    const { ctx } = createHarness(repo)
    const scope = ctx.use(autoresearch)
    try {
      await scope
      const builtInWorktree = ctx.autoresearch.getIsolation('worktree')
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
        id: 'custom-isolation',
        isGitRepo: () => true,
        isDirty: () => false,
        currentBranch: () => 'wt/demo',
        shortHash: () => '1234567',
        commit: () => '1234567',
        rollback: () => {},
      }
      const overrideWorktree: AutoresearchWorkspaceIsolation = {
        ...customIso,
        id: 'worktree',
      }
      const disposeEval = ctx.autoresearch.registerEvaluator(customEval)
      const disposeIso = ctx.autoresearch.registerIsolation(customIso)
      const disposeOverride = ctx.autoresearch.registerIsolation(overrideWorktree)
      expect(ctx.autoresearch.getEvaluator('mock-dsh-eval')).toBe(customEval)
      expect(ctx.autoresearch.getIsolation('custom-isolation')).toBe(customIso)
      expect(ctx.autoresearch.getIsolation('worktree')).toBe(overrideWorktree)
      disposeEval()
      disposeIso()
      disposeOverride()
      expect(() => ctx.autoresearch.getEvaluator('mock-dsh-eval')).toThrow(/not registered/)
      expect(() => ctx.autoresearch.getIsolation('custom-isolation')).toThrow(/not registered/)
      expect(ctx.autoresearch.getIsolation('worktree')).toBe(builtInWorktree)
    } finally {
      await scope.dispose()
    }
  })
})
