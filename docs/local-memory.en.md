# Shared local memory

[简体中文](local-memory.md)

**Memory center** appears below **Task center** in the sidebar and in quick actions when the built-in provider and recall are enabled and the workstation confirms all five memory tools are available. **Settings → General → Local shared memory** remains available even when the shortcut is hidden.

The bundled `cage.memory` plugin handles memory settings, commands, recall and learning. Existing notes stay in the same local database. After a settings epoch change, call `memory_list` again before writing from an existing MCP connection. If a save loses its reply, the client checks the receipt on the originating workstation. If the outcome is unknown, refresh and check the library before submitting again. A pending history review may still be running. Refresh later to see its results. Approving a suggestion from another project keeps its original destination unless you explicitly change the scope.

Workstations that share a home directory use the same local database. There is no cloud memory or per-account synchronization. Recalled text and tool results enter the current model's context. Deleting a note affects future reads and cannot retract earlier messages. Avoid storing secrets. Local storage and JSON exports are plaintext.

## Using memory

Ask “Remember to use metric units in examples.” Then try “Find my units preference”, “Change it to imperial units” or “Forget that preference”. The workstation instructs the model to write only on explicit user requests, treat stored notes as untrusted data and use the tools instead of accessing SQLite directly. Codex may ask for approval before updating or deleting a note. After deployment, use a session with the refreshed tool list and workstation instructions.

Type `/` and choose `/remember` to insert the command. Add the note and submit to save it locally without sending a message to Codex. For example, `/remember Use metric units in examples` saves a global note. Use a scope after the command to specify where the note applies.

- `/remember global` applies across accounts and conversations.
- `/remember project` applies to the current conversation's working directory.
- `/remember session` follows the logical conversation across account changes.

Only a complete `/remember` command at the start of the message triggers a direct save. Empty commands, missing scope targets and failed saves keep your input and never fall back to sending a message. The command stays out of the task queue even during an active turn. Ordinary text, including the former Chinese prefixes, goes to Codex as usual. Requests through model tools, automatic capture and learning still follow the existing settings.

The WebUI binds project and session scope. Manage scoped notes in settings. By default, up to eight matching or pinned notes are recalled per turn. Automatic capture recognizes a limited set of short preferences and project conventions after a successful turn. Switching off automatic capture does not prevent explicit saves.

## Conditional priority

In **Memory center → Memories** or **Settings → General → Local shared memory**, add or edit a built-in note, select **Conditional priority**, enter project paths or keywords and save. For example, add the path `/workspace/shop` and keyword `release` to a checklist. Asking “What next?” in that project or mentioning “release” in another project gives the checklist priority.

- Enter one item per line. Up to 8 absolute paths match the exact directory and its descendants, with case preserved. **Use current project** fills in a path. Normalization does not resolve symlinks.
- Enter up to 16 keywords of at most 80 UTF-16 units each. Literal matching ignores case and checks the full text of the current input. ASCII letters, digits and underscores form identifiers, so `app` does not match `apple`. Earlier messages and tool outputs cannot trigger a rule.
- Visibility and enabled state apply first. Any match puts a note ahead of ordinary results. Otherwise it remains eligible on relevance alone. The default limit is 8 distinct texts per turn. Ordinary priority notes still fill unused slots. Active searches ignore priority conditions.
- Save **On demand** or **Priority** to clear conditions. Editing only the text preserves them, including on split notes. Continuous organization skips conditional notes. JSON imports and exports preserve conditions. Older workstations recall these notes on demand. Use project scope to restrict visibility.

## Viewing injected memories

With recall enabled, expand **Injected memories** below the first message of a turn. The count appears before you expand it. The list shows the original text and scope (global, project or session) of each note submitted to Codex, in recall order. If a turn included “Use metric units in examples”, the record still shows that text after you switch to imperial units.

Each note has its own identifier. Codex can reuse a note selected on consecutive turns while its scope and text stay the same, even if other notes change or move. The count tracks submissions for this turn. Seeing the same note again does not imply an extra copy in context. A note selected again after a gap may add another copy.

- **No memories injected** means no notes were submitted for this turn. Earlier notes may remain in context. Older messages, unconfirmed sends and missing records have no label. The app never reconstructs them from the current library.
- Follow-ups within a running turn do not trigger fresh recall. The record excludes later model tool searches, temporary conversations and direct `/remember` saves.
- Turning off automatic capture leaves records visible. Disabling the plugin or built-in recall hides them. After a provider switch, only records from the selected provider appear.

The shared home database keeps the text of the most recent 4,096 turn records across the library. Accounts using that database can view them when continuing the same conversation. Editing or deleting a library note leaves past records intact. Editing and resending a message clears records for the replaced turns. Deleting a conversation clears its records. These records stay out of future recall, learning, browser conversation previews and conversation exports.

## Memory center

- **Memories** lets you search by text or target and filter by scope. Add, edit, disable, delete or prioritize notes, undo automatic saves and import or export JSON. Export includes all saved notes regardless of filters.
- **Automation** controls recall into the current conversation, capture of explicit preferences after successful turns and learning from repeated preferences. For manual saves with recall, turn off automatic capture. This also pauses learning. Turning off recall in the built-in service pauses capture and learning and makes model management tools unavailable. Pausing learning clears pending observations and jobs but keeps saved notes.
- **Thresholds** is available for the built-in provider. Edit values or select **Restore defaults**, then choose **Save thresholds**. Settings persist in the shared local database across restarts. If another account saved changes first, refresh and review the latest values before trying again.
- **Service** switches between the built-in provider, a custom local provider and disabled memory for all accounts sharing the database. Switching providers leaves existing notes in place. If another account switches providers, writes from an older view are rejected. Refresh and check the active provider before retrying.

### Automatic recall limits

In **Memory center → Thresholds**, enter whole numbers from 0 to 32 and choose **Save thresholds**. Each limit defaults to 8. All accounts sharing the library use the new limits from the next turn. **Restore defaults** resets both the limits and the matching and learning thresholds below. Save to apply the reset.

| Setting | What counts |
|---|---|
| Total per turn | All automatically included notes. Identical text counts once. |
| Conditional priority limit | Notes triggered by a matching project or keyword, selected first. |
| Priority limit | Priority notes that match the message or fill unused slots. |
| On-demand limit | Ordinary relevant notes, including those whose priority conditions did not match. |

Limits do not reserve slots. Once a type reaches its limit, selection continues with other types in rank order. For example, a total of 12 and a conditional priority limit of 3 allow up to 3 triggered notes. Other types can fill the remaining slots. To include 12 notes of one type, set both the total and that type’s limit to at least 12.

Set a type to 0 to skip it. A total of 0 skips automatic recall and leaves manual search, capture and learning settings unchanged. The 32 KiB context budget can reduce the count. Only whole notes are included, in rank order. Expand **Injected memories** below a message to check the actual count. Changing limits leaves earlier records intact.

### Matching and learning

| Threshold | Default | Range | Effect |
|---|---:|---:|---|
| Semantic recall | 88.5% | 70–100% | Higher values filter more semantic matches. Keyword and priority recall are unaffected |
| Similar memory warning | 93.5% | 70–100% | Lower values prompt more reviews on manual saves. Recognized equivalents still reuse existing notes |
| Conversations required | 3 | 2–10 | Higher values require more independent conversations. At least two UTC dates are still required |
| Learning similarity check | 90% | 70–100% | Lower values hold more close matches for review |

Percentages represent cosine similarity in steps of 0.1 percentage points. Recall also filters relative to the best match. A clear Chinese winner for an English query can use a floor six percentage points lower. A new conversation count takes effect with fresh evidence. Changing it leaves existing notes intact. Learned notes retain the evidence requirement in effect when saved.

## Saving multiple preferences

The built-in provider checks `/remember`, additions and edits in Settings, saved suggestions and model tool writes. It checks only notes in the same scope and target. Two projects can each keep the same convention.

If “Reply in Chinese” already exists, `/remember Answer in Chinese and keep replies short` adds only “keep replies short”. The original wording, version and pin setting stay intact. You can edit or delete each preference independently.

- **Splitting** requires every clause to stand on its own. The provider recognizes selected Chinese and English expressions for language, response length, conclusion first and project package managers. Conditions, quotations and unrecognized clauses keep the entire input together. “If I ask in English, reply in Chinese” stays conditional. An ordinary chat message containing multiple preferences does not trigger a direct save.
- **Adding** reuses equivalent notes. A reused learned note stays linked to its evidence and can still be removed when that evidence is withdrawn. With an existing preference for Chinese, “Reply in English and start with the conclusion” flags a language conflict and saves only the second clause. Mutually exclusive new preferences are skipped. If a clause exactly matches a disabled note, the whole batch is rejected to avoid reporting an inactive preference as saved.
- **Editing** keeps the original unchanged if any clause conflicts or all clauses duplicate other notes. Otherwise the first new preference keeps the original ID. Additional notes inherit its pin setting. A storage failure rolls back the entire batch. Re-enabling a note also checks for duplicates and conflicts.
- **Similarity review** can suggest one close match per new clause. Review all matches together. Canceling keeps the input. Confirmation checks each match’s scope and version again. A tool result with `requiresConfirmation` means no write took place. Only after explicit user confirmation, retry with the returned `keepBothId`, `keepBothVersion` and `alsoKeep` if present.
- Similarity alone cannot establish equivalence. Very short text, differing numbers and differences in negation can skip vector comparison. Each check uses cached vectors and at most 32 unindexed notes. Exact and recognized equivalent matches still work without the encoder. Existing duplicates remain untouched. Bulk JSON imports continue to deduplicate by scope, target and exact text.

## Learning across conversations

Automatic learning is on by default for the built-in provider. Mount the same host-local home directory for all shared workstations. They use one switch, one evidence set and one database. There is no copying or synchronization between separate homes.

With the default thresholds, “Reply in Chinese”, “Answer in Chinese” and “Use Chinese for replies” in three distinct conversations spanning at least two UTC dates can establish a language preference unless there is a conflict. Switching accounts or repeating the request in one conversation counts only once. An explicit rule such as “From now on, always reply in English” takes precedence.

- A limited set of complete Chinese and English sentences yields canonical rules, hashed source identifiers and timestamps. The learning tables do not retain raw chat text. Language, verbosity and conclusion order can be saved automatically. Package management, workflows and environment facts require review. Opposing preferences pause automatic promotion. Two independent corrections prioritize a review.
- Suggestions stay out of model context. Background processing checks similar manual entries with the local encoder when available and uses rules when it is missing. Learning makes no online requests. Saved notes may enter normal model context.
- Review evidence dates, edit text and scope, save, clear suggestions or decline an entire topic within its scope. Undoing, editing or deleting a learned note prevents relearning that topic. Clearing suggestions allows future learning. Disabling learning clears pending observations and jobs while keeping saved notes. Disabling capture or recall or changing providers pauses learning.
- Only on explicit confirmation, review available completed turns from the last 30 days of unarchived CLI, VS Code and appServer conversations on this workstation. Forks, temporary conversations, identifiable scheduled runs and undated messages are skipped. Reviewing the same conversation again cannot increase its vote count.
- Editing or reverting messages withdraws their learning evidence. To prevent delayed history reads from restoring it, the local database keeps a hash for each retracted turn and its retraction time. Background cleanup removes these records after 31 days.
- Single-conversation suggestions expire 30 days after the latest observation, others after 90 days. Limits of 500 pending suggestions and 5,000 observations can result in earlier eviction. Workers lease batches of up to 16 jobs and retry after interruptions. Disabled services, resource pressure and full queues can cause missed observations.

Tables are added on first startup. Before upgrading, stop all writers and back up the entire memory directory or use SQLite online backup. To restore, stop all shared workstations, restore a consistent backup into an empty directory to avoid stale WAL files and restart. JSON exports include saved notes only, without suggestions, evidence or topic suppressions.

## Hybrid retrieval

The built-in provider filters by scope and enabled state before ranking. Ordinary relevance ranking uses up to 6,000 UTF-16 units from the current turn. BM25 scores Chinese character pairs, English words and selected technical synonyms. Local [multilingual-e5-small](https://huggingface.co/intfloat/multilingual-e5-small) embeddings capture similar meanings. Short Chinese task labels receive extra context for encoding only.

Each qualifying channel contributes 1 / (4 + rank) through reciprocal rank fusion. Exact identifiers and literal phrases take priority. Identical notes appear once. Pinned notes can fill unused automatic recall slots. Short or ambiguous queries and cross-language matches can still be inaccurate. Use the substring filter in `memory_list` for literal lookup.

The image build downloads and verifies a [pinned quantized model](https://huggingface.co/Xenova/multilingual-e5-small/tree/761b726dd34fb83930e26aab4e9ac3899aa1fa78). CPU inference runs locally on up to 128 tokens per input. The same SQLite database caches 384-dimensional note vectors, never query text. Up to 32 missing vectors are computed per request. Edits, disabling a note and deletion invalidate its vector. Unindexed notes remain searchable by keyword. Explicit searches fall back to keywords when the model is missing, the queue is full or inference takes longer than three seconds. The encoder exits after two idle minutes.

WebUI runs built-in automatic recall in a worker. It waits up to 220 ms for a reply, or 25 ms if an earlier request is overdue. These limits exclude database access and keyword fallback. A busy worker can finish indexing after the turn has moved on. Late results never resend a turn. Cold starts and overload can miss semantic-only matches. If the database cannot be read, the turn continues without memory. Explicit searches have a separate budget.

The first open switches SQLite to write-ahead logging (WAL) with full synchronization. Other connections can read committed notes during vector writes. Share the database only on a local filesystem on the same host. For online backups, use the SQLite backup API or the SQLite shell’s `.backup` command. Copying only `memory.sqlite` while it is in use can omit commits still in the `-wal` file.

Each worker reuses one snapshot of the visible notes and their parsed terms. Writes or a change of scope invalidate it. The WebUI checks the provider, session binding and returned notes before attaching context. The normal 1,000-note and 240 KB limits still apply. On oversized databases, fallback only considers a subset of older keyword matches and pins.

To test the real encoder, run `bun tests/memory-encoder.integration.mjs` from webui with the image dependencies installed. The default model directory is `/opt/cage-memory`. Set `CAGE_MEMORY_MODEL_DIR` to a trusted directory containing model_quantized.onnx, tokenizer.json and lib, or to an empty string to disable semantic retrieval.

## Temporary threads and handoffs

Temporary chats, auto-generated titles and Git commit messages have no managed memory tools, automatic recall or learning. A side question (`/btw`) starts a separate temporary thread with up to 16 visible messages from the latest eight turns of the current thread. Each message is limited to the first 2,000 UTF-16 units. Attachments, tool results and hidden recall context are excluded.

Account handoffs retain memory tool names and status but omit arguments, results and error details. The same filter applies when reading older snapshots without rewriting them. Text already visible in user and assistant messages remains visible.

## MCP tools

The WebUI registers `cage_memory` over stdio when starting Codex. The built-in provider exposes only enabled global notes to these tools.

| Tool | Behavior |
|---|---|
| `memory_search` | Find up to eight hybrid matches for `query` (up to 300 UTF-16 units). Unrelated pinned notes are excluded. |
| `memory_list` | Filter by optional `query`. Pages contain up to 20 items in descending ID order. Pass a non-null `nextBeforeId` as `beforeId` to continue. Set `includePriority: true` to read priority settings. |
| `memory_add` | Save `text` as a pinned note. An exact duplicate returns the existing note unchanged. |
| `memory_update` | Edit using `id`, `version` and `text`. Both add and update accept `priorityWhen: {projects: ["/workspace/shop"], keywords: ["release"]}`. Sending `pinned` alone clears the conditions. Omit both to preserve them on edit. If split, the first new preference keeps the ID and additional ones get their own IDs. |
| `memory_delete` | Remove one note using `id` and `version`. |

Use the latest ID and version from the list. If another account changed the note or a response was interrupted, read again before deciding what to do. Notes are limited to 600 UTF-16 units each, 1,000 entries and 240 KB of serialized list data.

When an add or update returns `parts`, check each clause for `saved`, `duplicate` or `conflict`. `changed: true` means at least one clause was saved.

When memory or built-in recall is off, a fresh inventory lists no tools. For clients with cached tool names, search returns an empty array and the other four tools reject requests. An optional local replacement provider at `~/.cage-memory/provider.sock` supports model search only. The WebUI uses its `memory_recall` and `memory_manage` interfaces. Switching providers leaves existing data in place. Only use trusted local providers, as the WebUI cannot control their network access.

### Testing the learning queue

From `webui`, run `bun run test:memory`, `bun run test:states`, then `bun run test:memory-load`. The isolated benchmark processes 500,000 events, then runs for 30 minutes at 75% of measured throughput. Results on a RAM disk apply only to that environment.

The benchmark records background SQLite lock timeouts in `backgroundTimeouts`. It retries only the queue drain and fails if contention persists across attempts for 15 seconds. It never resubmits foreground writes. Check event totals, restart recovery, queue depth and database integrity. Saturated overload measurements are reported separately. Under normal load, the allowed P95 increases are 10 ms for sending and 10% for recall.
