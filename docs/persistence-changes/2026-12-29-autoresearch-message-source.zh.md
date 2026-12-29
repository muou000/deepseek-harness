---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-29-autoresearch-message-source

[English](2026-12-29-autoresearch-message-source.md) | 中文

## 概述

实验研究插件用 autoresearch 来源标记上下文和续跑消息。收件箱条目、开发者消息和标题请求也引用该来源联合类型。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-29-autoresearch-message-source
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-12-16-browser-screenshot-css-viewport"
    after: "e149a7db3c031ee0b5586af91971c06611fea13da3138164a38306c9e2e6fcbf"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-12-16-browser-screenshot-css-viewport"
    after: "c09bec58ba3d45057775a80a34603d486fe307fed6be5c52bc42e54cd9c5e1ea"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-12-16-browser-screenshot-css-viewport"
    after: "47ea2eb83c87671913d42c476cad789d7abf55a9c7be7a30b822954c089a0313"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-12-16-browser-screenshot-css-viewport"
    after: "e8fb5f3165b82db48fd56b58eadf921281d19cc9b80ced148680d5fb98c31278"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

已有来源和消息字段不变，新读取器可读取旧记录。旧读取器按 MessageSourceMap 约定对未知来源保留角色和内容，不会将 autoresearch 当作 user、model、tool 或 runtime-context 处理。无需修改会话头版本。

<a id="verification"></a>
## 验证

研究插件的 8 个测试文件共 32 项测试通过。受影响文件测试中的代理循环请求重建和恢复测试套件通过。

<a id="dev-note"></a>
## 开发备注

无。
