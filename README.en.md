# <img src="webui/public/favicon.svg" width="32" alt=""> Codex Cage

[简体中文](README.md) · [Roadmap (中文)](docs/roadmap.md) · [Configuration](.env.example) · [Contributing](CONTRIBUTING.md) · [Multiple accounts (experimental, 中文)](docs/accounts.md) · [Workstation plugin design](docs/cage-plugins/README.en.md) · [GPL-3.0-only](LICENSE)

A self-hosted Codex web workspace

![Codex Cage workspace with demo sessions, a conversation and a code review](docs/images/workspace.en.png)

Use the switcher at the bottom left to compare remaining five-hour and weekly quotas across accounts. All accounts, quotas and chats shown here are fictional.

After the first text message is accepted in a new web chat, the workstation uses the same account and selected model to generate a short title in a read-only temporary thread. This uses one additional model request. Manual names take precedence. If generation fails, the message preview stays visible.

Choose **Pause task** to interrupt the current turn. Once confirmed, choose **Continue paused task** in the same tab, even after a refresh. This sends a new message in the same conversation asking Codex to check existing results before continuing. **Stop** ends the turn without offering continuation.

A blue dot indicates a new reply in this browser. Open the conversation to clear it, or mark it manually from the context menu. Choose **Mark all read** next to **Projects** to clear all dots recorded in this browser, including conversations outside the search results and in collapsed groups. Tabs and accounts on the same site share reading progress. Clearing site data resets it.

With [built-in local memory](docs/local-memory.en.md) enabled, try “Remember to use metric units in examples.” You can also ask to list, change or forget that preference. Accounts sharing a home directory use one local database. Built-in retrieval combines keywords and a local multilingual model, with background retrieval and a keyword and pinned-note fallback during model startup or delays. The model can manage only enabled global notes. Updates and deletions may require approval.

Choose `/remember` from the slash menu, add your text and submit to save a global note directly without sending it to Codex. For a narrower scope, use `/remember project text` or `/remember session text`. Ordinary requests go to Codex as usual.

The built-in provider saves recognized independent preferences separately. If “Reply in Chinese” already exists, `/remember Answer in Chinese and keep replies short` adds only “keep replies short”. Manual saves flag conflicts in the same scope and ask you to review close matches.

**Memory center** appears below **Task center** in the sidebar and in quick actions when the built-in provider and recall are enabled and the workstation confirms all five memory tools are available. **Settings → General → Local shared memory** remains available even when the shortcut is hidden.

The bundled `cage.memory` plugin handles memory settings, commands, recall and learning. Existing notes stay in the same local database. See [plugin boundaries and verification](docs/cage-plugins/README.en.md).

Search and filter notes by scope, edit, disable, delete, import or export them. Use **Memories** to undo a learned preference. Under **Automation**, inspect suggestions and manage automatic recall, capture and learning. History review runs only on request. **Thresholds** controls semantic retrieval, similarity warnings and learning criteria for all accounts using the same built-in local database.

**Continuous organization** under **Automation** is off by default. It requires built-in recall, capture and learning. Within each scope it splits, normalizes and merges fully recognized preferences for response language, detail and conclusion order. It leaves conditional, conflicting, disabled and automatically learned notes intact. Shared accounts can undo the latest batch until a result is edited or deleted. Undo pauses organization.

In the sidebar, the person with an arrow opens the conversation as the target user, even when that’s your current account. For shared conversations, the person with a lightning bolt opens it with the most available quota. This checks shared accounts on demand using the same ranking as **Quota first**. Left-click either button for a new tab or right-click to stay in the current tab.

<details>
<summary>View the account switcher</summary>

![View the account switcher](docs/images/accounts.en.png)

</details>

## Quick start

Linux x86-64 · Docker Compose v2+ · Bash 4+ · OpenSSL · curl · sha256sum

```bash
./cage init
# For an existing project, set CAGE_WORKSPACE in .env to its absolute path
./cage up
./cage login
```

`init` generates two passwords in `.env`. Open [Chromium](https://localhost:3001) with username `codex` and `BROWSER_PASSWORD`. Complete Codex authorization inside Chromium. Sign in to the [WebUI](http://localhost:8899) with `WEBUI_PASSWORD` and choose your project under `/workspace`.

> Single user only. The WebUI provides shell access and writes directly to mounted directories. Both ports bind to loopback by default.

## Recovering schedules and handoffs

Daily and weekly jobs catch up after polling delays under five minutes only when the scheduler observed the job eligible before its due time. A worker process exit or five consecutive inconclusive checks pause the job. Review the thread before resuming. Late results leave the schedule paused.

Handoffs reuse exact history prefixes. Existing snapshots remain readable. Before downgrading, stop the gateway, back up the database, and run `bun history-format.js expand DATABASE` from the new version’s `webui` directory, replacing DATABASE with the handoff database path. The optional `compact` mode compresses existing snapshots offline. Conversion refuses to run with unresolved handoffs.

## Remote access

```bash
ssh -N -L 8899:127.0.0.1:8899 -L 3001:127.0.0.1:3001 user@server
```

Behind a reverse proxy, set `WEBUI_ORIGINS` to the WebUI origin (e.g. `https://ui.example.org`) and `CODEX_WEBUI_BROWSER_URL` to the Chromium URL in `.env`. Use HTTPS and access controls on both services.

Run `./cage doctor` to check services, `./cage update` to upgrade, or `./cage stop` to stop without deleting data.

### Build cache and tests

Builds verify and reuse Codex archives in `vendor/`. BuildKit caches fonts, models, Python packages and frontend dependencies separately. The first build and builds after cache eviction need network access. Editing ordinary plugin code leaves the installation inputs unchanged.

`python3 scripts/related_tests.py` reuses successful offline checks for up to 24 hours in the same checkout. Changes to source, tests, installed dependencies, command or environment invalidate the results. Use `--fresh` to force a rerun. Browser tests and CI run independently. GitHub Actions can rerun only failed groups.

The [optional host updater](ops/codex-cage-deploy/README.md) can reuse the candidate image and unit results between preflight and cutover. Set `DEPLOY_CHECKS_REPO=owner/repository` to require successful main branch checks for the same commit on a public GitHub mirror. Startup, handoff and health checks still run.

---

Built on [codex-webui](https://github.com/lezi-fun/codex-webui), [Codex CLI](https://github.com/openai/codex), [release-factory](https://github.com/okxlin/release-factory) and [LinuxServer Chromium](https://github.com/linuxserver/docker-chromium). See [third-party notices](webui/THIRD_PARTY_NOTICES.md).
