# Contributing

Run the [CI checks](.github/workflows/checks.yml) from the repository root with Docker Compose, Bun and Python 3.11 or later.

```bash
bash -n cage && sh -n scripts/start.sh
WEBUI_PASSWORD=fixture BROWSER_PASSWORD=fixture docker compose config -q
(cd webui && bun install --frozen-lockfile && bun run check && bun run test:unit)
python3 -m unittest discover -s ops/codex-cage-deploy
python3 -m unittest discover -s scripts
```

Include a regression test for bug fixes and describe any data migration or service restart. Keep machine-specific configuration in ignored files. Review the staged diff, including generated files, personal paths and screenshots, before pushing.

The workflow runs checks only. See the [optional host updater](ops/codex-cage-deploy/README.md) for deployment.
