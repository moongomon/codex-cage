# <img src="webui/public/favicon.svg" width="32" alt=""> Codex Cage

[简体中文](README.md) · [Roadmap (中文)](docs/roadmap.md) · [Configuration](.env.example) · [Contributing](CONTRIBUTING.md) · [Multiple accounts (experimental, 中文)](docs/accounts.md) · [Workstation plugin design](docs/cage-plugins/README.en.md) · [GPL-3.0-only](LICENSE)

A self-hosted Codex web workspace

![Codex Cage workspace with demo sessions, a conversation and a code review](docs/images/workspace.en.png)

Use the switcher at the bottom left to compare remaining five-hour and weekly quotas across accounts. All accounts, quotas and chats shown here are fictional.

Accounts added through the web app or `./cage accounts add` default to **Full access**. Codex can use the network and access mounted files from the workstation without asking for approval. Change the permission in the composer menu. The browser remembers your choice per account. Existing accounts keep their current permissions.

Browser tabs show the current chat or room name first. The title updates when you switch chats or rename a conversation.

Left-click **New chat** in the sidebar to open a blank chat in a new tab for the same project. Your draft stays in the original tab. Right-click, tap on a touchscreen, or press Ctrl / ⌘ + K to start a chat in the current tab. **New conversation** in the Git worktree list follows the same rules and uses the selected worktree.

When you send a message, the web app captures the model, reasoning effort, plan mode, permissions and advanced options for that turn. Changes made while a chat opens or resumes apply to later sends. If the model list is still loading, your draft stays in the composer. Send it again once the list is ready.

In Settings, open **Plugins**, **Skills**, **App center** or **Connections**. Filter plugins by name, description or marketplace. Expand Details to check the source, install policy and declared tools. Filter skills by status, open SKILL.md with **View document** or use the switch to enable or disable a skill. The app list shows enablement, callability and access separately.

In the permissions menu, enable **Only this conversation**, then choose a Codex mode or an allowed workstation permission profile. The browser saves the override per working account and chat. Clear it to inherit the account default. Check permissions again when switching accounts. **Settings → Keyboard shortcuts** supports 16 actions. Clear a key to unbind it or restore the defaults.

Retry or remove a failed attachment individually. Sending and queueing wait until every upload is resolved. After reloading, select unfinished files again. For static PNG and JPEG images over 2048 pixels on the long edge, the browser uses a proportionally resized copy only if it saves bytes. Switch back to the original in the same draft. Each uploaded version is limited to 25 MiB. Text-only models receive file paths. Image-capable models can also receive Codex image inputs, subject to privacy masking.

In the mobile sidebar, chat titles use the full row and wrap as needed. Action buttons are grouped on the right below the title.

With **Manual order** selected, six-dot handles stay visible on desktop and mobile. Drag the handle to the left of a movable chat or to the right of a movable group to reorder it. You can also focus the handle and press the up or down arrow key. Chats stay within their group and pinned or unpinned section.

Use **Chat view** to choose a workspace view, workspace tree or single list, then select a sort order and archive filter. **Manage chats** searches loaded chats and supports bulk archive, restore, group moves and read or unread status. Running chats are excluded. Moving a chat to Trash archives it. Only the trash label lives in this browser. You can still restore from Archived sessions after clearing browser data. Trash never empties automatically. Permanent deletion requires individual confirmation in Trash. The related chat count covers loaded records only.

Use `/goal` to set an objective. Alongside the native Codex token budget, compatible workers can limit active time (1 to 10080 minutes) and new turns (1 to 256). Leave either field blank for no limit. Pausing freezes the timer. Resuming and automatic account switches preserve the remaining allowance. The worker requests a pause using native events and periodic checks. The current turn can finish and delayed events may cause an overrun. After `/compact`, the before and after context token counts appear only when the worker supplies matching compaction and usage events for that turn.

Select the microphone or `/voice` to append speech to your draft without sending it. Sending text, restoring a draft, or switching chats stops dictation and discards late results.

When the button says **Start local dictation**, the browser records audio and the [Cage host](ops/dictation/README.en.md) transcribes it. Allow microphone access, speak, then pause for about 1.5 seconds or select the microphone again. Each recording lasts up to 60 seconds. Select the microphone during transcription to discard the result. The host does not save recordings or fall back to an external service. Sites without local dictation use browser recognition, which may require an online service.

After the first text message is accepted in a new web chat, the workstation uses the same account and selected model to generate a short title in a read-only temporary thread. This uses one additional model request. Manual names take precedence. If generation fails, the message preview stays visible.

In the sidebar, open **Manage chats**, select idle, unarchived chats and choose **Regenerate titles**. Each chat’s workstation uses one model request in a temporary read-only chat to suggest a title from user text and final replies in up to eight recent local turns. Compare each suggestion with the original, uncheck any you want to keep as they are, then choose **Apply titles**. Closing the preview leaves titles untouched. **Stop generating** skips chats that have yet to start. If a save is unconfirmed, refresh and check the list before retrying.

Side task starts and results appear in the main conversation’s activity. Completion alerts follow the main turn, so a child can finish while the main turn keeps working. You can still check each child’s status and pending approvals.

The send button changes with the task. During a turn, leave the composer empty to **Pause task**, or enter a message to **Steer**. Once the pause is confirmed, **Continue paused task** asks Codex to check existing results and continue in the same conversation, even after refreshing the tab. Typing a new message brings back **Send**. To pause or continue without sending your draft, use the current conversation’s **…** menu in the sidebar. Choose **Stop** in that menu to end the turn without offering continuation.

Select **Fork** next to **Edit** below a user message to open a new conversation with the history through the end of that turn, including the reply. The original conversation and its draft stay intact. Follow-up messages sent during the same turn share a fork point. Wait for the turn to finish before forking it.

Open a chat’s **…** menu in the sidebar and choose **Extract by feature**. Enter one or more features separated by commas. The browser automatically matches text from finished turns locally. Choose **Show all messages** to add or remove messages. **Create conversation** saves the checked messages in chronological order to an independent chat in the same project, using the target as its title. The original chat and draft stay intact. No task starts automatically.

To find relevant discussions that used different words, choose **Select with AI**. This sends the target and visible dialogue, including unchecked messages, to the current account’s selected model in batches. It uses quota and respects enabled redaction rules. The model returns only message indices. Review the selection before creating the chat. A batch already sent may still use quota after you stop selection.

Only text is copied. Attachments, tool records and hidden instructions stay out of the copy. In shared chats you can select text from before and after an account switch. The new chat is saved on the current writer’s workstation. Select up to 10,000 messages per copy, with a total serialized size of up to 180,000 bytes for messages from previous accounts. If creation is unconfirmed, check the chat list before trying again.

A blue dot indicates a new reply in this browser. Open the conversation to clear it, or mark it manually from the context menu. Choose **Mark all read** next to **Projects** to clear all dots recorded in this browser, including conversations outside the search results and in collapsed groups. Tabs and accounts on the same site share reading progress. Clearing site data resets it.

When you switch manually between accounts that share projects and conversations, the page keeps the shared sidebar and current shared chat in place. It refreshes the account, quota, models and permissions and verifies the open chat. If the destination account already has a draft, you’ll see that draft. Switching to or from an isolated account or changing workspace membership reloads the page.

When you return to a recent conversation in the same tab, the page restores loaded messages, tool activity and your reading position while it checks for updates. Clicking the current chat again keeps your place. If a reply arrives while you’re reading earlier messages, choose **View new messages** to jump to the end. A sync notice appears only if the check takes a while. If the network fails, you can keep reading and retry. The page keeps up to 12 chats in memory. Larger conversations may retain only the latest 20 turns or fall back to a text preview.

On reload, the browser verifies your session and workspace before showing recent titles and text from up to 20 turns stored in IndexedDB. Only authorized shared chats carry over between accounts. Previews render Markdown in assistant replies and show only the text of links and images. While history syncs, you can scroll up, edit your draft and send once model and permission settings are ready. Sending checks the live chat and writer separately. Cross-account replies also verify the shared history. If verification fails, the draft stays available. Reloading never resends it automatically. Shared sidebar results appear as workers respond, independently of the model and permission lists. Retry failed reads from the conversation. The first visit after clearing site data, signing out or changing workspace membership may need a fresh download.

When you open a shared chat from a link and the sidebar is slow, the browser fetches recent messages in parallel and checks the conversation and account before displaying the result. Long chats open with recent messages from the current writer. After an account switch, the first page may contain fewer than 20 turns. Choose **Load earlier messages** to retrieve previous messages and activity in batches. Cross-account replies still verify the full conversation revision.

Under **Settings**, **Conversation cache** shows the current page’s hit rate, read and preview times, and site storage usage. Up to 96 list or conversation snapshots share a 64 MiB payload limit and expire after seven days. The preview excludes attachment files, tool output and hidden reasoning. Messages may still contain sensitive information. On a shared device, use **Clear cache** to remove previews for all accounts on this site. Drafts and server conversations stay intact.

Use [Agent rooms](docs/agent-rooms.en.md) (`cage.rooms`) to define members, accounts, models, task dependencies and rework paths. Reasoning effort choices follow each member’s account and model. Rooms verify support on the executing account before dispatch. Rooms open in the main conversation area. Each speaker has a name and a locally generated avatar. Select an avatar to address that member. Handoffs identify speakers by name. Open discussions start without a project by default. Start with a blank room or customize a four-stage delivery, parallel development or discussion preset. Rooms default to Full access. Members can use the network and files outside the checkout without approval. Choose Restricted sandbox under Room permissions to limit access. New rooms check the Git project path when one is supplied. If a project error blocks work before the baseline is pinned, you can correct the path in the same room. Project patches are prepared in separate Git checkouts for your review.

With [built-in local memory](docs/local-memory.en.md) enabled, try “Remember to use metric units in examples.” You can also ask to list, change or forget that preference. Accounts sharing a home directory use one local database. Built-in retrieval combines keywords and a local multilingual model, with background retrieval and a keyword and pinned-note fallback during model startup or delays. The model can manage only enabled global notes. Updates and deletions may require approval.

When adding or editing a note in Memory center, select [Conditional priority](docs/local-memory.en.md#conditional-priority) to prioritize it when the project or message matches. Other turns can still recall it on demand.

Set [automatic recall limits](docs/local-memory.en.md#automatic-recall-limits) in **Memory center → Thresholds**. Adjust the per-turn total and the individual limits for priority, conditional priority and on-demand notes. The default is up to eight notes per turn in total.

With recall enabled, expand **Injected memories** below your message to see the text and scope of each note submitted to Codex for that turn. A note selected on consecutive turns appears under each message, even when Codex reuses it. **No memories injected** means no notes were submitted for that turn. Editing or deleting a note in the library leaves [past records](docs/local-memory.en.md#viewing-injected-memories) unchanged.

Choose `/remember` from the slash menu, add your text and submit to save a global note directly without sending it to Codex. For a narrower scope, use `/remember project text` or `/remember session text`. Ordinary requests go to Codex as usual.

The built-in provider saves recognized independent preferences separately. If “Reply in Chinese” already exists, `/remember Answer in Chinese and keep replies short` adds only “keep replies short”. Manual saves flag conflicts in the same scope and ask you to review close matches.

**Memory center** appears below **Task center** in the sidebar when the built-in provider and recall are enabled and the workstation confirms all five memory tools are available. **Settings → General → Local shared memory** remains available even when the shortcut is hidden.

The bundled `cage.memory` plugin handles memory settings, commands, recall and learning. Existing notes stay in the same local database. See [plugin boundaries and verification](docs/cage-plugins/README.en.md).

In a regular chat, click **Supervisor mode** next to **Auto-switch accounts and continue** in the composer or send `/supervise`. Choose **Start supervision**. [Supervisor mode](docs/cage-plugins/supervisor.en.md) uses a separate chat to review the original goal and progress after each turn. Automatic follow-ups appear on the left with a **Supervisor** label. Your messages stay on the right. Choose a follow-up limit (five by default) or unlimited follow-ups. Automatic account switches preserve the original goal and count. Reviews and follow-ups use account quota. Reloading MCP keeps supervision running. The button stays visible during temporary disconnections and checks the status again on reconnect.

Open **Settings → [Privacy masking](docs/cage-plugins/redaction.en.md)** to preview rules, save changes and enable protection across all accounts and workstations. Preview is the default. You can enable protection during a chat. Busy workstations pause new sends while existing turns remain unprotected. After reconnection, Cage checks input before Codex and requests before the model. Cage checks terminal escapes alongside credentials. When you continue a chat, an unsupported encoding in an earlier completed turn can cause Cage to withhold that turn’s tool text from the model. The dialogue and local history remain intact. Failed checks on the outgoing request stop delivery. Expand **Masking checks** under each turn’s first message. Check statistics stay local to the account without expiry, except in temporary chats.

Search and filter notes by scope, edit, disable, delete, import or export them. Use **Memories** to undo a learned preference. Under **Automation**, inspect suggestions and manage automatic recall, capture and learning. History review runs only on request. **Thresholds** controls semantic retrieval, similarity warnings and learning criteria for all accounts using the same built-in local database.

If an edit is blank, exceeds 600 characters, appears to contain credentials, or duplicates or conflicts with another preference, the built-in service explains why and keeps the draft in the editor. If another account changed the note, copy your draft before refreshing to compare versions. If the save status is unknown, refresh and check the note before submitting again.

**Continuous organization** under **Automation** is off by default. It requires built-in recall, capture and learning. Within each scope it splits, normalizes and merges fully recognized preferences for response language, detail and conclusion order. It leaves conditional, conflicting, disabled and automatically learned notes intact. Shared accounts can undo the latest batch until a result is edited or deleted. Undo pauses organization.

Enabling continuous organization also enables **Semantic statistics**. The bundled E5 encoder groups short user messages outside existing preference rules within each project. Messages without a project form a separate pool. History review requires an explicit request. Each sentence joins the closest matching group based on its first sample and the similar memory warning threshold (93.5% by default). Threshold changes affect future matches. Processing order can affect grouping.

Only completed turns with a single user text are eligible. Long, multiline and potentially sensitive messages are filtered. Each logical conversation counts once per group, on its first matching UTC date. The default minimum is three conversations over two dates. Similarity is averaged per conversation and then across conversations, excluding the anchor conversation. Related messages can disagree. Edit and confirm an example to save a memory.

The shared local database retains anchor vectors, source hashes, timestamps and scores. One excerpt per qualifying group becomes visible to all shared accounts. Filters may miss private content. Background cleanup expires samples after 30 days and removes groups whose anchor expires. Limits are 2,000 groups and 5,000 hits. Pausing organization clears semantic statistics and keeps saved memories.

In the sidebar, the person with an arrow opens the conversation as the target user, even when that’s your current account. In a shared workspace, the person with a lightning bolt appears beside **New chat**, **New conversation** in the Git worktree list, and existing shared conversations. It checks shared accounts on demand using the **Quota first** ranking. Left-click either icon for a new tab or right-click to stay in the current tab. A new chat uses the current shared project or selected shared worktree. Drafts stay with the original account.

For a shared chat, turn on **Auto-switch accounts and continue** next to the reasoning effort selector. It defaults to off. If a turn fails because the account ran out of quota, the gateway continues the same chat with its history, even after you close the tab. This also covers turns started by a goal. When a goal hits the account usage limit, the gateway waits for the old turn to end, then passes the objective and remaining token budget to the new account. Pausing a goal or spending its token budget does not trigger a switch. It uses the lower of the remaining five-hour percentage and the weekly percentage scaled against 15.65%. Ties follow account order. The gateway skips signed-out accounts, accounts with response health warnings, zero scores and accounts already depleted in this chain. If an account develops a response health warning during an automatic continuation, the gateway interrupts that turn and waits for it to end before selecting another account. It stops when no eligible account remains. If delivery is uncertain, check the latest message before retrying. Turning the option off prevents future handoffs and leaves any accepted turn running.

<details>
<summary>View the account switcher</summary>

![View the account switcher](docs/images/accounts.en.png)

</details>

## Use another computer (Windows preview)

Use the [Windows helper](computer/README.en.md) to share one physical display and work across open applications. In **Settings → Computer use**, generate a pairing code (valid for two minutes). Before connecting, select whole-display sharing in the helper and hide private windows and notifications. Every approved screenshot includes **all visible content on the selected monitor**, even windows that have no input permission.

Before sending the first message in a new chat, select an image-capable model and choose the PC with the computer button. Try “Read the sample total on the left, click the note on the right and enter that number.” On the PC, focus each window and press Ctrl+Alt+F8 to add it. The first window determines the monitor. Check the request and press Ctrl+Alt+F9 to approve once. Ctrl+Alt+F10 stops and disconnects. The composer and chat summary show the latest approved image, activity and takeover control.

- View only by default. Allow input in both global settings and the helper. Input targets up to eight locally selected windows on one display, subject to a fresh observation and local confirmation. Move, click, double-click, right-click, scroll, drag within a window, type single-line text or use supported shortcuts. The separate Notepad mode and older helpers retain editor-only access. The external desktop link in Browser remains separate.
- All workstations share device names, pairing and access settings. Access lasts for the first turn only, up to ten minutes. A confirmed automatic handoff keeps the task and requires a new observation. Manual switches, forks, later turns and restarts do not inherit access. The gateway marks a device offline on receipt of a disconnect, or ten seconds after its last heartbeat if connectivity is lost. Stopping cannot undo an action. If the outcome is unknown, inspect the PC before acknowledging it in Settings.
- Use non-sensitive sample documents only. Images go to the model. Native Codex records may retain images and typed text. Web history and handoff summaries filter the computer tool arguments and images. Replies can still quote their contents. Anyone with the shared login can manage devices. Use only with trusted users and workstations.
- Requires an authenticated Cage login. In multi-account mode the directory lives on the gateway’s `conversation-index` volume and survives worker rebuilds. In standalone mode it lives at `~/.local/share/codex-cage/computer.sqlite` and shares the service user's trust boundary. Unavailable with privacy masking or attached remote hosts. Set `CAGE_COMPUTER=off` and recreate the services to disable it.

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

## Workstation files

Default deployments retain the mounted `/home/dev` and `/workspace` directories. Keep each task under `/home/dev/Tasks/` or in its project. Unmounted files in `/tmp`, `/var/tmp` and `/mnt/data` disappear on rebuild. Back up important files separately. Startup installs the [storage guidance](scripts/storage-guidance.md) in the Codex user instructions for new sessions, preserving unrelated instructions.

Link directly to persistent files in new replies. For temporary files in assistant messages, select **Keep copy** before a rebuild and verify the current file before confirming. Reopen the same link in the conversation after the rebuild. The original workstation stores the first confirmed version per turn and path under `$CODEX_HOME/deliveries-v1`. Shared conversations still need that workstation online. This cannot recover deleted files or detect reuse of an old path before you save.

The limit is 512 MiB per file. The service blocks links, common sensitive paths and some credential patterns. It cannot inspect every format or the contents of compressed archives. Exclude credentials, login state and temporary-only material. Copies do not expire when files or conversations are deleted. Administrators can stop the workstation, back up the archive and remove the archive directory. Links will then resolve to the current files again.

Single-account startup and updates, multi-account startup, configuration changes and coordinated updates and the host updater check for temporary files before replacement. The time-limited check covers regular files under `/mnt/data` and common output formats modified within seven days under `/tmp` and `/var/tmp`. It skips persistent mounts, warns without logging filenames, and never copies files or blocks deployment. Install `delivery_check.py` alongside the [host updater](ops/codex-cage-deploy/README.md).

Administrators can opt into [project setup and service recovery](docs/recovery.en.md) per workstation. A failed setup prevents the project service from starting. The web app starts independently.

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
