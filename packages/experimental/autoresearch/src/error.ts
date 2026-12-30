/**
 * Typed error definitions for `@muou000/dsh-autoresearch`.
 * @module @muou000/dsh-autoresearch/error
 */

import { HarnessError } from '@deepseek-ai/dsh-llm'

/** Stable machine-routable error codes emitted by autoresearch. */
export type AutoresearchErrorCode =
  | 'AUTORESEARCH_INVALID_ARGS'
  | 'AUTORESEARCH_NO_SESSION'
  | 'AUTORESEARCH_NOT_GIT_REPO'
  | 'AUTORESEARCH_AUDIT_VIOLATION'
  | 'AUTORESEARCH_CHECKS_FAILED'
  | 'AUTORESEARCH_CONSTRAINT_VIOLATION'
  | 'AUTORESEARCH_BENCHMARK_LOCKED'
  | 'AUTORESEARCH_ITERATION_CAP'
  | 'AUTORESEARCH_SEGMENT_STOPPED'
  | 'AUTORESEARCH_MEASUREMENT_MISMATCH'
  | 'AUTORESEARCH_CRASH_UNRESOLVED'
  | 'AUTORESEARCH_FINALIZE_FAILED'
  | 'AUTORESEARCH_WORKTREE_REQUIRED'
  | 'AUTORESEARCH_WORKTREE_FAILED'
  | 'AUTORESEARCH_UNAVAILABLE'

/** Structured error thrown by autoresearch services, tools, and guards. */
export class AutoresearchError extends HarnessError {
  declare readonly code: AutoresearchErrorCode
}
