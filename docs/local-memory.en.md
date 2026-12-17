# Shared local memory

[简体中文](local-memory.md)

Under **Settings → General → Local shared memory**, select the built-in provider. Workstations that share a home directory use the same local database. There is no cloud memory or per-account synchronization. Recalled text and tool results enter the current model's context. Deleting a note affects future reads and cannot retract earlier messages. Avoid storing secrets. Local storage and JSON exports are plaintext.

## Using memory

Ask “Remember to use metric units in examples.” Then try “Find my units preference”, “Change it to imperial units” or “Forget that preference”. The workstation instructs the model to write only on explicit user requests, treat stored notes as untrusted data and use the tools instead of accessing SQLite directly. Codex may ask for approval before updating or deleting a note. After deployment, use a session with the refreshed tool list and workstation instructions.

To save a pinned note directly, send one of these commands followed by a space and the note.

- `/remember global` applies across accounts and conversations.
- `/remember project` applies to the current conversation's working directory.
- `/remember session` follows the logical conversation across account changes.

The WebUI binds project and session scope. Manage scoped notes in settings. Up to eight matching or pinned notes are recalled per turn. Automatic capture recognizes a limited set of short preferences and project conventions after a successful turn. Switching off automatic capture does not prevent explicit saves.

## Learning across conversations

Automatic learning is on by default for the built-in provider. Mount the same host-local home directory for all shared workstations. They use one switch, one evidence set and one database. There is no copying or synchronization between separate homes.

For example, “Reply in Chinese”, “Answer in Chinese” and “Use Chinese for replies” in three distinct conversations spanning at least two UTC dates can establish a language preference unless there is a conflict. Switching accounts or repeating the request in one conversation counts only once. An explicit rule such as “From now on, always reply in English” takes precedence.

- A limited set of complete Chinese and English sentences yields canonical rules, hashed source identifiers and timestamps. The learning tables do not retain raw chat text. Language, verbosity and conclusion order can be saved automatically. Package management, workflows and environment facts require review. Opposing preferences pause automatic promotion. Two independent corrections prioritize a review.
- Suggestions stay out of model context. Background processing checks similar manual entries with the local encoder when available and uses rules when it is missing. Learning makes no online requests. Saved notes may enter normal model context.
- Review evidence dates, edit text and scope, save, clear suggestions or decline an entire topic within its scope. Undoing, editing or deleting a learned note prevents relearning that topic. Clearing suggestions allows future learning. Disabling learning clears pending observations and jobs while keeping saved notes. Disabling capture or recall or changing providers pauses learning.
- Only on explicit confirmation, review available completed turns from the last 30 days of unarchived CLI, VS Code and appServer conversations on this workstation. Forks, temporary conversations, identifiable scheduled runs and undated messages are skipped. Reviewing the same conversation again cannot increase its vote count.
- Editing or reverting messages withdraws their learning evidence. To prevent delayed history reads from restoring it, the local database keeps a hash for each retracted turn and its retraction time. Background cleanup removes these records after 31 days.
- Single-conversation suggestions expire 30 days after the latest observation, others after 90 days. Limits of 500 pending suggestions and 5,000 observations can result in earlier eviction. Workers lease batches of up to 16 jobs and retry after interruptions. Disabled services, resource pressure and full queues can cause missed observations.

Tables are added on first startup. Before upgrading, stop all writers and back up the entire memory directory or use SQLite online backup. To restore, stop all shared workstations, restore a consistent backup into an empty directory to avoid stale WAL files and restart. JSON exports include saved notes only, without suggestions, evidence or topic suppressions.

## Hybrid retrieval

The built-in provider filters by scope and enabled state before ranking. Automatic recall uses up to 6,000 UTF-16 units from the current turn. BM25 scores Chinese character pairs, English words and selected technical synonyms. Local [multilingual-e5-small](https://huggingface.co/intfloat/multilingual-e5-small) embeddings capture similar meanings. Short Chinese task labels receive extra context for encoding only.

Each qualifying channel contributes 1 / (4 + rank) through reciprocal rank fusion. Exact identifiers and literal phrases take priority. Identical notes appear once. Pinned notes can fill unused automatic recall slots. Short or ambiguous queries and cross-language matches can still be inaccurate. Use the substring filter in `memory_list` for literal lookup.

The image build downloads and verifies a [pinned quantized model](https://huggingface.co/Xenova/multilingual-e5-small/tree/761b726dd34fb83930e26aab4e9ac3899aa1fa78). CPU inference runs locally on up to 128 tokens per input. The same SQLite database caches 384-dimensional note vectors, never query text. Up to 32 missing vectors are computed per request. Edits, disabling a note and deletion invalidate its vector. Unindexed notes remain searchable by keyword. Explicit searches fall back to keywords when the model is missing, the queue is full or inference takes longer than three seconds. The encoder exits after two idle minutes.

WebUI runs built-in automatic recall in a worker. It waits up to 220 ms for a reply, or 25 ms if an earlier request is overdue. These limits exclude database access and keyword fallback. A busy worker can finish indexing after the turn has moved on. Late results never resend a turn. Cold starts and overload can miss semantic-only matches. If the database cannot be read, the turn continues without memory. Explicit searches have a separate budget.

The first open switches SQLite to write-ahead logging (WAL) with full synchronization. Other connections can read committed notes during vector writes. Share the database only on a local filesystem on the same host. For online backups, use the SQLite backup API or the SQLite shell’s `.backup` command. Copying only `memory.sqlite` while it is in use can omit commits still in the `-wal` file.

Each worker reuses one snapshot of the visible notes and their parsed terms. Writes or a change of scope invalidate it. The WebUI checks the provider, session binding and returned notes before attaching context. The normal 1,000-note and 240 KB limits still apply. On oversized databases, fallback only considers a subset of older keyword matches and pins.

To test the real encoder, run `bun tests/memory-encoder.integration.mjs` from webui with the image dependencies installed. The default model directory is `/opt/cage-memory`. Set `CAGE_MEMORY_MODEL_DIR` to a trusted directory containing model_quantized.onnx, tokenizer.json and lib, or to an empty string to disable semantic retrieval.

## MCP tools

The WebUI registers `cage_memory` over stdio when starting Codex. The built-in provider exposes only enabled global notes to these tools.

| Tool | Behavior |
|---|---|
| `memory_search` | Find up to eight hybrid matches for `query` (up to 300 UTF-16 units). Unrelated pinned notes are excluded. |
| `memory_list` | Filter by optional `query`. Pages contain up to 20 items in descending ID order. Pass a non-null `nextBeforeId` as `beforeId` to continue. |
| `memory_add` | Save `text` as a pinned note. An exact duplicate returns the existing note unchanged. |
| `memory_update` | Replace the text of one note using `id`, `version` and `text`. |
| `memory_delete` | Remove one note using `id` and `version`. |

Use the latest ID and version from the list. If another account changed the note or a response was interrupted, read again before deciding what to do. Notes are limited to 600 UTF-16 units each, 1,000 entries and 240 KB of serialized list data.

When memory is off, search returns an empty array and the other four tools reject requests. An optional local replacement provider at `~/.cage-memory/provider.sock` supports model search only. The WebUI uses its `memory_recall` and `memory_manage` interfaces. Switching providers leaves existing data in place. Only use trusted local providers, as the WebUI cannot control their network access.
