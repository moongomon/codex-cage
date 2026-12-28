# Agent rooms

[简体中文](agent-rooms.md) | [Plugin API](cage-plugins/README.en.md)

Open **Agent rooms** from the sidebar or quick actions. Define the team, then assign tasks and specify which results each task needs and where to send rework. A member may own several tasks or just join discussions. Creating, viewing and editing a room use no model calls.

## Chat in a room

A room occupies the same center column as a chat. When you open the room list, up to four recent unarchived rooms appear in the sidebar. Use the top selector for the full list. Expand **Team and tasks** to inspect assignments, edit the configuration or archive a room.

- **Identify speakers.** In **Team settings**, use **Change avatar** to pick one of 24 locally generated portraits. Each member has a distinct portrait. Changing a name or avatar preserves the identity shown on earlier replies.
- **Address a member.** When discussion is available, select a member at the top and check the name and avatar beside the send button. Select the same member again to return to **Note only**. Press Enter to send or Shift+Enter to insert a line break.
- **Switch conversations.** Use the back arrow or Escape to return to chat, or select another conversation in the sidebar. Unsent room drafts are held separately in this page. Reloading restores the selected room and its saved history, but clears unsent room drafts.

## Choose a starting point

Enter a room name and goal. Select a **Room preset** and click **Apply preset** to replace the draft members, tasks, collaboration mode and concurrency setting. All presets are editable.

| Preset | Starting configuration |
|---|---|
| Blank room | Add your own members and tasks. At least one member is required. |
| Four-stage delivery | Planning, development, testing and verification in sequence. Testing and verification require command evidence and return rework to development. |
| Parallel features | Two developers work independently. A reviewer checks their combined work after both finish. |
| Open discussion | Two participants and no tasks. Change the team and address one participant or everyone. |

In a new room, **Open discussion** and **Blank room** clear the inherited working directory. Switching presets preserves a path you entered or cleared manually. Clear **Git project root** for text-only work. File changes and command evidence require a Git repository with a commit. Use an absolute path or one beginning with `~/`. The project and its writable parent must be within the workstation's approved browse roots. When you create a room or correct its path, the creator's workstation checks the directory, parent permissions, Git root and commit. Failed checks preserve the draft and leave saved rooms unchanged. The assigned worker checks again at dispatch. The room refunds a reserved run only for confirmed path, commit or checkout preparation failures before the model starts. Earlier records keep their counts. The first valid report pins the baseline. Uncommitted changes and untracked dependencies stay out of the checkout.

## Automatic account selection

New members use **Automatic by quota**. Standalone and private accounts stay on the current worker. In shared rooms the gateway checks sign-in, account health and quota at dispatch. If you select a model, the worker must list it. Automatic routing shows the current workstation’s model list. Selecting a fixed account loads that account’s list. Refresh the room to reload it.

Each member’s reasoning effort menu lists the levels reported by the selected model, or by the account’s default model if none is selected. Leave **Default effort** selected to let Codex decide. Switching models or accounts keeps compatible choices and resets incompatible ones to the default. Refreshing preserves saved choices missing from the list. An explicit effort requires confirmed support on the executing worker before dispatch.

- The first assignment uses the same ranking as **Open as the user with the most quota**. Remaining five-hour quota determines the score, capped when weekly quota falls below 15.65%.
- Across rooms, workers with fewer active assignments take priority. At equal load, workers used for automatic assignments in the last 15 seconds go last, oldest first. Quota breaks ties.
- A confirmed quota rejection before work starts triggers a fresh check of the remaining workers. Each account gets at most one try per assignment. The rejected worker sits out automatic selection for 60 seconds. If none qualifies, the room shows the reason and waits. Ordinary rate limits, lost replies and runs with prior activity never trigger automatic replay.
- History shows the worker selected for automatic assignments. Pinning a member to an account disables automatic routing and switching for that member. Existing rooms keep their assignments until you edit the configuration.

## Example with two parallel features

1. Apply **Parallel features** and set **Concurrent tasks** to 2. Under **Team settings**, rename the members Search developer, Export developer and QA lead. Leave **Use account** on **Automatic by quota**. Optionally select a model and reasoning effort from the lists and add role instructions. The default options use the executing CLI's defaults.
2. In **Task flow**, configure the following tasks. Include acceptance criteria in each task's instructions. For example, the export should contain only matching rows. Select prerequisites using checkboxes. Renaming a task updates its references.

| Task | Assigned member | Prerequisites | File access | Return on rework |
|---|---|---|---|---|
| Search by title | Search developer | None | Edit files | Search by title |
| Export task list | Export developer | None | Edit files | Export task list |
| Review both features | QA lead | Both development tasks | Read only, require command evidence | Export task list |

3. Create the room and start the workflow. Development runs in separate checkouts. The reviewer receives both changes once both reports pass. To agree on an interface first, add a read-only task and make it a prerequisite of both development tasks.
4. To change only search, describe the change in the message box, select **Search by title** under **Revision scope** and click **Request revision**. This repeats search and review while preserving the export result. **Entire workflow** invalidates all approvals.

## Scheduling and discussion

- A room supports 1–12 members, 0–24 tasks and 1–4 concurrent tasks. Member names must be unique and cannot use the name for everyone. Prerequisites must be acyclic. Rework can return to the current task or any direct or indirect prerequisite. Independent tasks can run concurrently, even for the same member, in separate processes.
- **Automatic handoff** waits for each batch to finish before scheduling the next. **Approve each stage** authorizes one batch at a time. Set concurrency to 1 to approve individual tasks. **Discussion** supports group messages and manual batches. Everyone replies in member order. Rooms without tasks have no workflow start or acceptance controls.
- When paused or awaiting acceptance, select a recipient or start a message with `@QA lead` or `@all` for a read-only discussion. Discussion replies cannot approve tasks. Notes do not wake members. Assignments include display names, speakers, recipients, the goal, the latest revision for each applicable scope, relevant rework feedback, prerequisite report summaries and excerpts from the latest eight entries. The addressed question is sent in full. A team discussion also includes excerpts from earlier replies in the same round, even after a pause with many notes.
- The default budget is 12 runs and must cover every task at creation. Member assignments, replies and retries cost one run each, including failures. Extend an exhausted budget by up to four runs at a time to a maximum of 40. Patch integration uses no model call or run credit.
- When idle, **Edit configuration** lets you change the team and workflow. Saving clears pending work and approvals. Earlier history remains visible and stays out of new assignments. The goal, baseline and used runs stay fixed. You can correct the path in the same room if a project error blocks work before the baseline is pinned. Clear it only for text work without command evidence. After saving, start the workflow or ask again. Earlier questions do not run automatically. For a different goal or project, choose **Use team as template** and enter a new name and goal.
- If another window updated the room, select **Refresh** in the editor. Independent changes merge into the draft. For conflicting fields or team structures, select **Keep my changes** or **Use saved changes**. Review and save explicitly. Refreshing never submits the draft.
- If parallel tasks lose contact, check the execution records and checkouts first. A scoped revision must cover every unconfirmed task. You can choose a common prerequisite. To retry the original batch, select **Retry stage** after reviewing it.

## Inspect a delivery

- Project runs use a sibling directory named `.cage-room-<execution-id>/checkout`. Rooms default to **Full access**, including existing rooms without a saved permission setting. Members can use the network and access files outside the checkout with the workstation account’s privileges, without per-command approval. Read-only discussions and task file rules still instruct members how to work. Patch checks cannot prevent or undo changes outside the checkout.
- For tighter limits, choose **Restricted sandbox** under **Room permissions** at creation or through **Team and tasks** → **Edit configuration**. This disables network access for commands and uses a read-only sandbox for discussions and read tasks, or a workspace-write sandbox for edit and add-only tasks. Team templates, retries and automatic account switches retain room permissions. These settings are independent of ordinary chats and stage approvals. Submodules and LFS data are not prepared automatically.
- **Edit files** requires a patch to pass. **Add files only** allows an empty result but rejects changes to tracked files or the index. Git-ignored new files are excluded. Command evidence requires at least one successful command among the last 12. Review whether it proves the requested outcome.
- Each task receives only its prerequisite patches. The worker checks the baseline, inputs and SHA-256 digests, then combines independent changes in an isolated checkout with Git's `merge-tree --write-tree`. Install Git with support for that command. Parallel changes are combined even without a review task. Conflicts stop progress. Inspect the conflicting execution IDs and revise the affected task.
- Expand **Delivery details** to see execution IDs, working directories, changed files, patch paths and digests, command exits and token usage. Secure browser contexts with Web Crypto support can verify and download patches up to 8 MiB each.
- Acceptance records the decision. It leaves the original repository untouched and does not commit, push or deploy. If a combined patch exists, apply only the current combined patch. Apply linear patches in the displayed order. Review them first and use a clean branch at the pinned commit. Actual download names include a digest prefix.

```sh
git apply --check combined.patch
git apply combined.patch
```

## Accounts, storage and recovery

- Standalone and private accounts run on the current workstation. Shared accounts may assign tasks to other shared accounts through the gateway. For project work, all participants need the same project and parent mount. Control stays with the creating account. Assigned workers receive the context needed for their tasks. Choose trusted accounts. A shared filesystem does not provide confidentiality between participants.
- Each assignment runs a separate ephemeral Codex CLI process. Structured reports connect the turns. No regular chat threads or workstation memory tools are used. The CLI ignores user configuration and uses the workstation's existing Codex login. Closing the browser does not cancel authorized work.
- Each coordinator supports four concurrent executions with a 30-minute deadline per attempt. **Pause after turn** lets the active batch finish. **Stop now** requests cancellation of all active runs in the room. Queued work resumes after restart. Dispatched work without a confirmed outcome requires inspection after lease expiry, normally within 45 seconds. Check history and the execution directory before retrying in another checkout. Confirmed results in the same batch survive. A retry does not automatically include newly unlocked tasks in its first batch.
- Standalone records live in `$CODEX_HOME/codex-cage/rooms/v1.sqlite`. Shared coordination uses `$HOME/codex-cage/rooms/v1.sqlite` on the gateway. A transaction saves room changes with their request receipts. A retired account route cannot operate on its replacement's rooms.
- Each identity may keep 200 rooms. At 160 history entries the room stops accepting new user messages and configuration changes. Archived rooms can be restored or removed. Removing a record keeps idempotency receipts and files on disk. Writable checkouts may contain unfinished changes. Match the execution ID and back up before cleanup. Keep credentials out of messages and commands.
- Operators can set `CAGE_ROOMS_DISABLED=true` on the gateway and workstations and restart them to disable rooms. Drain active work before upgrading the gateway and workers together.

## Local checks

From the repository root, run the following commands. Browser checks require Chromium and the pinned Codex CLI. The native fixture drives a real gateway, workers and CLI processes against a synthetic loopback model, without personal accounts.

```sh
python3 scripts/related_tests.py --scope rooms
python3 scripts/related_tests.py --scope rooms --level browser
```
