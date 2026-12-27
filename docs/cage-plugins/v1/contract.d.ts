// Design contract only. All wire values use UTF-8 JSON. AbortSignal stays local.
export type Json = null | boolean | number | string | readonly Json[] | Fields
export type Fields = { readonly [key: string]: Json }
export type Config = Readonly<{
  format: 'cage.plugin.config'
  schemaVersion: 1
  id: string
  settingsVersion: number
  mode: string
  settings: Fields
}>
export type Phase = 'off' | 'starting' | 'active' | 'degraded' | 'stopping' | 'failed'
export type Reason = 'disabled' | 'initializing' | 'notGranted' | 'incompatible' |
  'invalidConfig' | 'mcpUnavailable' | 'providerUnavailable' | 'resourcePressure' | 'fault'
export type Entry = Readonly<{
  id: string
  version: string
  scope: 'account' | 'home'
  phase: Phase
  reason?: Reason
  revision: string
  generation: string
  views: readonly string[]
  commands: readonly string[]
  configurable?: boolean
  operations: readonly string[]
}>
export type Snapshot = Readonly<{entry: Entry; config: Config}>
export type Guard = Readonly<{expectedGeneration: string; expectedRevision: string; source?: 'center' | 'remember'}>
export type Write = Readonly<{requestId: string; confirmed: boolean}>
export type Target = Readonly<{id: string}>
export type Invoke = Target & Guard & Readonly<{operation: string; input: Fields}>
export type Params = {apiVersion: 1} & (
  | {action: 'catalog'}
  | (Target & {action: 'get'})
  | (Target & Guard & Write & {action: 'configure'; config: Config})
  | (Invoke & {action: 'read'})
  | (Invoke & Write & {action: 'run'})
  | (Target & {action: 'receipt'; requestId: string})
  | (Target & {action: 'job'; jobId: string})
)
export type Receipt = Readonly<{
  requestId: string
  outcome: 'pending' | 'committed' | 'rejected' | 'unknown'
  revision?: string
  jobId?: string
}>
export type Job = Readonly<{
  jobId: string
  state: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' | 'unknown'
}>
export type Result = {apiVersion: 1} & (
  | {action: 'catalog'; entries: readonly Entry[]}
  | {action: 'get'; snapshot: Snapshot}
  | {action: 'configure'; receipt: Receipt; snapshot?: Snapshot}
  | {action: 'read'; output: Json}
  | {action: 'run'; receipt: Receipt; output?: Json}
  | {action: 'receipt'; receipt: Receipt}
  | {action: 'job'; job: Job}
)
export type ErrorCode = 'plugin_incompatible' | 'plugin_invalid' | 'plugin_forbidden' |
  'plugin_disabled' | 'plugin_stale' | 'plugin_confirmation' | 'plugin_busy' |
  'plugin_unavailable' | 'plugin_unknown'
export type Invalidation = {apiVersion: 1; id: string; revision: string; generation: string}

// API adapter. The host binds the account and transport before constructing it.
export interface Transport {
  rpc<P extends Params>(method: 'host/cagePlugins', params: P):
    Promise<Extract<Result, {action: P['action']}>>
  on(method: 'host/cagePlugins/changed', listener: (message: Invalidation) => void): () => void
}

// Browser convenience API. Any writes still require an explicit request ID.
export interface PluginClient {
  catalog(): Promise<readonly Entry[]>
  get(id: string): Promise<Snapshot>
  configure(from: Snapshot, next: Config, write: Write): Promise<Extract<Result, {action:'configure'}>>
  read(from: Entry, operation: string, input: Fields): Promise<Json>
  run(from: Entry, operation: string, input: Fields, write: Write): Promise<Extract<Result, {action:'run'}>>
  receipt(id: string, requestId: string): Promise<Receipt>
  job(id: string, jobId: string): Promise<Job>
  onChanged(id: string, refresh: () => void): () => void
}

// Host-created, immutable facts. IDs are opaque. No prompt, credentials or raw RPC by default.
export type Thread = Readonly<{
  threadId: string
  rootId: string
  projectId?: string
}>
export type Submission = Thread & Readonly<{
  attemptId: string
  messageId?: string
  source: 'interactive' | 'webQueue' | 'edit' | 'handoff' | 'schedule'
  kind: 'start' | 'steer'
  expectedTurnId?: string
  replacing: readonly string[]
  text?: string
  capturable: boolean
}>
export type Resolution =
  | {outcome: 'accepted'; turnId: string}
  | {outcome: 'rejected' | 'unknown'}
export type PluginEvent = Readonly<{eventId: string; generation: string}> & (
  | Readonly<{type: 'submission.resolved'; submission: Submission; result: Resolution}>
  | (Thread & Readonly<{type: 'turn.finished'; turnId: string; status: 'completed' | 'failed' | 'interrupted'}>)
  | (Thread & Readonly<{type: 'history.invalidated'; removedTurnIds: readonly string[]; reason: 'edit' | 'revert'}>)
)
export type Call = Readonly<{generation: string; signal: AbortSignal; deadlineMs: number}>
export type Operation = Readonly<{id: string; input: Fields; requestId?: string}>
export type ContextProvider = (submission: Submission, call: Call) => Promise<Json | undefined>
export type Cleanup = () => void | Promise<void>

// Bundled workstation modules only. Registration is limited to keys in the manifest.
export interface Host {
  readonly config?: Config
  readonly generation: string
  readonly signal: AbortSignal
  provideContext(handler: ContextProvider): void
  on<T extends PluginEvent['type']>(type: T,
    handler: (event: Extract<PluginEvent, {type:T}>, call: Call) => Promise<void>): void
  operation(id: string, handler: (operation: Operation, call: Call) => Promise<Json>): void
  job(id: string, handler: (jobId: string, call: Call) => Promise<void>): void
  mcp(name: string, handler: (tool: string, args: Fields, call: Call) => Promise<Json>): void
}
export interface PluginModule {
  activate(host: Host): Cleanup
}

// Internal, statically injected only for the bundled memory adapter.
// The host resolves scope and checks the call's live grant before every use.
export type Evidence = Thread & Readonly<{turnId: string; timeMs: number; text: string}>
export interface MemoryPorts {
  review(jobId: string, call: Call): AsyncIterable<Evidence>
  manage(operation: Operation, call: Call): Promise<Json>
  recall(submission: Submission, call: Call): Promise<Json | undefined>
  observe(event: PluginEvent, call: Call): Promise<void>
  drain(jobId: string, call: Call): Promise<void>
  tool(name: string, input: Fields, call: Call): Promise<Json>
}
export type MemoryFactory = (ports: MemoryPorts) => PluginModule

// Static browser bindings. Only the trusted host renderer handles DOM mounting.
// Command parsers return validated input for the manifest's fixed operation.
export type Surface = 'sidebar.afterTasks' | 'quickActions' | 'settings.general'
export type Selection = Readonly<{threadId: string; project?: string; rootId: string}>
export type ViewContext = Readonly<{
  entry: Entry
  surface: Surface
  selection?: Selection
  signal: AbortSignal
  read(operation: string, input: Fields): Promise<Json>
  run(operation: string, input: Fields, write: Write): Promise<Extract<Result, {action:'run'}>>
}>
export interface BrowserBindings {
  readonly views: Readonly<Record<string, (mount: HTMLElement, context: ViewContext) => Cleanup>>
  readonly commands: Readonly<Record<string, (args: string, selection?: Selection) => Fields>>
}

// Built-in memory operation inputs. A browser selection is only an assertion.
// Host validation must establish the actual target before committing.
export type Destination =
  | {scope:'global'}
  | {scope:'project' | 'session'; threadId:string; target:string}
export type NoteRef = {id:number; version:number}
export type SimilarityApproval = {
  keepBothId:number
  keepBothVersion:number
  alsoKeep?: readonly NoteRef[]
} | {keepBothId?:never; keepBothVersion?:never; alsoKeep?:never}
export type RecallPriority =
  | {pinned?:boolean; priorityWhen?:never}
  | {pinned?:false; priorityWhen:{projects?:readonly string[]; keywords?:readonly string[]}}
export type NewNote = Destination & RecallPriority & {text:string; enabled?:boolean}
export type MemoryInputs = {
  injections: {root:string} & (
    | {turns:readonly string[]; detail?:never}
    | {turns:readonly [string]; detail:true}
  )
  list: {cursor?:string; limit?:number}
  add: NewNote & SimilarityApproval
  edit: NoteRef & RecallPriority & {text:string; enabled:boolean} & SimilarityApproval
  delete: NoteRef
  import: {items: readonly NewNote[]}
  'provider-switch': {enabled:boolean}
  'candidate-save': (Destination | {scope?:never; threadId?:never; target?:never}) & {id:number; text:string; dataRevision:string} & SimilarityApproval
  'candidate-reject': {id:number; dataRevision:string}
  'organization-switch': {enabled:boolean; dataRevision:string}
  'organization-undo': {id:number; dataRevision:string}
  'candidate-clear': {dataRevision:string}
  'auto-undo': NoteRef
  'history-review': {days:30}
}
