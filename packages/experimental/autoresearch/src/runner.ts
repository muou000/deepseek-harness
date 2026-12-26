/**
 * Cross-platform benchmark runner, script dispatcher, drift detector, and iteration hooks.
 * @module @muou000/dsh-autoresearch/runner
 */

import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, extname, join } from 'node:path'
import { median, parseMetricLines } from './experiment.ts'
import { appendLedgerEntry, readSessionConfig, patchSessionConfig } from './ledger.ts'
import { findChecksScript, findIterationHook, findMeasureScript } from './paths.ts'
import type {
  AutoresearchEvaluator,
  BenchmarkDriftResult,
  BenchmarkHashes,
  CommandOutcome,
  EvaluatorChecksOutcome,
  EvaluatorRequest,
  EvaluatorResult,
  EvaluatorRunRecord,
  HookOutcome,
  LedgerRun,
  SessionState,
} from './types.ts'

const LLM_MAX_LINES = 10
const LLM_MAX_BYTES = 4096
const SPILL_THRESHOLD_BYTES = 2 * 1024 * 1024
const TAIL_CAP_BYTES = 64 * 1024
const MAX_METRIC_LINES = 1000
const KILL_GRACE_MS = 5_000
const HOOK_MAX_BYTES = 8 * 1024

let cachedGitBash: string | undefined

/**
 * Resolve a usable bash executable, preferring Git Bash over WSL on Windows.
 * @returns path or command name for bash.
 */
export function resolveBashExecutable(): string {
  if (process.platform !== 'win32') return 'bash'
  if (cachedGitBash !== undefined) return cachedGitBash
  const envBash = process.env.GIT_BASH?.trim()
  const candidates: string[] = []
  if (envBash) candidates.push(envBash)
  let execPath: string | null = null
  try {
    execPath = execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim()
  } catch (_noGitExecPath) {
    // Fall through to standard install locations.
  }
  if (execPath) {
    // Typical layout: <git-root>\mingw64\libexec\git-core → <git-root>\bin\bash.exe
    candidates.push(join(dirname(dirname(dirname(execPath))), 'bin', 'bash.exe'))
    candidates.push(join(dirname(dirname(execPath)), 'bin', 'bash.exe'))
  }
  candidates.push(
    'C:\\Program Files\\Git\\bin\\bash.exe',
    'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
    'D:\\msys64\\usr\\bin\\bash.exe',
  )
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      cachedGitBash = candidate
      return candidate
    }
  }
  cachedGitBash = 'bash'
  return cachedGitBash
}

function resolvePwshExecutable(): string {
  if (process.platform !== 'win32') return 'pwsh'
  try {
    execFileSync('pwsh', ['-NoProfile', '-Command', '$true'], { stdio: 'ignore' })
    return 'pwsh'
  } catch (_noPwshCore) {
    return 'powershell.exe'
  }
}

/**
 * Build a command + argv invocation for a script file based on its extension.
 * @param scriptPath - absolute path to the script.
 * @returns executable and argument list.
 */
export function scriptInvocation(scriptPath: string): { file: string; args: string[] } {
  const ext = extname(scriptPath).toLowerCase()
  switch (ext) {
    case '.ps1':
      return {
        file: resolvePwshExecutable(),
        args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
      }
    case '.mjs':
    case '.js':
    case '.ts':
      return { file: process.execPath, args: [scriptPath] }
    case '.cmd':
    case '.bat':
      return { file: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', scriptPath] }
    default:
      return { file: resolveBashExecutable(), args: [scriptPath] }
  }
}

function commandInvocation(command: string): { file: string; args: string[] } {
  const trimmed = command.trim()
  if (process.platform !== 'win32') {
    return { file: 'bash', args: ['-c', trimmed] }
  }
  // If the command explicitly invokes bash or a `.sh` script, prefer Git Bash so
  // POSIX benchmark scripts work seamlessly on Windows.
  if (/^(?:env\s+|time\s+|[a-z_][a-z0-9_]*=\S*\s+)*(?:bash\b|sh\b|\S+\.sh(?:\s|$))/i.test(trimmed)) {
    return { file: resolveBashExecutable(), args: ['-c', trimmed] }
  }
  if (/^node\s+([\w./\\:=+ \t-]+)$/i.test(trimmed)) {
    return { file: process.execPath, args: trimmed.split(/\s+/).slice(1) }
  }
  if (/^(?:node|tsx)\b/i.test(trimmed)) {
    return { file: resolvePwshExecutable(), args: ['-NoProfile', '-Command', trimmed] }
  }
  if (/^(?:pwsh|powershell)(?:\.exe)?\b/i.test(trimmed)) {
    return { file: resolvePwshExecutable(), args: ['-NoProfile', '-Command', trimmed] }
  }
  return { file: resolvePwshExecutable(), args: ['-NoProfile', '-Command', trimmed] }
}

/**
 * Truncate command output to at most `maxLines` trailing lines and `maxBytes` UTF-8 bytes.
 * @param text - raw text output.
 * @param maxLines - maximum trailing lines to keep.
 * @param maxBytes - maximum UTF-8 bytes to keep.
 * @returns bounded output tail.
 */
export function truncateTail(
  text: unknown,
  maxLines: number = LLM_MAX_LINES,
  maxBytes: number = LLM_MAX_BYTES,
): string {
  const raw = typeof text === 'string'
    ? text
    : text == null
      ? ''
      : typeof text === 'number' || typeof text === 'boolean'
        ? String(text)
        : JSON.stringify(text)
  const lines = raw.split('\n')
  let out = lines.slice(-maxLines).join('\n')
  if (Buffer.byteLength(out, 'utf8') > maxBytes) {
    out = Buffer.from(out, 'utf8').subarray(0, maxBytes).toString('utf8')
  }
  return out
}

function killProcessTree(pid: number | undefined, force: boolean): void {
  if (pid === undefined) return
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' })
    } catch (_alreadyGone) {
      // Process may have exited before taskkill ran.
    }
    return
  }
  try {
    process.kill(-pid, force ? 'SIGKILL' : 'SIGTERM')
  } catch (_alreadyGone) {
    // Process group may have exited already.
  }
}

function spawnCollected(
  cwd: string,
  file: string,
  args: readonly string[],
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<CommandOutcome> {
  return new Promise((resolve) => {
    const started = Date.now()
    const proc = spawn(file, [...args], {
      cwd,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })

    const chunks: Buffer[] = []
    let totalBytes = 0
    let logFile: string | null = null
    const tail: Buffer[] = []
    let tailBytes = 0
    const metricLines: string[] = []
    let carry = ''
    let settled = false
    let didTimeout = false
    let killTimer: NodeJS.Timeout | null = null

    const onData = (d: Buffer): void => {
      totalBytes += d.length
      if (!logFile) {
        chunks.push(d)
        if (totalBytes > SPILL_THRESHOLD_BYTES) {
          logFile = join(tmpdir(), `dsh-autoresearch-${process.pid}-${Date.now()}.log`)
          writeFileSync(logFile, Buffer.concat(chunks))
          chunks.length = 0
        }
      } else {
        try {
          appendFileSync(logFile, d)
        } catch (_spillWriteFailed) {
          // Spill failure should not abort metric capture.
        }
      }
      tail.push(d)
      tailBytes += d.length
      while (tailBytes > TAIL_CAP_BYTES && tail.length > 0) {
        const excess = tailBytes - TAIL_CAP_BYTES
        const first = tail[0]
        if (!first) break
        if (first.length <= excess) {
          tailBytes -= first.length
          tail.shift()
        } else {
          tail[0] = first.subarray(excess)
          tailBytes -= excess
        }
      }
      carry += d.toString('utf8')
      const lines = carry.split('\n')
      carry = lines.pop() ?? ''
      if (carry.length > TAIL_CAP_BYTES) carry = carry.slice(-TAIL_CAP_BYTES)
      for (const line of lines) {
        if (metricLines.length < MAX_METRIC_LINES && line.startsWith('METRIC ')) {
          metricLines.push(line)
        }
      }
    }

    const terminate = (timedOut: boolean): void => {
      if (timedOut) didTimeout = true
      killProcessTree(proc.pid, false)
      if (process.platform !== 'win32' && killTimer === null) {
        killTimer = setTimeout(() => {
          killProcessTree(proc.pid, true)
        }, KILL_GRACE_MS)
      }
    }

    const onAbort = (): void => {
      terminate(false)
    }

    const timer = setTimeout(() => {
      terminate(true)
    }, timeoutMs)

    if (signal) {
      if (signal.aborted) onAbort()
      else signal.addEventListener('abort', onAbort, { once: true })
    }

    const finish = (code: number | null, exitSignal: NodeJS.Signals | null, fallbackOutput = ''): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (killTimer) clearTimeout(killTimer)
      if (signal) signal.removeEventListener('abort', onAbort)
      const full = fallbackOutput || Buffer.concat(chunks).toString('utf8')
      resolve({
        exitCode: code,
        signal: exitSignal,
        durationMs: Date.now() - started,
        output: logFile ? metricLines.join('\n') : full,
        outputTail: logFile ? Buffer.concat(tail).toString('utf8') : full,
        logFile,
        timedOut: didTimeout,
      })
    }

    proc.stdout.on('data', onData)
    proc.stderr.on('data', onData)
    proc.on('close', (code, exitSignal) => {
      finish(code, exitSignal)
    })
    proc.on('error', (err) => {
      finish(null, null, err.message)
    })
  })
}

/**
 * Execute a benchmark command string in `cwd` with cross-platform process-tree termination.
 * @param cwd - effective research directory.
 * @param command - command line to run.
 * @param timeoutMs - wall-clock timeout in milliseconds.
 * @param signal - optional abort signal.
 * @returns raw execution outcome.
 */
export function runCommand(
  cwd: string,
  command: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<CommandOutcome> {
  const { file, args } = commandInvocation(command)
  return spawnCollected(cwd, file, args, timeoutMs, signal)
}

/**
 * Execute a script file in `cwd` using the runner appropriate for its extension.
 * @param cwd - effective research directory.
 * @param scriptPath - absolute path to the script.
 * @param timeoutMs - wall-clock timeout in milliseconds.
 * @param signal - optional abort signal.
 * @returns raw execution outcome.
 */
export function runScript(
  cwd: string,
  scriptPath: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<CommandOutcome> {
  const { file, args } = scriptInvocation(scriptPath)
  return spawnCollected(cwd, file, args, timeoutMs, signal)
}

/**
 * Create the default shell/script benchmark evaluator provider.
 * Runs the command `repeat` times, computes per-metric medians, and executes
 * `.auto/checks.*` once after a passing benchmark.
 * @returns default {@link AutoresearchEvaluator}.
 */
export function createShellScriptEvaluator(): AutoresearchEvaluator {
  return {
    id: 'shell-script',
    async evaluate(request: EvaluatorRequest): Promise<EvaluatorResult> {
      const repeat = Math.min(Math.max(request.repeat || 1, 1), 10)
      const runs: EvaluatorRunRecord[] = []
      let last: CommandOutcome | null = null

      for (let i = 0; i < repeat; i++) {
        last = await runCommand(request.workCwd, request.command, request.timeoutMs, request.signal)
        const { metrics, primary } = parseMetricLines(last.output, request.metricName)
        runs.push({
          run: i + 1,
          exit_code: last.exitCode,
          signal: last.signal,
          duration_ms: last.durationMs,
          timed_out: last.timedOut,
          metrics,
          metric: primary ?? null,
        })
      }

      if (last === null) {
        return {
          runs,
          exit_code: null,
          signal: null,
          duration_ms: 0,
          timed_out: false,
          metrics: {},
          metric: null,
          checks: { ran: false },
          output_tail: '',
          log_file: null,
        }
      }

      let checks: EvaluatorChecksOutcome = { ran: false }
      const checksScript = findChecksScript(request.workCwd)
      if (checksScript !== null && last.exitCode === 0) {
        const res = await runScript(request.workCwd, checksScript.path, request.checksTimeoutMs, request.signal)
        checks = {
          ran: true,
          failed: res.exitCode !== 0,
          exit_code: res.exitCode,
          duration_ms: res.durationMs,
          output_tail: truncateTail(res.outputTail, 80, LLM_MAX_BYTES),
        }
      }

      const values = runs
        .map(r => r.metric)
        .filter((v): v is number => v != null && Number.isFinite(v))
      const medianMetric = repeat > 1 && values.length > 0
        ? median(values)
        : (runs[0]?.metric ?? null)

      const metricNames = new Set<string>()
      for (const r of runs) {
        for (const key of Object.keys(r.metrics)) metricNames.add(key)
      }
      const aggMetrics: Record<string, number> = {}
      for (const name of metricNames) {
        const samples = runs
          .map(r => r.metrics[name])
          .filter((v): v is number => v != null && Number.isFinite(v))
        const med = samples.length > 0 ? median(samples) : null
        if (med != null) aggMetrics[name] = med
      }

      return {
        runs,
        exit_code: last.exitCode,
        signal: last.signal,
        duration_ms: last.durationMs,
        timed_out: last.timedOut,
        metrics: aggMetrics,
        metric: medianMetric,
        checks,
        output_tail: truncateTail(last.outputTail),
        log_file: last.logFile,
      }
    },
  }
}

function sha256File(file: string | null): string | null {
  if (file === null || !existsSync(file)) return null
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

/**
 * Compute SHA-256 hashes of the active frozen benchmark and checks scripts.
 * @param workCwd - effective research directory.
 * @returns `{ measure, checks }` hash pair.
 */
export function currentBenchmarkHashes(workCwd: string): BenchmarkHashes {
  const measure = findMeasureScript(workCwd)
  const checks = findChecksScript(workCwd)
  return {
    measure: sha256File(measure?.path ?? null),
    checks: sha256File(checks?.path ?? null),
  }
}

/**
 * Detect whether frozen benchmark or checks scripts changed or were deleted since session start.
 * Records baseline hashes on first sighting without emitting a warning.
 * @param projectCwd - project root holding `.auto/config.json`.
 * @param workCwd - effective research directory holding `.auto/measure.*` and `.auto/checks.*`.
 * @returns drift check outcome.
 */
export function checkBenchmarkDrift(projectCwd: string, workCwd: string): BenchmarkDriftResult {
  const recorded = readSessionConfig(projectCwd).benchmarkHashes ?? null
  const current = currentBenchmarkHashes(workCwd)
  if (!recorded) {
    patchSessionConfig(projectCwd, { benchmarkHashes: current })
    return { drift: false, reason: 'recorded', deleted: false, hashes: current }
  }
  const merged: BenchmarkHashes = { ...recorded }
  let firstSeen = false
  for (const key of ['measure', 'checks'] as const) {
    if (recorded[key] == null && current[key] != null) {
      merged[key] = current[key]
      firstSeen = true
      continue
    }
    if (recorded[key] != null && current[key] == null) {
      return { drift: true, reason: key, deleted: true, hashes: current }
    }
    if (recorded[key] != null && recorded[key] !== current[key]) {
      return { drift: true, reason: key, deleted: false, hashes: current }
    }
  }
  if (firstSeen) patchSessionConfig(projectCwd, { benchmarkHashes: merged })
  return { drift: false, reason: firstSeen ? 'recorded' : null, deleted: false, hashes: current }
}

function isHookRunnable(file: string): boolean {
  if (!existsSync(file)) return false
  try {
    const st = statSync(file)
    if (!st.isFile()) return false
    if (process.platform === 'win32') return true
    return (st.mode & 0o111) !== 0
  } catch (_statFailed) {
    return false
  }
}

function runHookRaw(
  cwd: string,
  scriptPath: string,
  payload: unknown,
  timeoutMs: number,
): Promise<HookOutcome> {
  return new Promise((resolve) => {
    const started = Date.now()
    const { file, args } = scriptInvocation(scriptPath)
    const proc = spawn(file, args, { cwd, windowsHide: true })
    const chunks: Buffer[] = []
    let total = 0
    let stderrTail = ''
    let didTimeout = false
    let settled = false

    const finish = (outcome: HookOutcome): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(outcome)
    }

    proc.stdout.on('data', (d: Buffer) => {
      if (total < HOOK_MAX_BYTES) chunks.push(d.subarray(0, HOOK_MAX_BYTES - total))
      total += d.length
    })
    proc.stderr.on('data', (d: Buffer) => {
      if (stderrTail.length < 1024) {
        stderrTail += d.toString('utf8').slice(0, 1024 - stderrTail.length)
      }
    })
    const timer = setTimeout(() => {
      didTimeout = true
      killProcessTree(proc.pid, true)
    }, timeoutMs)

    proc.on('close', (code) => {
      finish({
        exitCode: code,
        timedOut: didTimeout,
        stdout: Buffer.concat(chunks).toString('utf8'),
        stderr: stderrTail,
        durationMs: Date.now() - started,
      })
    })
    proc.on('error', (err) => {
      finish({
        exitCode: null,
        timedOut: false,
        stdout: '',
        stderr: '',
        durationMs: Date.now() - started,
        spawnError: err.message,
      })
    })
    proc.stdin.on('error', () => {
      // Ignore EPIPE when a hook exits without reading stdin.
    })
    proc.stdin.write(`${JSON.stringify(payload)}\n`)
    proc.stdin.end()
  })
}

function steerFor(stage: string, r: HookOutcome, timeoutMs: number): string | null {
  if (r.spawnError) return `[${stage} hook failed to start: ${r.spawnError}]`
  if (r.timedOut) return `[${stage} hook timed out after ${timeoutMs / 1000}s]`
  if (r.exitCode !== 0) {
    const parts = [`[${stage} hook exited ${String(r.exitCode)}]`]
    if (r.stderr.trim()) parts.push(r.stderr.trim())
    return parts.join('\n')
  }
  const text = r.stdout.trim()
  return text || null
}

function hookSessionPayload(state: SessionState): Record<string, unknown> {
  return {
    metric_name: state.config?.metricName ?? null,
    direction: state.config?.direction ?? 'lower',
    baseline_metric: state.baseline ?? null,
    best_metric: state.best ?? null,
    run_count: state.runs.length,
  }
}

function logHookEntry(cwd: string, stage: 'before' | 'after', r: HookOutcome): void {
  appendLedgerEntry(cwd, {
    type: 'hook',
    stage,
    exit_code: r.exitCode,
    duration_ms: r.durationMs,
    stdout_bytes: Buffer.byteLength(r.stdout, 'utf8'),
    timed_out: r.timedOut,
  })
}

/**
 * Run `.auto/hooks/before.*` (fail-open) and append a `hook` ledger row.
 * @param workCwd - effective research directory.
 * @param state - current session state.
 * @param nextRun - 1-based number of the upcoming run.
 * @param timeoutMs - hook timeout in milliseconds.
 * @returns advisory steer text, or `null` when no hook ran or output was empty.
 */
export async function runBeforeHook(
  workCwd: string,
  state: SessionState,
  nextRun: number,
  timeoutMs: number,
): Promise<{ steer: string } | null> {
  const hook = findIterationHook(workCwd, 'before')
  if (hook === null || !isHookRunnable(hook)) return null
  const last = state.lastRun
    ? {
      run: state.lastRun.run,
      status: state.lastRun.status,
      metric: state.lastRun.metric,
      description: state.lastRun.description ?? null,
      asi: state.lastRun.asi ?? null,
    }
    : null
  const outcome = await runHookRaw(
    workCwd,
    hook,
    { event: 'before', cwd: workCwd, next_run: nextRun, last_run: last, session: hookSessionPayload(state) },
    timeoutMs,
  )
  logHookEntry(workCwd, 'before', outcome)
  const steer = steerFor('before', outcome, timeoutMs)
  return steer ? { steer } : null
}

/**
 * Run `.auto/hooks/after.*` (fail-open) and append a `hook` ledger row.
 * @param workCwd - effective research directory.
 * @param runEntry - run record that was just logged.
 * @param nextState - session state after recording `runEntry`.
 * @param timeoutMs - hook timeout in milliseconds.
 * @returns advisory steer text, or `null` when no hook ran or output was empty.
 */
export async function runAfterHook(
  workCwd: string,
  runEntry: LedgerRun,
  nextState: SessionState,
  timeoutMs: number,
): Promise<{ steer: string } | null> {
  const hook = findIterationHook(workCwd, 'after')
  if (hook === null || !isHookRunnable(hook)) return null
  const outcome = await runHookRaw(
    workCwd,
    hook,
    {
      event: 'after',
      cwd: workCwd,
      run_entry: {
        run: runEntry.run,
        status: runEntry.status,
        metric: runEntry.metric,
        description: runEntry.description ?? null,
        commit: runEntry.commit ?? null,
        asi: runEntry.asi ?? null,
      },
      session: hookSessionPayload(nextState),
    },
    timeoutMs,
  )
  logHookEntry(workCwd, 'after', outcome)
  const steer = steerFor('after', outcome, timeoutMs)
  return steer ? { steer } : null
}
