---
name: cage-related-tests
description: 在 codex-cage 仓库修复问题或开发功能时，按改动选择 Bun、Python、Compose 或 Chromium 测试。用于判断当前任务需要的最小验证范围和处理混有旧改动的工作区。
---

在包含 `scripts/related_tests.py` 的仓库根目录操作。先查看 `git status --short`，区分本次任务和已有改动。

- 仅包含本次任务时，通过 `python3 scripts/related_tests.py --dry-run` 核对计划，再执行同一命令并去掉 `--dry-run`。只验证暂存区时加 `--staged`。
- 工作区混有旧改动时，使用 `--scope working` 等功能名或 `--path webui/public/i18n.js` 指定本次范围。可重复同一选项，支持的功能见 `--help`。大型入口文件的自动匹配依赖改动行，按实际调用关系补选漏掉的模块。
- 调试纯逻辑时使用 `--level fast`。功能完成后默认用相关测试验证。涉及刷新、切换、浏览器计时或交互时，另选 `--level browser` 运行对应隔离场景。没有匹配时直接选具体用例，并在报告里明确未覆盖的部分。
- 失败后先复跑失败文件或单个用例。不要因为单测失败就扩大到全量。完整回归留给明确要求及发布验证。集成用例可能真实调用模型，先检查各文件要求的测试环境。
- 新增功能时同步维护选择器映射和相关用例。说明实际运行的范围与结果，区分预览、执行和跳过。
