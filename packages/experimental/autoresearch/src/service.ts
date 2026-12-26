/**
 * Per-Session autoresearch service with pluggable evaluator and workspace-isolation seams.
 * @module @muou000/dsh-autoresearch/service
 */

import { existsSync, rmSync } from 'node:fs'
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ContextFormed } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-working-directory'
import { DashboardServerManager } from './dashboard-server.ts'
import { renderDashboard } from './dashboard.ts'
import { AutoresearchError } from './error.ts'
import { detectDoomLoop, unwrapMeasureCommand } from './experiment.ts'
import { finalizeExperiments, finalizeFromFile } from './finalize.ts'
import { createInPlaceGitIsolation } from './git.ts'
import {
  appendLedgerEntry,
  confidenceForSegment,
  patchSessionConfig,
  readSessionConfig,
  rebuildState,
  writeDashboard,
} from './ledger.ts'
import { autoPaths, findMeasureScript, resolveWorkCwd } from './paths.ts'
import {
  checkBenchmarkDrift,
  createShellScriptEvaluator,
  currentBenchmarkHashes,
  runAfterHook,
  runBeforeHook,
} from './runner.ts'
import type {
  Asi,
  AutoresearchEvaluator,
  AutoresearchWorkspaceIsolation,
  ConstraintResult,
  Direction,
  FinalizeGroupsSpec,
  FinalizeResult,
  IsolationMode,
  LedgerConfig,
  LedgerRun,
  MetricConstraint,
  RunStatus,
  SessionState,
} from './types.ts'
import { validateLedger } from './validate.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    autoresearch: AutoresearchService
  }
}

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /** Autoresearch session memory, start hints, and loop continuation prompts. */
    autoresearch: { kind: 'autoresearch' } & ContextFormed
  }
}

/** Configuration fields accepted by the `autoresearch` Cordis plugin. */
export interface Config {
  /** Default iteration cap per experiment segment. Overridable via `.auto/config.json`. */
  maxIterations?: number
  /** Consecutive failure count before suggesting stop. Overridable via `.auto/config.json`. */
  consecutiveFailures?: number
  /** Wall-clock timeout for benchmark runs in milliseconds. */
  benchmarkTimeoutMs?: number
  /** Wall-clock timeout for `.auto/checks.*` in milliseconds. */
  checksTimeoutMs?: number
  /** Wall-clock timeout for `.auto/hooks/before.*` and `after.*` in milliseconds. */
  hookTimeoutMs?: number
  /** Trailing valid-run window used to detect metric plateau. */
  plateauWindow?: number
  /** Minimum relative improvement over the plateau window before plateauing. */
  plateauMinImprovement?: number
  /** Whether `agent/turn-stopping` automatically continues an unfinished loop. */
  autoContinue?: boolean
  /** Maximum consecutive automatic continuations per user prompt. */
  maxAutoContinuations?: number
}

/** Schemastery schema for {@link Config}. */
export const Config: z<Config> = z.object({
  maxIterations: z.number().step(1).min(1).default(20),
  consecutiveFailures: z.number().step(1).min(1).default(3),
  benchmarkTimeoutMs: z.number().step(1).min(1000).default(600_000),
  checksTimeoutMs: z.number().step(1).min(1000).default(300_000),
  hookTimeoutMs: z.number().step(1).min(500).default(30_000),
  plateauWindow: z.number().step(1).min(2).default(5),
  plateauMinImprovement: z.number().min(0).default(0.01),
  autoContinue: z.boolean().default(true),
  maxAutoContinuations: z.number().step(1).min(0).default(20),
})

/** Validated, fully materialized plugin configuration. */
export interface ResolvedConfig {
  readonly maxIterations: number
  readonly consecutiveFailures: number
  readonly benchmarkTimeoutMs: number
  readonly checksTimeoutMs: number
  readonly hookTimeoutMs: number
  readonly plateauWindow: number
  readonly plateauMinImprovement: number
  readonly autoContinue: boolean
  readonly maxAutoContinuations: number
}

/**
 * Fill defaults and validate bounds when called outside Loader normalization.
 * @param config - raw plugin configuration.
 * @returns resolved configuration object.
 */
export function resolveConfig(config: Config = {}): ResolvedConfig {
  return {
    maxIterations: config.maxIterations ?? 20,
    consecutiveFailures: config.consecutiveFailures ?? 3,
    benchmarkTimeoutMs: config.benchmarkTimeoutMs ?? 600_000,
    checksTimeoutMs: config.checksTimeoutMs ?? 300_000,
    hookTimeoutMs: config.hookTimeoutMs ?? 30_000,
    plateauWindow: config.plateauWindow ?? 5,
    plateauMinImprovement: config.plateauMinImprovement ?? 0.01,
    autoContinue: config.autoContinue ?? true,
    maxAutoContinuations: config.maxAutoContinuations ?? 20,
  }
}

/** Arguments for {@link AutoresearchService.initExperiment}. */
export interface InitExperimentInput {
  name?: string | undefined
  metricName: string
  metricUnit?: string | undefined
  direction?: Direction | undefined
  isolationMode?: IsolationMode | undefined
  evaluator?: string | undefined
}

/** Arguments for {@link AutoresearchService.runExperiment}. */
export interface RunExperimentInput {
  command: string
  timeoutSeconds?: number | undefined
  repeat?: number | undefined
  signal?: AbortSignal | undefined
}

/** Arguments for {@link AutoresearchService.logExperiment}. */
export interface LogExperimentInput {
  status: RunStatus
  description: string
  metric?: number | null | undefined
  metrics?: Record<string, number> | undefined
  asi?: Asi | undefined
  constraints?: MetricConstraint[] | undefined
  commit?: string | null | undefined
  parentRunId?: number | null | undefined
  worktree?: string | null | undefined
  branch?: string | null | undefined
  agentSessionId?: string | null | undefined
  evaluator?: string | null | undefined
}

const REVISIT_NUDGE =
  'revisit check: before choosing the next experiment, check whether the latest result invalidates a previous discard\'s rollback reason (see the asi.rollback field on the discard/checks_failed rows in the ledger); if yes: name what changed and weigh a targeted retry of that discard (annotate it with asi.revisits_run: <run number>); if no: move on; verification reruns for measurement noise are separate and do not carry the annotation.'

/**
 * Core autoresearch service providing session-isolated ledger state, benchmark
 * evaluation, Git commit/rollback, dashboard servers, and RSI extension seams.
 */
export class AutoresearchService extends Service {
  static inject = ['workingDirectory']

  /** Validated, fully materialized plugin configuration. */
  readonly resolvedConfig: ResolvedConfig
  /** Per-workspace loopback HTTP + SSE dashboard server manager. */
  readonly dashboards: DashboardServerManager = new DashboardServerManager()

  private readonly evaluators = new Map<string, AutoresearchEvaluator>()
  private readonly isolations = new Map<string, AutoresearchWorkspaceIsolation>()
  private readonly armedSessions = new Set<SessionId>()
  private readonly defaultEvaluatorId = 'shell-script'
  private readonly defaultIsolationId = 'in-place'

  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'autoresearch')
    this.resolvedConfig = resolveConfig(config)
    this.evaluators.set(this.defaultEvaluatorId, createShellScriptEvaluator())
    this.isolations.set(this.defaultIsolationId, createInPlaceGitIsolation())
    ctx.effect(() => () => this.dashboards.closeAll(), 'autoresearch: close dashboard servers')
  }

  /**
   * Register a custom benchmark evaluator provider as a reversible Cordis effect.
   * @param evaluator - evaluator implementation with a unique `id`.
   * @returns disposer removing this evaluator.
   */
  registerEvaluator(evaluator: AutoresearchEvaluator): () => void {
    return this.ctx.effect(() => {
      this.evaluators.set(evaluator.id, evaluator)
      return () => {
        if (this.evaluators.get(evaluator.id) === evaluator) {
          this.evaluators.delete(evaluator.id)
        }
      }
    }, `autoresearch: evaluator ${evaluator.id}`)
  }

  /**
   * Register a custom workspace isolation provider as a reversible Cordis effect.
   * @param isolation - isolation implementation with a unique `id`.
   * @returns disposer removing this isolation provider.
   */
  registerIsolation(isolation: AutoresearchWorkspaceIsolation): () => void {
    return this.ctx.effect(() => {
      this.isolations.set(isolation.id, isolation)
      return () => {
        if (this.isolations.get(isolation.id) === isolation) {
          this.isolations.delete(isolation.id)
        }
      }
    }, `autoresearch: isolation ${isolation.id}`)
  }

  /**
   * Resolve the active evaluator for a segment config.
   * @param id - optional evaluator id stored on the segment.
   * @returns matching evaluator, defaulting to `shell-script`.
   */
  getEvaluator(id?: string | null): AutoresearchEvaluator {
    const key = id ?? this.defaultEvaluatorId
    const found = this.evaluators.get(key)
    if (found !== undefined) return found
    throw new AutoresearchError(
      `evaluator "${key}" is not registered`,
      'AUTORESEARCH_UNAVAILABLE',
    )
  }

  /**
   * Resolve the active workspace isolation provider for a segment config.
   * @param id - optional isolation id (`in-place` or `worktree`).
   * @returns matching isolation provider, defaulting to `in-place`.
   */
  getIsolation(id?: string | null): AutoresearchWorkspaceIsolation {
    const key = id ?? this.defaultIsolationId
    const found = this.isolations.get(key)
    if (found !== undefined) return found
    throw new AutoresearchError(
      `workspace isolation provider "${key}" is not registered`,
      'AUTORESEARCH_UNAVAILABLE',
    )
  }

  /**
   * Resolve the project directory for an agent Session.
   * @param agent - live Agent owning the Session.
   * @returns absolute Session working directory.
   */
  resolveProjectDir(agent: Agent): string {
    return this.ctx.workingDirectory.get(agent.session)
  }

  /**
   * Resolve the effective research directory for a project directory.
   * Honors `.auto/config.json` `workingDir` when it points at an existing directory.
   * @param projectCwd - Session project directory.
   * @returns effective research directory.
   */
  resolveWorkDir(projectCwd: string): string {
    return resolveWorkCwd(projectCwd)
  }

  /**
   * Mark a Session as explicitly armed for `/autoresearch` setup so
   * `init_experiment` may execute before `.auto/log.jsonl` exists.
   * @param sessionId - Session id to arm.
   */
  armSession(sessionId: SessionId): void {
    this.armedSessions.add(sessionId)
  }

  /**
   * Check whether a Session was explicitly armed by `/autoresearch`.
   * @param sessionId - Session id to check.
   * @returns whether the Session is armed.
   */
  isSessionArmed(sessionId: SessionId): boolean {
    return this.armedSessions.has(sessionId)
  }

  /**
   * Check whether auto-resume hints and loop continuation are paused for `projectCwd`.
   * @param projectCwd - project root holding `.auto/config.json`.
   * @returns whether `autoresearchOff === true`.
   */
  isOff(projectCwd: string): boolean {
    return readSessionConfig(projectCwd).autoresearchOff === true
  }

  /**
   * Pause or resume auto-resume hints and loop continuation for `projectCwd`.
   * @param projectCwd - project root holding `.auto/config.json`.
   * @param off - `true` to pause, `false` to resume.
   */
  setOff(projectCwd: string, off: boolean): void {
    patchSessionConfig(projectCwd, { autoresearchOff: off })
  }

  /**
   * Read effective `maxIterations` for `projectCwd`.
   * @param projectCwd - project root directory.
   * @returns positive iteration cap.
   */
  maxIterationsFor(projectCwd: string): number {
    const raw = Number(readSessionConfig(projectCwd).maxIterations)
    return Number.isFinite(raw) && raw > 0 ? raw : this.resolvedConfig.maxIterations
  }

  /**
   * Read effective `consecutiveFailures` threshold for `projectCwd`.
   * @param projectCwd - project root directory.
   * @returns positive failure threshold.
   */
  failureThresholdFor(projectCwd: string): number {
    const raw = Number(readSessionConfig(projectCwd).consecutiveFailures)
    return Number.isFinite(raw) && raw > 0 ? raw : this.resolvedConfig.consecutiveFailures
  }

  /**
   * Reconstruct the current experiment segment state for `projectCwd`.
   * @param projectCwd - project root directory.
   * @returns reconstructed {@link SessionState}.
   */
  getState(projectCwd: string): SessionState {
    const workCwd = this.resolveWorkDir(projectCwd)
    return rebuildState(workCwd, {
      maxIterations: this.maxIterationsFor(projectCwd),
      consecutiveFailures: this.failureThresholdFor(projectCwd),
      plateauWindow: this.resolvedConfig.plateauWindow,
      plateauMinImprovement: this.resolvedConfig.plateauMinImprovement,
    })
  }

  /**
   * Start or advance an experiment segment in `.auto/log.jsonl`.
   * @param projectCwd - project root directory.
   * @param input - segment configuration fields.
   * @returns initialization receipt with segment number and branch note.
   */
  initExperiment(projectCwd: string, input: InitExperimentInput): Record<string, unknown> {
    const workCwd = this.resolveWorkDir(projectCwd)
    const metricName = input.metricName.trim()
    if (!metricName) {
      throw new AutoresearchError('metric_name is required', 'AUTORESEARCH_INVALID_ARGS')
    }
    const direction: Direction = input.direction ?? 'lower'
    if (direction !== 'lower' && direction !== 'higher') {
      throw new AutoresearchError('direction must be lower or higher', 'AUTORESEARCH_INVALID_ARGS')
    }
    const isolation = this.getIsolation(input.isolationMode)
    if (!isolation.isGitRepo(workCwd)) {
      throw new AutoresearchError(
        'research directory is not a git repository; run git init there (or set workingDir in .auto/config.json to a repo) first',
        'AUTORESEARCH_NOT_GIT_REPO',
      )
    }
    if (input.evaluator !== undefined) {
      // Fail loud when a requested evaluator is not registered.
      this.getEvaluator(input.evaluator)
    }
    const state = this.getState(projectCwd)
    const segment = state.segment + 1
    const name = input.name?.trim() || 'autoresearch'
    const configEntry: LedgerConfig = {
      type: 'config',
      segment,
      name,
      metricName,
      direction,
      createdAt: new Date().toISOString(),
      ...input.metricUnit !== undefined && input.metricUnit.length > 0 ? { metricUnit: input.metricUnit } : {},
      ...input.isolationMode !== undefined ? { isolationMode: input.isolationMode } : {},
      ...input.evaluator !== undefined ? { evaluator: input.evaluator } : {},
    }
    appendLedgerEntry(workCwd, configEntry)
    patchSessionConfig(projectCwd, {
      benchmarkHashes: currentBenchmarkHashes(workCwd),
      pendingChecksFailed: false,
    })
    this.dashboards.broadcast(workCwd)
    const branch = isolation.currentBranch(workCwd)
    const branchNote = branch && branch.startsWith('autoresearch/')
      ? ''
      : `\nnote: on branch "${branch || 'detached'}"; consider a dedicated branch (git checkout -b autoresearch/<tag>)`
    return {
      ok: true,
      segment,
      message: `experiment session "${name}" initialized (segment ${segment}). metric=${metricName} direction=${direction}${branchNote}`,
    }
  }

  /**
   * Execute the benchmark via the active evaluator with drift detection,
   * benchmark lock enforcement, correctness checks, and `before.*` hook execution.
   * @param projectCwd - project root directory.
   * @param input - command, repeat count, timeout override, and cancellation signal.
   * @returns aggregated benchmark metrics, checks result, output tail, and advisory notes.
   */
  async runExperiment(projectCwd: string, input: RunExperimentInput): Promise<Record<string, unknown>> {
    const workCwd = this.resolveWorkDir(projectCwd)
    const state = this.getState(projectCwd)
    const maxIter = state.maxIterations ?? this.resolvedConfig.maxIterations
    if (state.config && state.runs.length >= maxIter) {
      throw new AutoresearchError(
        `iteration cap (${maxIter}) reached for segment ${state.segment}; start a new segment with init_experiment or stop`,
        'AUTORESEARCH_ITERATION_CAP',
      )
    }
    const isolation = this.getIsolation(state.config?.isolationMode)
    const lastRun = state.lastRun
    if (lastRun && lastRun.status === 'crash' && isolation.isDirty(workCwd)) {
      throw new AutoresearchError(
        'audit: last run was crash with unrolled-back working-tree changes; revert first (or /autoresearch clear) before starting a new experiment',
        'AUTORESEARCH_CRASH_UNRESOLVED',
      )
    }
    const drift = checkBenchmarkDrift(projectCwd, workCwd)
    const driftWarn = drift.drift
      ? `benchmark_drift: ${drift.reason === 'measure' ? 'measure script' : 'checks script'} ${drift.deleted ? 'was deleted' : 'changed'} since session start, so metrics are no longer comparable. Start a new segment (init_experiment) or confirm the change.`
      : null
    const rawCommand = input.command.trim()
    if (!rawCommand) {
      throw new AutoresearchError('command is required', 'AUTORESEARCH_INVALID_ARGS')
    }
    const activeMeasure = findMeasureScript(workCwd)
    if (activeMeasure !== null && unwrapMeasureCommand(rawCommand, activeMeasure.name) === null) {
      throw new AutoresearchError(
        `.auto/${activeMeasure.name} exists; run_experiment only executes the benchmark script (e.g. "${activeMeasure.name}").`,
        'AUTORESEARCH_BENCHMARK_LOCKED',
      )
    }

    const repeat = Math.min(Math.max(Number(input.repeat) || 1, 1), 10)
    const timeoutMs = input.timeoutSeconds !== undefined && input.timeoutSeconds > 0
      ? input.timeoutSeconds * 1000
      : this.resolvedConfig.benchmarkTimeoutMs

    const before = await runBeforeHook(workCwd, state, state.runs.length + 1, this.resolvedConfig.hookTimeoutMs)
    const evaluator = this.getEvaluator(state.config?.evaluator)
    const evalResult = await evaluator.evaluate({
      workCwd,
      projectCwd,
      command: rawCommand,
      metricName: state.config?.metricName,
      timeoutMs,
      checksTimeoutMs: this.resolvedConfig.checksTimeoutMs,
      repeat,
      signal: input.signal,
    })

    patchSessionConfig(projectCwd, { pendingChecksFailed: evalResult.checks.failed === true })

    return {
      ok: true,
      repeat,
      ...repeat > 1 ? { runs: evalResult.runs, median_metric: evalResult.metric } : {},
      exit_code: evalResult.exit_code,
      signal: evalResult.signal,
      duration_ms: evalResult.duration_ms,
      timed_out: evalResult.timed_out,
      metrics: evalResult.metrics,
      metric: evalResult.metric,
      checks: evalResult.checks.ran
        ? {
          ran: true,
          failed: evalResult.checks.failed === true,
          exit_code: evalResult.checks.exit_code ?? null,
          output_tail: evalResult.checks.output_tail ?? '',
        }
        : { ran: false },
      output_tail: evalResult.output_tail,
      log_file: evalResult.log_file,
      ...before ? { before_steer: before.steer } : {},
      ...driftWarn ? { benchmark_drift: true, warning: driftWarn } : {},
      ...evalResult.metric != null && state.config
        ? { suggestion: `Use these values directly in log_experiment (metric: ${evalResult.metric})` }
        : {},
    }
  }

  /**
   * Audit and record an experiment result, committing on `keep` or rolling back
   * on non-`keep` / non-`noop`, then running `.auto/hooks/after.*`.
   * @param projectCwd - project root directory.
   * @param input - run status, metrics, description, ASI, constraints, and optional RSI lineage fields.
   * @returns recorded run summary with confidence, plateau, doom-loop, and next-action hint.
   */
  async logExperiment(projectCwd: string, input: LogExperimentInput): Promise<Record<string, unknown>> {
    const workCwd = this.resolveWorkDir(projectCwd)
    const state = this.getState(projectCwd)
    if (!state.config) {
      throw new AutoresearchError(
        'no active experiment session; call init_experiment first',
        'AUTORESEARCH_NO_SESSION',
      )
    }

    const status = input.status
    const metric = input.metric != null ? Number(input.metric) : null
    if ((metric === null || !Number.isFinite(metric)) && status !== 'crash') {
      throw new AutoresearchError(
        'metric must be a finite number (or use status=crash)',
        'AUTORESEARCH_INVALID_ARGS',
      )
    }
    const cfg = readSessionConfig(projectCwd)
    if (status === 'keep' && cfg.pendingChecksFailed === true) {
      throw new AutoresearchError(
        'the previous run failed correctness checks, so you cannot keep it; use status=checks_failed or discard',
        'AUTORESEARCH_CHECKS_FAILED',
      )
    }
    if (status === 'keep' && metric == null) {
      throw new AutoresearchError('keep requires a metric value', 'AUTORESEARCH_INVALID_ARGS')
    }

    const constraints = Array.isArray(input.constraints)
      ? input.constraints.filter(c => typeof c.name === 'string' && Number(c.maxPct) > 0)
      : []
    const constraintResults: ConstraintResult[] = []
    if (status === 'keep' && constraints.length > 0) {
      const baselineMetrics = state.runs[0]?.metrics ?? {}
      for (const c of constraints) {
        const value = input.metrics?.[c.name]
        const base = baselineMetrics[c.name]
        const limit = base != null && Number.isFinite(base) ? (base * Number(c.maxPct)) / 100 : null
        if (value == null || !Number.isFinite(value) || limit == null) {
          constraintResults.push({ name: c.name, status: 'skipped', reason: 'no baseline or value' })
          continue
        }
        const pass = value <= limit
        constraintResults.push({ name: c.name, status: pass ? 'pass' : 'fail', value, limit })
        if (!pass) {
          throw new AutoresearchError(
            `constraint violation: secondary metric ${c.name}=${value} exceeds limit ${limit} (maxPct ${c.maxPct} of baseline ${base}). Widen the constraint or use status=discard.`,
            'AUTORESEARCH_CONSTRAINT_VIOLATION',
          )
        }
      }
    }

    const entryPrelim: LedgerRun = {
      type: 'run',
      run: state.runs.length + 1,
      segment: state.segment,
      status,
      metric: status === 'crash' ? null : metric,
      commit: input.commit ?? null,
    }
    if (cfg.auditBypass !== true) {
      const violations = validateLedger([...state.runs, entryPrelim], state.config)
      if (violations.length > 0) {
        const v = violations[0]
        if (v !== undefined) {
          throw new AutoresearchError(
            `audit violation (${v.code}): ${v.message}`,
            'AUTORESEARCH_AUDIT_VIOLATION',
          )
        }
      }
    }

    const isolation = this.getIsolation(state.config.isolationMode)
    let commit: string | null = input.commit ?? null
    if (status === 'keep') {
      const hash = isolation.commit(workCwd, {
        description: input.description || '(no description)',
        result: { metric, metrics: input.metrics ?? null, asi: input.asi ?? null },
      })
      if (hash === null) {
        throw new AutoresearchError(
          'audit: keep with no changes to commit; make a real change first, or use status=noop',
          'AUTORESEARCH_AUDIT_VIOLATION',
        )
      }
      commit = hash
    } else if (status !== 'noop') {
      isolation.rollback(workCwd)
    }

    const entry: LedgerRun = {
      type: 'run',
      run: state.runs.length + 1,
      segment: state.segment,
      status,
      metric: status === 'crash' ? null : metric,
      description: input.description,
      commit,
      ...input.metrics !== undefined ? { metrics: input.metrics } : {},
      ...input.asi !== undefined ? { asi: input.asi } : {},
      ...status === 'checks_failed' ? { checksFailed: true } : {},
      ...input.parentRunId !== undefined ? { parentRunId: input.parentRunId } : {},
      ...input.worktree !== undefined ? { worktree: input.worktree } : {},
      ...input.branch !== undefined ? { branch: input.branch } : {},
      ...input.agentSessionId !== undefined ? { agentSessionId: input.agentSessionId } : {},
      ...input.evaluator !== undefined ? { evaluator: input.evaluator } : {},
      timestamp: new Date().toISOString(),
    }

    const confSnapshot = confidenceForSegment([...state.runs, entry], state.config.direction)
    if (confSnapshot !== null) {
      entry.confidence = {
        level: confSnapshot.level,
        value: Number(confSnapshot.confidence.toFixed(2)),
      }
    }

    appendLedgerEntry(workCwd, entry)
    patchSessionConfig(projectCwd, { pendingChecksFailed: false })
    this.dashboards.broadcast(workCwd)

    const nextState = this.getState(projectCwd)
    const after = await runAfterHook(workCwd, entry, nextState, this.resolvedConfig.hookTimeoutMs)

    const baseline = nextState.baseline
    const best = nextState.best
    const delta = metric != null && baseline != null
      ? (metric - baseline) * (nextState.config?.direction === 'higher' ? 1 : -1)
      : null
    const doom = detectDoomLoop(nextState.runs)
    const revisitWorthy = state.runs.some((r) => {
      if (r.status !== 'discard' && r.status !== 'checks_failed') return false
      const reason = r.asi?.rollback
      return typeof reason === 'string' && reason.trim().length > 0
    })

    let nextActionHint = 'pick the next hypothesis and run_experiment again'
    if (nextState.runs.length >= (nextState.maxIterations ?? this.resolvedConfig.maxIterations)) {
      nextActionHint = 'iteration cap reached; run init_experiment for a new segment, or /autoresearch off'
    } else if (doom !== null) {
      nextActionHint = 'doom loop detected (repeated/oscillating hypotheses); stop repeating and try a structurally different direction'
    } else if (nextState.consecutiveFailures >= nextState.failureThreshold) {
      nextActionHint = `consecutive failures reached (${nextState.consecutiveFailures}/${nextState.failureThreshold}); consider a different approach or stopping`
    } else if (nextState.plateau) {
      nextActionHint = 'plateau detected (last 5 runs improved < 1%); consider rerunning with repeat:3 to confirm, opening a new segment, or stopping'
    }

    return {
      ok: true,
      logged: true,
      run: entry.run,
      segment: nextState.segment,
      status,
      commit,
      metric,
      baseline,
      best,
      delta: delta != null ? Number(delta.toFixed(6)) : null,
      confidence: confSnapshot ? { level: confSnapshot.level, value: Number(confSnapshot.confidence.toFixed(2)) } : null,
      plateau: nextState.plateau,
      doom_loop: doom?.doomLoop ?? false,
      ...constraintResults.length > 0 ? { constraints: constraintResults } : {},
      ...after ? { after_steer: after.steer } : {},
      ...revisitWorthy ? { revisit_nudge: REVISIT_NUDGE } : {},
      next_action_hint: nextActionHint,
    }
  }

  /**
   * Render static HTML and ensure the per-workspace live SSE dashboard is running.
   * @param projectCwd - project root directory.
   * @returns dashboard file path, loopback URL, and experiment count.
   */
  async exportDashboard(projectCwd: string): Promise<{ ok: true; file: string; url: string; experiments: number; message: string }> {
    const workCwd = this.resolveWorkDir(projectCwd)
    const state = this.getState(projectCwd)
    const file = writeDashboard(workCwd, renderDashboard(state))
    const info = await this.dashboards.ensure(workCwd, projectCwd)
    return {
      ok: true,
      file,
      url: info.url,
      experiments: state.runs.length,
      message: `live dashboard at ${info.url} (auto-refreshes on each experiment); static copy at ${file}`,
    }
  }

  /**
   * Delete `.auto/log.jsonl` and reset pending checks state, keeping frozen scripts and charter.
   * @param projectCwd - project root directory.
   * @returns reset confirmation message.
   */
  clearExperiments(projectCwd: string): { ok: true; message: string } {
    const workCwd = this.resolveWorkDir(projectCwd)
    patchSessionConfig(projectCwd, { pendingChecksFailed: false })
    const paths = autoPaths(workCwd)
    if (!existsSync(paths.log)) {
      return { ok: true, message: 'no active session to clear' }
    }
    rmSync(paths.log, { force: true })
    this.dashboards.broadcast(workCwd)
    return { ok: true, message: 'cleared .auto/log.jsonl; start fresh with init_experiment' }
  }

  /**
   * Split kept experiment commits into clean, non-overlapping topic branches.
   * @param projectCwd - project root directory.
   * @param spec - inline groups specification.
   * @returns created branch names and base metadata.
   */
  finalizeExperiments(projectCwd: string, spec: FinalizeGroupsSpec): FinalizeResult {
    return finalizeExperiments(this.resolveWorkDir(projectCwd), spec)
  }

  /**
   * Load a `groups.json` file and split kept experiment commits into topic branches.
   * @param projectCwd - project root directory.
   * @param groupsJsonPath - absolute or project-relative path to `groups.json`.
   * @returns created branch names and base metadata.
   */
  finalizeFromFile(projectCwd: string, groupsJsonPath: string): FinalizeResult {
    return finalizeFromFile(this.resolveWorkDir(projectCwd), groupsJsonPath)
  }
}
