---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-29-autoresearch-message-source

English | [中文](2026-12-29-autoresearch-message-source.zh.md)

## Summary

The experimental research plugin tags context and continuation messages with the autoresearch source kind. The source union also appears in inbox entries, developer messages, and title requests.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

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
## Compatibility

Existing source kinds and message fields are unchanged, so new readers accept older records. Older readers fall through unknown MessageSourceMap kinds and retain the role and content. The distinct autoresearch kind does not select user, model, tool, or runtime-context handling. No Session header change is required.

<a id="verification"></a>
## Verification

The eight autoresearch test files passed (32 tests). The agent-loop request reconstruction and resume suites passed in the affected-file run.

<a id="dev-note"></a>
## Dev Note

None.
