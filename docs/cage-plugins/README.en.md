# Cage workstation plugin API v1

[简体中文](README.md) | [Manifest](v1/memory.manifest.json) | [Configuration](v1/memory.config.json) | [Types](v1/contract.d.ts) | [Update example](v1/example.configure.json)

The [privacy masking plugin](redaction.en.md) manages rules, previews and check records. The host enforces both checks. Preview is the default.

In a regular chat, click **Supervisor mode** next to **Auto-switch accounts and continue** in the composer or send `/supervise`. Choose **Start supervision**. [Supervisor mode](supervisor.en.md) uses a separate chat to review the original goal and progress after each turn. Automatic follow-ups appear on the left with a **Supervisor** label. Your messages stay on the right. Choose a follow-up limit (five by default) or unlimited follow-ups. Automatic account switches preserve the original goal and count. Reviews and follow-ups use account quota.

**Implementation status.** The [workstation host](../../webui/cage-plugins.js) loads the bundled [memory plugin](../../webui/plugins/memory/memory-plugin.js). All seven v1 actions are implemented for `cage.memory`. The [browser client](../../webui/public/plugin-client.js) uses [memory operations](../../webui/plugins/memory/memory-operations.js) for settings, paged reads, changes, receipts and review jobs. The plugin also registers recall, capture, invalidation, learning and the MCP service. Legacy `host/memory` calls use the same storage and adapter. Older writes without sufficient version or destination information require a refresh.

A catalog entry with `configurable: true` allows configuration even with no active operations. Requests from the center and slash command carry `source` set to `center` and `remember` respectively. This adds checks and never grants access. To approve a candidate at its original destination, omit all three destination fields. The transaction checks the reviewed data revision before using the stored scope and target. Changing the destination requires a new validated selection.

The sections below include the broader design. The workstation registers bundled memory and [Agent rooms](../agent-rooms.en.md). Rooms use separate storage and run under the workstation or shared account gateway. The clock is a runtime test example. Registration is synchronous, handlers can be asynchronous, and private adapter types may differ from the proposed SDK. There is no external module loader. Stop all workers sharing a home before upgrading. The runtime does not enforce an upgrade lock across mixed versions.

Visible pages refresh the catalog every five seconds and on settings notifications. Each workstation caches successful probes for 15 seconds and failures for five. A shortcut may briefly outlast an outage. Memory center actions recheck the tools before proceeding. Normal chat does not wait for these probes. See [memory isolation](../local-memory.en.md).

### Shipped boundaries and verification

The [memory package](../../webui/plugins/memory/) owns the library, learning and recall workers, model installation, MCP entry point, instructions, translations and interface. The [server registry](../../webui/bundled-plugins.js) and [browser registry](../../webui/public/bundled-views.js) select trusted packages at build time. The [grant list](../../webui/bundled-grants.js) is independent of package permissions. The workstation routes calls and combines context. The browser only mounts local renderers. It drops contributions when the catalog is absent, duplicated or incompatible.

[Injected memories](../local-memory.en.md#viewing-injected-memories) uses the read-only `injections` operation. Once the native service acknowledges a turn, the workstation records the memory block from the final context under the logical conversation root and turn ID. The browser requests counts for one `root` and up to 64 distinct IDs in `turns`. Expanding a record requests one turn with `detail: true`. Missing records are omitted. A confirmed empty record returns `count: 0`.

To ship without memory, omit the package, its registry entries and its grant. Keep the empty plugin directory in the image build context. The core retains [reserved identifiers](../../webui/public/plugin-reservations.js) to protect old drafts, block overrides and redact private tool results even after removal. Cloud memory and telemetry stay disabled. Removing the package does not delete user data.

Run `bun tests/without-plugins.mjs` in `webui` to build a temporary distribution without any package source, check the browser and complete a real CLI turn against a local model fixture. Run `bun test tests/cage-plugins.test.js tests/memory-plugin.test.js` for the isolated clock, registration, RPC, recovery and shared-account tests. The [runtime](../../webui/plugin-runtime.js) supports read-only bundles without storage. A writing plugin supplies its own transactional adapter, receipts and recovery. Persistent memory uses a single existing home database.

The optional legacy endpoint returns `expectedGeneration` and `expectedRevision` on reads. Older writers need those values and the observed epoch or a matching guarded view. A stale writer must refresh. A managed MCP connection can still read after re-enabling the provider. Mutations require a fresh successful `memory_list` after its settings epoch changes. Listing tools alone does not restore write access.

The investigation and failure reproductions below describe the pre-change baseline at `b8f9ff6` with the then-current working tree.

Start with **trusted modules shipped with Cage, a host on each workstation and declarative UI contributions**. Migrate `cage.memory` first. Show Memory center in the sidebar only when the workstation confirms that the built-in memory MCP is usable. Keep the recovery control in General settings. The visibility fix can ship independently. The plugin host lets a single activation decision cover UI, commands, tools, turn hooks and jobs.

## 1. Investigation

| Boundary | Current behavior and consequence |
|---|---|
| Deployment | The [account generator](../../scripts/accounts.py#L68) separates gateway, workers and browsers. A shared workspace, shared home and shared account are distinct. Each account retains its own .codex mount under shared HOME. Run modules on the standalone workstation, account worker or remote child. Keep authentication, routing, handoff and shared history on the Hub. |
| Existing plugins | The [catalog](../../webui/extension-catalog.js) manages the native Codex marketplace. Its [import format](../../webui/public/extension-catalog.js#L5) already uses `codex-cage-plugin-v1` for a marketplace reference. Preserve `/plugins`, `plugin/*`, `host/catalog` and that format. A marketplace reference must never load Cage code. |
| Browser transport | [Account routing](../../webui/public/account-routing.js) binds the destination at authentication. The [gateway](../../webui/account-hub.js#L76) sends ordinary WebSocket RPCs through [dispatch](../../webui/shared-conversations.js#L724) to worker HTTP RPC. Isolated accounts reject `cage/*`. Ordinary requests are limited to 256000 bytes, with a default 35 s deadline and 30 s for native RPC. Use `host/cagePlugins` and return job IDs for lengthy work. |
| Tools | [Startup](../../webui/server.ts#L164) registers `cage_memory` and `cage_station`. [Station MCP](../../webui/station-mcp.js) uses a private Unix socket. [Memory stdio](../../webui/plugins/memory/memory-stdio.js) creates another service instance, so a WebUI process flag alone cannot revoke access. Verify inventory, policy and execution separately. |
| Turns | [Project moves](../../webui/thread-projects.js#L50) may change cwd. [Handoff](../../webui/shared-conversations.js#L609) distinguishes the logical root from the writable native thread. [Submission receipts](../../webui/server.ts#L297) and [notifications](../../webui/server.ts#L391) arrive separately. Neither the selected view, title nor a start notification proves ownership. |
| Persistence | [Memory service](../../webui/plugins/memory/memory-mcp.js), [background recall](../../webui/plugins/memory/memory-background.js) and [learning](../../webui/plugins/memory/memory-learning.js) maintain distinct settings epochs, recall generations, evidence and leases. Enforce consistency inside storage transactions. |
| UI | [Sidebar](../../webui/public/index.html#L70), [settings](../../webui/public/session-tools.js) and [submission](../../webui/public/app.js#L2453) have separate mounting paths. Project available entries centrally and reuse the existing dialog and controls. |

**Isolated observation.** With an empty HOME, real WebUI and Codex subprocesses and a local synthetic model, we queried `mcpServerStatus/list` with `serverName=cage_memory` and `detail=toolsAndAuthOnly`. Default, capture off, recall also off, service off and built-in reselected all returned the same five tools with workstation-level `runtimeStatus:null`. These probes took 171–538 ms. Keep probing off the turn path. Selecting the built-in service again left recall disabled.

**Reproduced isolation gap.** The [temporary thread manager](../../webui/temporary-threads.js#L41) disables both managed MCPs. The [Git message generator](../../webui/public/git-panel.js#L160) directly creates an ephemeral thread. Replaying that sequence with a fictional diff returned an ephemeral thread with all five tools. The single model request included a pinned test note. Checking `temporary.has(id)` alone misses this case. Fix it and add regression coverage before migration.

Three additional isolated checks inform the v1 contract.

| Path | Observation with synthetic data | Migration check |
|---|---|---|
| [Undo learned memory](../../webui/plugins/memory/memory-learning.js#L106) | A request with version 2 removed a version 1 note | Compare the supplied version in the transaction. Preserve the entry and evidence on mismatch |
| [Socket search](../../webui/plugins/memory/memory-mcp.js#L150) | With empty directory and thread, recall accepted all three scopes from a mock service | Filter model searches to global results. Drop project or session results without the corresponding context. The trusted provider must still verify each target because the legacy reply omits it |
| [Handoff projection](../../webui/shared-activity.js#L48) | Normal display omitted synthetic tool arguments and text results. Handoff retained both | Keep only name and status for managed memory tools. Filter arguments, outputs and error text on write, legacy snapshot read and [further handoffs](../../webui/shared-conversations.js#L571) |

## 2. Manifest, configuration and grants

| Document | Contract |
|---|---|
| [manifest.schema.json](v1/manifest.schema.json) | A package's `cage.plugin.json` declares identity, versions, scope, active modes, requested permissions and contributions. A build-time registry binds each trusted ID to code, settings and operation validators and views. No script paths, URLs, command lines or dynamic imports. |
| [config.schema.json](v1/config.schema.json) | One complete logical document per plugin for read, replacement and export. Validate the envelope, match ID, mode and settings version to the manifest, then validate `settings` with the registered schema. All three checks are mandatory. |
| [memory.settings.schema.json](v1/memory.settings.schema.json) | Use integer thousandths. 885 means 88.5%, range 700–1000. Divide by ten at the current percentage boundary and preserve one decimal place on the return trip. The conversation minimum is 2–10 across at least two UTC dates. |

Use UTF-8 JSON, at most 64 KiB per manifest or configuration, depth 16. Reject duplicate keys when first parsing raw files and plugin requests. The current WebSocket and HTTP paths lose duplicates before schema validation. Enforce this at the initial parser. Reject type coercion, network references and credentials. Require supported `schemaVersion` for file structure, `apiVersion` for runtime operations and `settingsVersion` for migrations. The package release uses `version`. Preserve unknown future data and refuse to overwrite it with defaults.

**Registration order.** Validate shape, cross-field rules, host grants and stored settings. Activate and publish once. Reject duplicate IDs, duplicate local IDs of the same kind, command and MCP collisions and reserved names at build time. A view is identified by plugin ID and local view ID. A command references a declared operation and may only narrow its availability. A nonempty `when.modes` must be a subset of declared modes. `requireMcp` defaults to false and requires an MCP declaration when true. Icons, views, jobs and handlers require unique trusted bindings. Quarantine mismatches at runtime.

**Grants.** A release-controlled allowlist binds each ID, package digest, permission ceiling and allowed host roles. A declaration requests access. Browsers cannot grant it. Deny activation on missing required grants. Turn subscriptions need `turn.metadata`, text requires `turn.text`, context providers also need `context.provide`. Retractions, explicit reviews, jobs, MCP and a local provider require `history.invalidate`, `history.review`, `jobs.run`, `mcp.serve` and `provider.local` respectively. Storage permissions must match scope. Same-user processes, Bun workers and same-origin scripts can bypass application APIs. Do not run code supplied by marketplaces, projects, shared homes or uploads in v1. Third-party execution requires separate OS isolation, network, signing and upgrade design.

**Storage.** Declare `account` for ordinary plugins with configuration in `$CODEX_HOME/codex-cage/plugins.sqlite`. Only explicitly granted `home` modules can share state on the same mount. Only memory receives this grant in v1. Map it directly to the existing `~/.cage-memory/memory.sqlite`. No account copies, fallback when a required mount is missing, cross-home synchronization, cloud memory or telemetry. Projects and logical sessions constrain data access and cannot override grants. Examples introduce no second store. Host-owned settings need no plugin storage permission. Plugin business data requires the matching grant. Check mounts before opening storage and grants before processing data, including [warmup](../../webui/server.ts#L246), [recall workers](../../webui/plugins/memory/memory-worker.js#L9), learning jobs and stdio.

### Authoritative memory settings

| Field | Existing state | Behavior |
|---|---|---|
| `mode` | `preferences.provider` | All plugins reserve `off`. Memory supports `builtin` and `socket`. Switching leaves existing notes in place. |
| `settings.recall` | `settings.enabled` | Gates built-in recall and model tools. General settings still supports manual management. |
| `settings.capture` | `preferences.capture` | Allows automatic saves. Turning it off preserves manual saves. |
| `settings.learning` | `learning_config.enabled` | Learning runs only when all three switches are on in built-in mode. |
| `settings.thresholds` | `memory_thresholds` | Map recallPermille, similarPermille, relatedPermille and conversations to recall, similar, related and conversations. Preserve threshold version and evidence requirements at promotion. |
| `settings.recallLimits` | `memory_recall_limits` | Built-in automatic recall uses `total`, `priority`, `conditional` and `onDemand`. Each accepts an integer from 0 to 32 and defaults to 8. Supply all four or omit the object to preserve existing values. Changes share the threshold version. See [counting rules](../local-memory.en.md#automatic-recall-limits). |

See [defaults](v1/memory.config.json). Existing settings take precedence. When disabled, read the underlying settings rather than the disabled display snapshot. Confirm removal of pending observations and jobs before pausing learning, capture, recall or leaving the built-in provider. Preserve saved notes. The trusted local `provider.sock` keeps its own recall switch and existing protocol. Retain inactive built-in parameters and never mirror external provider data.

## 3. Visibility and lifecycle

Reserve `/settings/cage-plugins` and General → Local shared memory for recovery. The optional view appears after Task center in the sidebar. Sort ties by plugin ID then view ID. Render only IDs returned by the current workstation's catalog with a matching local renderer. Hide on initial load, disconnection, unknown grants and version mismatch. Recheck deep links, shortcuts and handlers. Preserve a copyable draft and stop submissions when disabled.

| Effective state | Center | Recall | Capture and learning |
|---|---|---|---|
| Built-in, recall on, all five tools usable | Visible | On | According to switches |
| Same with learning or capture off | Visible | On | Capture off also pauses learning |
| Built-in, recall off | Hidden | Off | Paused |
| Built-in working, MCP unavailable | Hidden | Local recall can continue | Follow local service and switches |
| Encoder unavailable, MCP healthy | Visible | Keyword and priority fallback | Rule checks remain |
| Custom local service | Hidden | Provider dependent | Existing capture policy, no built-in learning |
| Off, denied or missing mount | Hidden | Off | Paused |

`requireMcp` requires **all declared tools to be usable on the current workstation**. Check managed registration, unique server name, current activation, local environment, application policy, tool errors and tool inventory. Accept ready, connected or the observed null status with a complete inventory. Deny disabled, failed, absent or timed-out results. Coalesce probes on startup, configuration changes, MCP reload and recovery. Invalidate obsolete results. Catalog reads use snapshots. Active clients recheck the lightweight shared revision at least every five seconds, immediately on focus or reconnect. Revalidate sensitive operations at execution.

Normal activation follows `off → starting → active`. Optional dependency failures enter `degraded` and publish only available contributions. Required failures enter `failed` with cleanup and explicit retry. Disable first revokes access transactionally, then progresses through `stopping → off`, releasing timers, subscriptions, leases, encoders and callbacks. Reconfiguration retires the previous generation first. A failed start cannot restore old grants. Keep host diagnostics available. In failed state, submitting the same valid configuration explicitly retries activation with a new generation and unchanged revision. For corrupt or unknown versions, show diagnostics and refuse overwrites.

Built-in memory accepts optional `priorityWhen` on `add`, `edit` and each item in `import`. The [matching rules](../local-memory.en.md#conditional-priority) apply to both automatic retrieval and timeout fallback. Conditions rank visible notes only and cannot grant access or bind a target.

Preserve `cage_memory`, its five global tools, schemas and approval hints. In socket mode only model search is available. Reserve `cage_station` and `history_*`. Bind stdio to the originating workstation instance and generation at launch. Recheck authorization and generation on every call. Old processes cannot adopt a new generation themselves. When disabled deny operations, returning an empty list for legacy search. A reload can update inventory, but earlier model context may retain names. Never interrupt a turn to refresh inventory. Stdio calls without trusted thread identity cannot choose projects, roots or accounts. Disable managed MCPs before creating ephemeral threads.

The local `/remember` command maps to `add` when management is available for built-in or socket mode. When disabled, remove the suggestion but keep an exact leading-token guard. Retain the draft and prevent delivery to the model, steering or queue. Leave ordinary chat untouched. Use zh-CN and en labels, [panel-kit](../../webui/public/panel-kit.js) controls and separate [ui-values](../../webui/public/ui-values.js) nodes for user text and numbers.

## 4. Interfaces

[contract.d.ts](v1/contract.d.ts) defines signatures. Use the same build registry on both sides, keyed by ID and version. The browser resolves labels, icons, command bindings and settings schemas locally. Refuse incompatible versions. The independent [account clock](v1/clock.manifest.json) uses its own [settings](v1/clock.config.json) and [validator](v1/clock.settings.schema.json) for a read-only operation with no MCP or turn access. See the [sample module](v1/clock.ts).

| Layer | Responsibility |
|---|---|
| API adapter `Transport` | Bind the authenticated destination. Carry versioned requests, results, invalidations and safe error codes unchanged over WebSocket or HTTP/SSE. Never replay writes on fallback. |
| Convenience API `PluginClient` | `catalog/get/configure/read/run/receipt/job/onChanged`. Derive concurrency guards from snapshots. Validate forms, unsubscribe and suppress stale results. The initiating UI creates one request ID per intent and retains it. |
| Workstation `PluginModule` | `activate(host)` registers declared `provideContext/on/operation/job/mcp` handlers and returns cleanup. The host owns resources per plugin generation and cleans up partial activation. Handlers get immutable projections, local abort signals and absolute Unix millisecond deadlines. |
| Trusted domain adapter | `MemoryFactory` receives only the bound database's `MemoryPorts`. The host resolves projects and roots, authorizes history review, projects eligible evidence and checks versions inside storage transactions. No generic raw RPC, SQL, filesystem, environment, DOM or Hub credentials. |

The static browser registry resolves `BrowserBindings` by local view ID and command name. Pass a dedicated mount node and plugin-bound `ViewContext` only to trusted renderers. On account switch, disable or close, abort first, clean up subscriptions, nodes and pending requests, then discard late replies. A command parser produces inputs only. The host chooses the manifest-bound operation and effect. Preserve drafts on parse failure.

### Browser protocol

The [request schema](v1/request.schema.json) validates params. The [result schema](v1/result.schema.json) covers results and its `#/$defs/invalidation` covers invalidation payloads. Register config, manifest, request and result schemas locally under their filenames in that order using JSON Schema 2020-12. Disable remote resolution. Use lowercase UUIDv4 request IDs. Validate the selected plugin settings and operation bindings separately. The examples use synthetic concurrency tokens. Read fresh values from `get` before saving.

In the [catalog example](v1/example.catalog.json) the built-in store is manageable but MCP is unavailable. The `remember` command remains available and `center` stays hidden. The disabled clock exposes nothing. Return each plugin ID once. Validate references at the host and match replies to the action, target, request or job ID on the client. Reject mismatches.

Add only `host/cagePlugins` to the [browser allowlist](../../webui/server-security.js#L5). Return early in [dispatch](../../webui/server.ts#L526) to avoid native fallthrough and thread path collection. Retain `rpc/result` and `rpc/error`. Each request carries `apiVersion:1`, `action` and, except for catalog, plugin `id`.

| Action | Additional fields | Main response fields |
|---|---|---|
| `catalog` | None | `entries` with state, reason, scope, versions and available view, command and operation IDs. No notes, settings or secrets |
| `get` | None | `snapshot={entry,config}`. Valid disabled configurations remain readable |
| `configure` | Guards, write fields and complete `config` | `receipt` and optional committed snapshot. Includes mode changes |
| `read` | Guards and `operation,input` | `output` for read effects only |
| `run` | Guards, write fields and `operation,input` | `receipt` and optional `output` for write or job effects |
| `receipt` / `job` | `requestId` / `jobId` | Scoped operation receipt or job state |

The [example request](v1/example.configure.json) disables capture. Guards are `expectedGeneration` for the workstation activation and `expectedRevision` for persisted settings. They are opaque equality tokens without authorization value. Writes carry UUID `requestId` and boolean `confirmed`. Confirmation cannot override permissions. Resolve actor, location, effect and targets from authenticated routing and trusted bindings. Reject extra fields, mismatched effects, foreign IDs and unregistered handlers. Validate inputs and outputs. Expose only the stable error codes in the declarations and sanitized messages.

- **Commit.** Verify caller access before lookup. In the transaction deduplicate by plugin, storage scope and request ID and check the originating workstation. Return the original receipt for identical parameters and reject different parameters with the same ID. For fresh requests recheck grants, activation, configuration revision and record versions. Commit writes and receipts together. Increment the revision once per changed configuration and skip unchanged columns. Route legacy `host/memory` through the same adapter, retaining epoch, threshold and record checks. Require refresh when legacy clients omit required guards. Never substitute current versions. All switches, provider and threshold changes affect the revision.
- **Recovery.** Store a request digest, outcome, revision and optional job ID. Retain receipts 24 hours, at most 4096 per plugin scope. Expire only settled records. When full, reject new ordinary writes and reserve a separate transaction path for disabling the plugin, so exhaustion cannot block revocation. Outcomes are pending, committed, rejected and unknown. On interruption query the receipt and reread state. Absent or inaccessible receipts return `plugin_unknown`, which does not prove non-execution. Never replay automatically. A job receipt confirms enqueueing only. Record pending before socket calls. A lost response leaves the outcome unknown. If a worker exits with a pending receipt, lookups return `unknown` after 60 seconds. The original request ID still blocks duplicate delivery. Use `provider-switch` to call the external switch separately. No distributed atomic commit is assumed.
- **Synchronization.** `host/cagePlugins/changed` carries only ID, API version, revision and generation. Invalidate and reread over existing WS/SSE notification paths. On conflict retain the draft and stop writing. Paginate large lists. Respect the gateway limit including the envelope. Preserve existing atomic batch imports and reject oversized batches in full. Explicitly confirmed review starts a job via `run` and uses the existing [history filter](../../webui/plugins/memory/memory-review.js).
- **Mapping.** Translate `MemoryInputs` into existing `host/memory` fields. Never forward client-supplied `input.action`, `topic`, `observed` or internal routing parameters. Map `candidate-save/candidate-reject/candidate-clear/organization-switch/organization-undo/auto-undo/history-review` to the current camelCase actions. Model tools access only enabled global notes. Management can view the whole library. Validate scoped destinations at the host. Export a consistent paged snapshot. A second write after similarity confirmation carries the reviewed IDs, versions and a fresh request ID.

**Scope and version.** Omit a target for global additions. For project or session additions send the physical `threadId` and displayed `target` as assertions. For shared conversations the Hub serializes against the current writer, verifies ownership, handoff status and logical root. The worker checks the actual thread, project and local binding. Standalone hosts perform these checks locally. Reject changed, inapplicable, ephemeral or unverified targets. Use stored scope for edits and deletes. Resolve legacy import destinations to valid bindings, strip internal export fields and reject the whole batch on any unresolved target. Never widen scope to global.

`list` accepts a page size of 1–100, default 50. Return `{items,enabled,dataRevision,nextCursor}` with a null final cursor and management learning snapshot on the first page when applicable. Bind cursors to provider, position and data revision. Note, candidate or evidence changes invalidate pagination with `plugin_stale`. Keep configuration and data revisions distinct. Compare `dataRevision` on candidate actions and note versions on edit, delete and undo in the transaction. For sockets without revisions, detect paging changes by digesting the complete list. Do not expose built-in learning operations.

**Execution.** Read handlers return validated data. For built-in writes perform asynchronous work first, then commit effects and receipts together through the host-bound domain adapter in a short transaction. Similarity review returns a `rejected` receipt with matches and no changes. Partial clause saves return `committed` plus per-clause results. Duplicate requests return receipts only. Never store user text in receipts or replay operation output. The host directly enqueues job operations without invoking an ordinary handler of the same name.

**Job and error semantics.** A job operation must have a matching job ID in the manifest. The host persists the job and receipt together, then dispatches the registered job handler. A background-only job such as learning has no direct browser trigger. Bind receipts and review jobs to a stable private workstation ID distinct from generation and lease. Only the originating workstation may reconcile and reclaim after restart. Other workers can claim only extracted shared learning tasks. Limit history review to eligible completed user text in the last 30 days on the initiating worker. Exclude archived, forked, ephemeral and identifiable scheduled threads. Never expose history pages through the generic API. A stale guard returns `plugin_stale` before execution. Lost transport after dispatch is unknown even if a gateway describes the RPC as rejected. Always reconcile with the original request ID.

### Turn consistency

| Source | `context.provide` | Capture |
|---|---|---|
| Interactive, Web queue dispatch, handoff, edit | Once before actual `turn/start` | Confirmed user submission and successful completion |
| `turn/steer` | None | Correlate each addition separately |
| [Scheduled run](../../webui/schedules.js#L122) | Legacy built-in recall only | None |
| [Native queue](../../webui/native-records.js), other clients | No proven WebUI dispatch point | Never infer input from a notification |
| Temporary, title, Git helper or unknown | Skip | No plugin delivery |
| `/remember` | None | Explicit local operation with no model turn |

1. Record provenance and ephemeral status at creation, fork and resume. Reject browser-supplied internal overrides. Disable managed tools for ephemeral work. Build a `Submission` after project and handoff checks. Use one `attemptId` per attempt and a stable `messageId` for the logical queued message. Handoffs preserve roots, branches get separate bindings. Omit text unless granted. Project only the current user text with the existing 6000 UTF-16 unit recall cap. Require a single eligible original segment for capture. Never learn from truncated text.
2. Run providers concurrently and sort by plugin ID. The proposed shared deadline is 250 ms, including the current 220 ms built-in worker budget and up to 30 ms for fallback and validation. Omit late, absent or failed contributions without rejecting the turn. Limit blocks to 32 KiB each and 64 KiB total within remaining request capacity. The host assigns unique `kind:"untrusted"` blocks. The memory plugin keeps its ordered receipt under `localMemory`. For Codex, each note uses the `localMemory.` prefix and a stable identifier derived from its scope and text. Charge the sum of the serialized entry values against the budget. Prevent overwriting handoff, project changes, earlier edited requests, response preferences or model permissions. Recheck generation, scope and live records at delivery.
3. `submission.resolved` reports accepted, rejected or unknown. Only accepted carries a turn ID. `turn.finished` can arrive first. Correlate by workstation generation, thread, turn and attempt. Deduplicate by eventId. Core reconciles unknown results and emits confirmed outcomes without resending. Skip unprovable capture after restart. General events may be lost and cannot advance a queue, transfer writing rights or authorize approvals.
4. [Edit and resend](../../webui/edit-service.js#L34) uses the original thread. Temporarily exclude evidence in `replacing`. Preserve it after a definite rejection and successful checkpoint restoration. For an effective, unrestored revert commit retractions before notifying `history.invalidated`. Quarantine uncertain evidence pending reconciliation. Never resend automatically. Even while disabled, core records necessary retractions and reconciles before activation without executing disabled module code.
5. [Web queue](../../webui/turn-queue.js) and handoff ownership stay in core. Learning retains unique events, retraction markers, leases and short transactions. Recheck ownership, generation and grants before each job commit. Run inference outside the transaction and never deliver late context twice. Plugin failures cannot alter a sending outcome or unlock an old worker. Filter sensitive fields before writing [handoff records](../../webui/shared-activity.js#L48), which can include tool arguments and textual results.

## 5. Migration and acceptance

1. Fix temporary isolation first. Check model inputs and available tools for Git helpers, automatic titles, side questions and ordinary threads. Establish the existing memory baseline.
2. Add a read-only registry, catalog and permission evaluation. Compare projections with one writer. Cover startup failures, initial visibility, General settings recovery, mobile, both languages, sidebar entries and command drafts.
3. Route tools and settings through one adapter. Quiesce all older workers, stdio processes and jobs sharing the database. Add revision and receipt metadata in place using repeatable transactions. Avoid rewriting preferences or triggering evidence cleanup. Refuse cutover with active old writers. Test two shared accounts and one isolated account, colliding IDs after provider changes, stale settings, repeated disconnects, locks, storage failure and restart.
4. Move context, capture and jobs with mutually exclusive old and new hooks. Exercise the source matrix, reordered receipts, edit recovery, unknown handoffs and load fallback. Rollback first stops new writers. Resume the single old dispatcher only after compatibility and disablement checks. Stay disabled on incompatibility.
5. The [image](../../Dockerfile) includes webui. The [remote installer](../../scripts/remote-install.sh#L9) selects top-level JS/TS, dependency files and public assets. Update static registration, remote packaging, startup guidance, builds, [test selection](../../scripts/related_tests.py) and CI together. Test missing files and mixed versions. No online installation, user scripts, marketplace or generic Hub plugin runtime in v1.

### Verify the examples

After installing the existing WebUI dependencies, run `node docs/cage-plugins/v1/verify.mjs` from the repository root. The [offline check](v1/verify.mjs) covers both examples, structural grant constraints, threshold limits, seven request and result shapes, invalidations and disabled phases. Run `tsc --strict --noEmit --target es2022 docs/cage-plugins/v1/clock.ts` for type checks. Neither requires a service or memory database. Runtime grants, raw JSON parsing, transactions and browser behavior still require implementation tests.

Design references include the [VS Code manifest](https://code.visualstudio.com/api/references/extension-manifest), [Tauri capabilities](https://v2.tauri.app/security/capabilities/) and [JSON Schema 2020-12](https://json-schema.org/draft/2020-12). This document defines Cage's own formats, host placement and permissions.
