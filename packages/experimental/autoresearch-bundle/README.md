---
description: "Autonomous metric-driven experiment loop bundle for DeepSeek Harness."
kind: "package-bundle"
---

# @muou000/dsh-autoresearch-bundle

## Summary

Optional profile bundle that mounts `@muou000/dsh-autoresearch` (`cordis.patch.yml`). It ships switched off so profiles opt in explicitly via Plugins or `--patch`.

## Table of Contents

- [Use this package](#use-this-package)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

<a id="use-this-package"></a>
## Use this package

Enable **Autoresearch** in Plugins, or pass `--patch packages/experimental/autoresearch-bundle/cordis.patch.yml` to `dsh`.

<a id="model-experience"></a>
## Model Experience

Indirectly, through [`@muou000/dsh-autoresearch`](../autoresearch/README.md).

#### KV Cache effect

The bundle layer contributes no request content directly; `@muou000/dsh-autoresearch` owns tool schemas and injected messages.

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

- Bundles `@muou000/dsh-autoresearch` with built-in linked-worktree isolation (delegating automatically to `@deepseek-ai/dsh-experimental-worktree` when mounted, with native `git worktree` fallback). Separate DSH evaluator plugins will be composed as additional layers.
