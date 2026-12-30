---
description: "为 DeepSeek Harness 提供按指标自主迭代实验的可选插件包。"
kind: "package-bundle"
---

# @muou000/dsh-autoresearch-bundle

[English](README.md) | 中文

## 概述

这个可选插件包通过 `cordis.patch.yml` 挂载 `@muou000/dsh-autoresearch`。它默认关闭，需在配置中通过插件页面或 `--patch` 显式启用。

## 目录

- [使用本包](#use-this-package)
- [模型体验](#model-experience)
- [已知限制与待办工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用本包

在插件页面启用 **Autoresearch**，或向 `dsh` 传入 `--patch packages/experimental/autoresearch-bundle/cordis.patch.yml`。

<a id="model-experience"></a>
## 模型体验

### 启用实验循环

#### 模型看到的内容

[配置补丁](cordis.patch.yml)挂载 [`@muou000/dsh-autoresearch`](../autoresearch/README.zh.md#model-experience)。插件提供六项工具。模型可从工具结果或显式恢复实验时获取进度，不会在每个步骤收到摘要。插件包本身不添加消息。

#### Token 影响

停用时，插件包不消耗 token。启用后会增加工具定义，调用时还会增加参数和结果。自动续跑提示默认关闭。

#### KV Cache 影响

启用或停用工具可能改变已缓存的请求前缀。插件包不改写之前的消息。

## 已知限制与待办工作

<a id="known-limitations-and-deferred-work"></a>

- 插件包使用 `@muou000/dsh-autoresearch` 内置的关联工作树隔离。插件优先委托给已挂载的 `@deepseek-ai/dsh-experimental-worktree`，否则使用原生 `git worktree`。插件包不包含其他 DSH 评估器。

-----

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者上下文 — 点击展开</summary>

无。

</details>
