/**
 * Shared domain types and extension seams for `@muou000/dsh-autoresearch`.
 *
 * Compatible with `.auto/log.jsonl` from the standalone autoresearch plugin,
 * with optional DAG, worktree, agent, and evaluator fields reserved for
 * multi-agent and recursive self-improvement (RSI) extensions.
 *
 * @module @muou000/dsh-autoresearch/types
 */

/** Optimization direction for the primary metric. */
export type Direction = 'lower' | 'higher'

/** Execution isolation strategy recorded on a segment config. */
export type IsolationMode = 'in-place' | 'worktree'

/** `config` row written by `init_experiment` — starts a new segment. */
export interface LedgerConfig {
  type: 'config'
  segment: number
  name: string
  metricName: string
  metricUnit?: string
  direction: Direction
  /** Inclusive threshold for the retained metric, including the baseline. */
  target?: number
  /** Git revision and branch at the start of this segment. */
  baseCommit?: string
  baseBranch?: string
  /** Relative benchmark paths and their content digests, fixed at initialization. */
  benchmark?: Record<string, string>
  createdAt?: string
  /** Optional isolation mode reserved for worktree-per-trial and RSI runs. */
  isolationMode?: IsolationMode
  /** Optional evaluator id used by this segment. */
  evaluator?: string
}

/** Terminal outcome for one experiment iteration. */
export type RunStatus = 'keep' | 'discard' | 'crash' | 'checks_failed' | 'noop'

/** Actionable Side Information that survives a working-tree revert. */
export interface Asi {
  hypothesis?: string
  next_action_hint?: string
  rollback?: string
  revisits_run?: number
  [key: string]: unknown
}

/** Confidence snapshot persisted on run rows by `log_experiment`. */
export interface ConfidenceSnapshot {
  level: Confidence['level']
  value: number
}

/** `run` row written by `log_experiment`. */
export interface LedgerRun {
  type: 'run'
  run: number
  /** Re-derived by `rebuildState`; optional for hand-written legacy rows. */
  segment?: number
  status: RunStatus
  /** The final decision explicitly closes this segment. */
  finished?: boolean
  /** Measurement that supplied this row's metrics. */
  measurementId?: string
  /** Git revision before the candidate was committed or reverted. */
  measuredCommit?: string
  metric: number | null
  metrics?: Record<string, number>
  description?: string
  commit?: string | null
  checksFailed?: boolean
  failedGuard?: boolean
  /** Confidence snapshot computed when the run was recorded. */
  confidence?: ConfidenceSnapshot | null
  asi?: Asi | null
  timestamp?: string
  /** Optional parent run id for DAG / branching search trees. */
  parentRunId?: number | null
  /** Optional worktree path for isolated trials. */
  worktree?: string | null
  /** Optional Git branch name for isolated trials. */
  branch?: string | null
  /** Optional DSH Session id of the agent that produced this trial. */
  agentSessionId?: string | null
  /** Optional evaluator id that scored this trial. */
  evaluator?: string | null
  /** Merged in by `rebuildState`: the config entry this run belongs to. */
  config?: LedgerConfig | null
}

/** `hook` row written by the iteration-hook logger. */
export interface LedgerHook {
  type: 'hook'
  stage: 'before' | 'after'
  exit_code: number | null
  duration_ms: number
  stdout_bytes: number
  timed_out: boolean
}

/** Discriminated union of all append-only ledger rows. */
export type LedgerEntry = LedgerConfig | LedgerRun | LedgerHook

/**
 * Partial run record used to count attempts and evaluate stopping conditions.
 */
export interface RunLike {
  type?: 'run'
  run?: number
  segment?: number
  status?: string
  metric?: number | null
  description?: string
  commit?: string | null
  asi?: Asi | null
}

/** MAD-based noise-floor confidence reading. */
export interface Confidence {
  confidence: number
  level: 'red' | 'yellow' | 'green'
}

/** Session state reconstructed by replaying `.auto/log.jsonl`. */
export interface AutoresearchSessionState {
  config: LedgerConfig | null
  segment: number
  runs: LedgerRun[]
  baseline: number | null
  best: number | null
  lastRunChecksFailed: boolean
  lastRun: LedgerRun | null
  totalExperiments: number
  consecutiveFailures: number
  confidence: Confidence | null
  plateau: boolean
  maxIterations?: number
  failureThreshold: number
}

export type { AutoresearchSessionState as SessionState }

/** Per-project overrides stored in `.auto/config.json`. */
export interface SessionConfig {
  maxIterations?: number
  consecutiveFailures?: number
  workingDir?: string
  autoresearchOff?: boolean
  isolationMode?: IsolationMode
  benchmarkHashes?: { measure: string | null; checks: string | null } | null
  [key: string]: unknown
}

/** Git worktree inspection snapshot for a repository or linked checkout. */
export interface WorktreeInfo {
  readonly path: string
  readonly repositoryRoot: string
  readonly isLinkedWorktree: boolean
  readonly branch: string
  readonly commit: string
}

/** Result of ensuring a Session works inside an isolated linked Git worktree. */
export interface WorktreeSessionResult {
  readonly path: string
  readonly branch: string
  readonly baseCommit?: string
  readonly repositoryRoot: string
  readonly created: boolean
  readonly backend: 'dsh-worktree' | 'git-worktree' | 'existing'
  readonly syncedFiles: readonly string[]
}

/** Result of leaving a linked Git worktree back to its source checkout. */
export interface WorktreeExitResult {
  readonly path: string
  readonly branch: string
  readonly repositoryRoot: string
  readonly backend: 'dsh-worktree' | 'git-worktree'
}

/** One secondary-metric upper-bound constraint enforced on `keep`. */
export interface MetricConstraint {
  name: string
  maxPct: number
}

/** Outcome of evaluating one secondary-metric constraint. */
export interface ConstraintResult {
  name: string
  status: 'pass' | 'fail' | 'skipped'
  value?: number
  limit?: number
  reason?: string
}

/** One topic-branch group for `finalizeExperiments`. */
export interface FinalizeGroup {
  title: string
  body?: string
  last_commit: string
  slug: string
}

/** Input specification for splitting kept commits into topic branches. */
export interface FinalizeGroupsSpec {
  base?: string
  goal?: string
  groups: FinalizeGroup[]
}

/** Outcome returned by `finalizeExperiments`. */
export interface FinalizeResult {
  ok: true
  branches: string[]
  base: string
  goal: string
  originalBranch: string
  mergeBase: string
}

/** Request passed to an {@link AutoresearchEvaluator}. */
export interface EvaluatorRequest {
  readonly workCwd: string
  readonly projectCwd: string
  readonly command: string
  /** Absolute frozen script selected by the service for the built-in evaluator. */
  readonly measurePath?: string | undefined
  readonly metricName: string | undefined
  readonly timeoutMs: number
  readonly checksTimeoutMs: number
  readonly repeat: number
  readonly signal?: AbortSignal | undefined
}

/** Outcome of a single benchmark invocation inside an evaluator. */
export interface EvaluatorRunRecord {
  readonly run: number
  readonly exit_code: number | null
  readonly signal: NodeJS.Signals | null
  readonly duration_ms: number
  readonly timed_out: boolean
  readonly metrics: Record<string, number>
  readonly metric: number | null
}

/** Correctness-gate result produced by an evaluator. */
export interface EvaluatorChecksOutcome {
  readonly ran: boolean
  readonly failed?: boolean
  readonly exit_code?: number | null
  readonly duration_ms?: number
  readonly output_tail?: string
}

/** Aggregated evaluation output from an {@link AutoresearchEvaluator}. */
export interface EvaluatorResult {
  readonly runs: EvaluatorRunRecord[]
  readonly exit_code: number | null
  readonly signal: NodeJS.Signals | null
  readonly duration_ms: number
  readonly timed_out: boolean
  readonly metrics: Record<string, number>
  readonly metric: number | null
  readonly checks: EvaluatorChecksOutcome
  readonly output_tail: string
  readonly log_file: string | null
}

/**
 * Capability seam for benchmark evaluation. The default shell-script provider
 * executes `.auto/measure.*` and `.auto/checks.*`; Phase 2/3 providers can run
 * DSH benchmarks or child-DSH evaluations behind the same interface.
 */
export interface AutoresearchEvaluator {
  readonly id: string
  evaluate(request: EvaluatorRequest): Promise<EvaluatorResult>
}

/**
 * Capability seam for experiment workspace isolation and commit/revert. The
 * default provider operates in place on a single Git checkout; Phase 2/3
 * providers can isolate each trial in a Git worktree.
 */
export interface AutoresearchWorkspaceIsolation {
  readonly id: string
  isGitRepo(cwd: string): boolean
  isDirty(cwd: string): boolean
  currentBranch(cwd: string): string
  shortHash(cwd: string): string
  commit(cwd: string, payload: { description: string; result: unknown }): string | null
  rollback(cwd: string): void
  inspectWorktree?(cwd: string): WorktreeInfo | null
}

/** Frozen-file hashes for benchmark drift detection. */
export interface BenchmarkHashes {
  measure: string | null
  checks: string | null
}

/** Result of checking frozen benchmark files for modifications or deletion. */
export interface BenchmarkDriftResult {
  drift: boolean
  reason: 'measure' | 'checks' | 'recorded' | null
  deleted: boolean
  hashes: BenchmarkHashes
}

/** Result of one iteration hook execution. */
export interface HookOutcome {
  exitCode: number | null
  timedOut: boolean
  stdout: string
  stderr: string
  durationMs: number
  spawnError?: string
}

/** Raw command execution result before metric aggregation. */
export interface CommandOutcome {
  exitCode: number | null
  signal: NodeJS.Signals | null
  durationMs: number
  /** Full output while under the spill threshold, otherwise only captured `METRIC ` lines. */
  output: string
  /** Full output while under the spill threshold, otherwise a bounded tail buffer. */
  outputTail: string
  logFile: string | null
  timedOut: boolean
}
