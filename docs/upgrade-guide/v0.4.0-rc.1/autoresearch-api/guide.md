---
kind: upgrade-guide
description: "Autoresearch helpers move from the plugin entry to @muou000/dsh-autoresearch/api."
---

# Import autoresearch helpers from `/api`

English | [中文](guide.zh.md)

## Change

Code that imports helpers such as `readLedger`, `parseMetricLines`, or `AUTORESEARCH_TOOL_NAMES` from `@muou000/dsh-autoresearch` must now use `@muou000/dsh-autoresearch/api`. Plugin registration, the service and error classes, and type imports stay at the package root.

## Migration

1. Change the module specifier for helper imports to `@muou000/dsh-autoresearch/api`. Split imports that also reference `Config`, `AutoresearchService`, or `AutoresearchError` so those names still come from the root.
2. Run your TypeScript check and load the module that imports the helpers. Confirm it reports no missing exports.
