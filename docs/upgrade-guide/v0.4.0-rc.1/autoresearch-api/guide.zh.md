---
kind: upgrade-guide
description: "自动研究辅助函数和常量从插件入口移至 @muou000/dsh-autoresearch/api。"
---

# 从 `/api` 导入自动研究辅助函数和常量

[English](guide.md) | 中文

## 变更

原先从 `@muou000/dsh-autoresearch` 导入 `readLedger`、`parseMetricLines` 或 `AUTORESEARCH_TOOL_NAMES` 等辅助函数和常量的代码，现须改从 `@muou000/dsh-autoresearch/api` 导入。插件注册、服务类、错误类和类型仍使用包根入口。

## 迁移

1. 将辅助函数和常量的导入路径改为 `@muou000/dsh-autoresearch/api`。如果同一条导入语句还引用了 `Config`、`AutoresearchService` 或 `AutoresearchError`，请拆分语句，保留这些名称的根入口导入。
2. 运行 TypeScript 检查并加载使用这些辅助函数和常量的模块，确认没有缺少导出的报错。
