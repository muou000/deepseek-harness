---
description: "Autonomous metric-driven experiment loop bundle for DeepSeek Harness."
kind: "package-bundle"
---

# @muou000/dsh-autoresearch-bundle

English | [中文](README.zh.md)

## Summary

Optional profile bundle that mounts `@muou000/dsh-autoresearch` (`cordis.patch.yml`). It ships switched off so profiles opt in explicitly via Plugins or `--patch`.

## Table of Contents

- [Use this package](#use-this-package)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

Enable **Autoresearch** in Plugins, or pass `--patch packages/experimental/autoresearch-bundle/cordis.patch.yml` to `dsh`.

<a id="model-experience"></a>
## Model Experience

### Enabling the experiment loop

#### What the model sees

The [profile patch](cordis.patch.yml) mounts [`@muou000/dsh-autoresearch`](../autoresearch/README.md#model-experience). The plugin provides six tools. Progress is available in tool results and on explicit resume, not as a summary added to every step. The bundle adds no messages of its own.

#### Token effect

The disabled bundle adds no tokens. Enabling it adds tool definitions; calls add arguments and results. Automatic continuation prompts are off by default.

#### KV Cache effect

Enabling or disabling the tools can change the cached request prefix. The bundle does not rewrite earlier messages.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The bundle uses the linked-worktree isolation in `@muou000/dsh-autoresearch`. The plugin delegates to `@deepseek-ai/dsh-experimental-worktree` when mounted and uses native `git worktree` otherwise. The bundle does not include additional DSH evaluators.

-----

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer context — click to expand</summary>

None.

</details>
