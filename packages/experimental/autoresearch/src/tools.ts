/**
 * Native model-facing autoresearch tools registered on `ctx.tools`.
 * @module @muou000/dsh-autoresearch/tools
 */

import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { AutoresearchError } from './error.ts'

/** Canonical names of every model-facing experiment tool. */
export const AUTORESEARCH_TOOL_NAMES = [
  'init_experiment',
  'run_experiment',
  'log_experiment',
  'export_dashboard',
  'clear_experiments',
  'finalize_experiments',
] as const

function requireAgent(exec: ToolRunContext): NonNullable<ToolRunContext['agent']> {
  if (exec.agent === undefined) {
    throw new AutoresearchError(
      'autoresearch tools require an active Agent session',
      'AUTORESEARCH_UNAVAILABLE',
    )
  }
  return exec.agent
}

function requireProjectDir(ctx: Context, exec: ToolRunContext): string {
  return ctx.autoresearch.resolveProjectDir(requireAgent(exec))
}

function renderJson(_args: unknown, value: JsonValue): Array<{ type: 'text'; text: string }> {
  return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
}

/**
 * Register the six native autoresearch tools on `ctx.tools`.
 * @param ctx - plugin context providing `tools` and `autoresearch`.
 */
export function registerAutoresearchTools(ctx: Context): void {
  ctx.tools.register(defineTool({
    name: 'init_experiment',
    description:
      'Start or restart an autoresearch experiment segment. Call once per optimization target: name the session, the primary metric (parsed from `METRIC name=value` lines), optional unit and direction (lower/higher, default lower). `isolation_mode` defaults to `worktree`, creating or entering an isolated linked Git worktree when not already inside one; pass `in-place` to operate in the current checkout. Optional `worktree_name`, `worktree_from`, and `evaluator` customize worktree creation and registered providers. Writes the segment config to `.auto/log.jsonl`.',
    parameters: {
      name: { type: 'string', description: 'session name' },
      metric_name: { type: 'string', required: true, description: 'primary metric name, e.g. time_ms' },
      metric_unit: { type: 'string', description: 'optional unit: ms, s, kb, mb, ...' },
      direction: { type: 'string', enum: ['lower', 'higher'], description: 'lower is better (default) or higher is better' },
      isolation_mode: { type: 'string', enum: ['in-place', 'worktree'], description: 'workspace isolation mode (default worktree)' },
      worktree_name: { type: 'string', description: 'optional branch and directory name when entering or creating a worktree' },
      worktree_from: { type: 'string', description: 'optional base revision (commit, branch, or tag) when creating a new worktree' },
      evaluator: { type: 'string', description: 'optional registered evaluator id (default shell-script)' },
    },
    output: { schema: { type: 'json' }, render: renderJson },
    async execute(args, exec) {
      const agent = requireAgent(exec)
      return await ctx.autoresearch.initExperimentForAgent(agent, {
        name: args.name,
        metricName: args.metric_name,
        metricUnit: args.metric_unit,
        direction: args.direction,
        isolationMode: args.isolation_mode,
        worktreeName: args.worktree_name,
        worktreeFrom: args.worktree_from,
        evaluator: args.evaluator,
        signal: exec.signal,
      }) as JsonValue
    },
  }))

  ctx.tools.register(defineTool({
    name: 'run_experiment',
    description:
      'Run the benchmark command (repeat times when repeat>1, returning the median metric), time it, and parse `METRIC name=value` lines. If `.auto/measure.*` exists, ONLY that script may be run. If `.auto/checks.*` exists it runs once after a passing benchmark as correctness backpressure. Returns a bounded output tail (10 lines / 4KB) plus a spill log path when output overflows.',
    parameters: {
      command: { type: 'string', required: true, description: 'benchmark command to execute (must invoke .auto/measure.* when present)' },
      timeout_seconds: { type: 'number', description: 'override timeout in seconds' },
      repeat: { type: 'number', description: 'run the benchmark N times and return the median metric (1-10, default 1)' },
    },
    output: { schema: { type: 'json' }, render: renderJson },
    async execute(args, exec) {
      const projectCwd = requireProjectDir(ctx, exec)
      return await ctx.autoresearch.runExperiment(projectCwd, {
        command: args.command,
        timeoutSeconds: args.timeout_seconds,
        repeat: args.repeat,
        signal: exec.signal,
      }) as JsonValue
    },
  }))

  ctx.tools.register(defineTool({
    name: 'log_experiment',
    description:
      'Record one experiment outcome in `.auto/log.jsonl`. `keep` auto-commits with the `experiment:` prefix; `discard`/`crash`/`checks_failed` roll back working-tree changes while preserving `.auto/`. Returns baseline/best/delta/confidence/plateau/doom_loop and next-action hint.',
    parameters: {
      status: { type: 'string', required: true, enum: ['keep', 'discard', 'crash', 'checks_failed', 'noop'] },
      description: { type: 'string', required: true, description: 'one-line summary of the hypothesis and change' },
      metric: { type: 'number', description: 'primary metric value from run_experiment (omit for crash)' },
      metrics: { type: 'object', additionalProperties: true, description: 'optional secondary metrics map' },
      constraints: {
        type: 'array',
        description: 'optional hard upper bounds on secondary metrics when keeping, e.g. [{name: "memory_mb", maxPct: 105}]',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            name: { type: 'string', required: true },
            maxPct: { type: 'number', required: true },
          },
        },
      },
      asi: {
        type: 'object',
        additionalProperties: true,
        description: 'Actionable Side Information that survives rollback: {hypothesis, next_action_hint, rollback, revisits_run}',
      },
      commit: { type: 'string', description: 'optional commit hash; ignored on keep (real hash is filled in)' },
      parent_run_id: { type: 'integer', description: 'optional parent run id for DAG / branching trials' },
      worktree: { type: 'string', description: 'optional worktree path for isolated trials' },
      branch: { type: 'string', description: 'optional Git branch name for isolated trials' },
    },
    output: { schema: { type: 'json' }, render: renderJson },
    async execute(args, exec) {
      const projectCwd = requireProjectDir(ctx, exec)
      return await ctx.autoresearch.logExperiment(projectCwd, {
        status: args.status,
        description: args.description,
        metric: args.metric,
        metrics: args.metrics as Record<string, number> | undefined,
        constraints: args.constraints,
        asi: args.asi,
        commit: args.commit,
        parentRunId: args.parent_run_id,
        worktree: args.worktree,
        branch: args.branch,
        agentSessionId: exec.agent?.id,
      }) as JsonValue
    },
  }))

  ctx.tools.register(defineTool({
    name: 'export_dashboard',
    description:
      'Render `.auto/log.jsonl` into a self-contained static HTML dashboard (`autoresearch-dashboard.html`) and start a loopback live SSE dashboard server for this workspace.',
    parameters: {},
    output: { schema: { type: 'json' }, render: renderJson },
    async execute(_args, exec) {
      const projectCwd = requireProjectDir(ctx, exec)
      return await ctx.autoresearch.exportDashboard(projectCwd) as JsonValue
    },
  }))

  ctx.tools.register(defineTool({
    name: 'clear_experiments',
    description:
      'Delete `.auto/log.jsonl` and reset experiment history while keeping `.auto/measure.*`, `.auto/checks.*`, and `.auto/prompt.md`.',
    parameters: {},
    output: { schema: { type: 'json' }, render: renderJson },
    execute(_args, exec) {
      const projectCwd = requireProjectDir(ctx, exec)
      return Promise.resolve(ctx.autoresearch.clearExperiments(projectCwd) as JsonValue)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'finalize_experiments',
    description:
      'Split kept experiment commits on the current feature branch into clean, non-overlapping topic branches (`autoresearch/<goal>/NN-<slug>`). Supply either `groups_json_path` or inline `base`, `goal`, and `groups`.',
    parameters: {
      groups_json_path: { type: 'string', description: 'path to a groups.json file relative to the project directory or absolute' },
      base: { type: 'string', description: 'trunk branch name (default main)' },
      goal: { type: 'string', description: 'short goal slug for branch names (default experiment)' },
      groups: {
        type: 'array',
        description: 'ordered non-overlapping commit groups',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            title: { type: 'string', required: true },
            body: { type: 'string' },
            last_commit: { type: 'string', required: true },
            slug: { type: 'string', required: true },
          },
        },
      },
    },
    output: { schema: { type: 'json' }, render: renderJson },
    execute(args, exec) {
      const projectCwd = requireProjectDir(ctx, exec)
      if (args.groups_json_path !== undefined && args.groups_json_path.trim().length > 0) {
        const res = ctx.autoresearch.finalizeFromFile(projectCwd, args.groups_json_path)
        return Promise.resolve({
          ok: res.ok,
          branches: res.branches,
          base: res.base,
          goal: res.goal,
          originalBranch: res.originalBranch,
          mergeBase: res.mergeBase,
        })
      }
      if (!args.groups || args.groups.length === 0) {
        return Promise.reject(new AutoresearchError(
          'provide either groups_json_path or a non-empty groups array',
          'AUTORESEARCH_INVALID_ARGS',
        ))
      }
      const res = ctx.autoresearch.finalizeExperiments(projectCwd, {
        ...args.base !== undefined ? { base: args.base } : {},
        ...args.goal !== undefined ? { goal: args.goal } : {},
        groups: args.groups,
      })
      return Promise.resolve({
        ok: res.ok,
        branches: res.branches,
        base: res.base,
        goal: res.goal,
        originalBranch: res.originalBranch,
        mergeBase: res.mergeBase,
      })
    },
  }))
}
