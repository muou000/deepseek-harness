/**
 * Programmatic helpers for experiment files, metrics, isolation, and dashboards.
 * @module @muou000/dsh-autoresearch/api
 */

export { resolveConfig } from './service.ts'
export { AUTORESEARCH_TOOL_NAMES } from './tools.ts'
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
