# Contributing

## Local checks

Use Python 3.11+ from the repository root. Install WebUI dependencies once with `(cd webui && bun install --frozen-lockfile)`. The selector reads tracked changes relative to HEAD and nonignored untracked files. Use an explicit scope when several tasks share one checkout.

```bash
python3 scripts/related_tests.py --dry-run
python3 scripts/related_tests.py
python3 scripts/related_tests.py --staged
python3 scripts/related_tests.py --scope working --level fast
python3 scripts/related_tests.py --scope working
python3 scripts/related_tests.py --scope working --level browser
python3 scripts/related_tests.py --path scripts/accounts.py
```

| Level | Coverage |
| --- | --- |
| `fast` | Affected logic and configuration checks, skipping the heavy app DOM fixtures |
| `related` (default) | Affected tests including relevant DOM fixtures, with build checks for entrypoints |
| `browser` | Selected standalone Playwright tests only. Requires Chromium and its system libraries |

From `webui/`, `bun run test` uses the same selector. Use `--help` to list scopes. Repeat `--scope` or `--path` to combine features or paths. Paths are repository-relative. A preview lists commands without executing them. An empty plan does not establish coverage. Review the plan for changes to large entrypoints and update the selector when adding a feature. Tests that use a running workspace or model require separate setup.

[CI](.github/workflows/checks.yml) runs related checks against the pull request base or previous push. Documentation-only changes skip Bun installation and test execution. The host updater keeps its separate isolated release checks.

## Full regression

Use the following commands for an explicit full offline regression or release check.

```bash
bash -n cage && sh -n scripts/start.sh
WEBUI_PASSWORD=fixture BROWSER_PASSWORD=fixture docker compose config -q
(cd webui && bun install --frozen-lockfile && bun run check && bun run test:unit)
python3 -m unittest discover -s ops/codex-cage-deploy
python3 -m unittest discover -s scripts
```

Include a regression test for bug fixes and describe any data migration or service restart. Keep machine-specific configuration in ignored files. Review the staged diff, including generated files, personal paths and screenshots, before pushing.

The workflow runs checks only. See the [optional host updater](ops/codex-cage-deploy/README.md) for deployment.
