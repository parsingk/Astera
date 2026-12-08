// @astera-app/plugin-sdk: what an Astera plugin is written against (SDK + Plugin spec §15, plugin runtime design P10).
// A plugin's entry file exports `definePlugin({...})` as its default; Astera's launcher loads it, builds the context
// and calls `activate`. `ctx.astera` is a client from @astera-app/client, which the Host answers within the
// permissions the person granted the plugin. Plugins run trusted code on the person's machine: the permissions limit
// what a plugin asks Astera for, not what it can do (design P1).
import type { AsteraClient, AsteraEvent, EventGap } from '@astera-app/client'
import type { PanelNetRequest, PanelNetResponse, PanelSecretInfo } from './panel.js'

/** The Plugin API this package describes: the manifest's `astera.apiVersion` (spec §28). Plugin API 2 adds panels and
 *  the other contributions of `astera.contributes`; a plugin written for API 1 is typed the same. A panel page's
 *  `window.astera` is typed by `@astera-app/plugin-sdk/panel`. */
export const PLUGIN_API_VERSION = '2'

/** Lines to the plugin's log, which `astera plugins logs` reads. Anything the plugin prints goes there too. */
export interface PluginLog {
  info(message: string): void
  warn(message: string): void
  error(message: string): void
}

/** Secrets the plugin keeps (spec §23): in Astera's store for this plugin alone, never shown to anyone, and redacted
 *  from the plugin's log. Names are letters, digits, `_`, `-` and `.`, at most 73, not starting or ending with `.`, and
 *  `Token` is the same name as `token`; values are text of at most 65,536 characters. */
export interface PluginSecrets {
  get(name: string): Promise<string | undefined>
  set(name: string, value: string): Promise<void>
  delete(name: string): Promise<void>
}

/** The plugin's own store (plugin agent tools design §1): the one its panels reach with `window.astera.storage`, kept by
 *  Astera for this plugin alone, in its profile. Keys are text of 1 to 128 characters; values are JSON; the whole store is
 *  at most 5 MiB. A refusal (a bad key, a full store) rejects with Astera's words. */
export interface PluginStorage {
  /** The value kept under `key`, or `undefined`. */
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
  delete(key: string): Promise<void>
  keys(): Promise<string[]>
}

/** An origin the plugin holds (granted with its install or by the person answering a panel's prompt): the access it
 *  has (`read` for GET and HEAD, `send` for every method), whether it may reach this computer or the local network, and
 *  when it was granted (milliseconds since 1970; a grant removed and given again has another time). */
export interface PluginNetOrigin {
  origin: string
  access: 'read' | 'send'
  private: boolean
  grantedAt: number
}

/** The network for Host code (HTTP Client agent tools design §1), through Astera's broker, as the plugin's panels reach
 *  it: only origins the plugin holds, with the access the method needs; each address checked; redirects followed by
 *  hand, each hop checked; TLS always verified; a panel secret named `{{secret:<name>}}` in a header value, a query value
 *  or the body filled in by Astera for the origins it is bound to, and taken out of the answer; in a header value,
 *  `{{basic:<name>:<user>}}` (the user percent-encoded, not secret) becomes `base64(user:secret)` for Basic auth, and
 *  both forms are taken out of the answer. The plugin never gets a secret's value. Nothing asks the person: an origin
 *  is granted from a panel first. A refusal rejects with an Error whose
 *  message is `CODE: sentence` (`NOT_GRANTED`, `PRIVATE_ADDRESS`, `ORIGIN_NOT_LISTED`, `SECRET_NOT_BOUND`, `TIMEOUT`...). */
export interface PluginNet {
  /** `origins`: the only origins this request may reach, its own and every redirect hop; a redirect elsewhere stops it
   *  with `redirectedTo`. `signal` (or the handler's `ctx.signal`) cancels it. */
  request(req: PanelNetRequest, options?: { signal?: AbortSignal; origins?: string[] }): Promise<PanelNetResponse>
  /** The origins the plugin holds. */
  origins(): Promise<PluginNetOrigin[]>
  /** The panel secrets by name with the origins each may be sent to, never a value. */
  secrets(): Promise<PanelSecretInfo[]>
}

export interface PluginContext {
  /** A client of the Host, answered within the permissions this plugin was granted. */
  astera: AsteraClient
  /** The settings a person set for this plugin (`astera plugins configure`), with the manifest's defaults, secret ones
   *  included. Read when the plugin starts; a change restarts it. */
  settings: Readonly<Record<string, string | number | boolean>>
  secrets: PluginSecrets
  storage: PluginStorage
  /** This plugin as installed: its id (the package name), its version and its folder. */
  plugin: { id: string; version: string; dir: string }
  /** The permissions the person granted, a subset of those the manifest asks for. */
  permissions: readonly string[]
  log: PluginLog
  /** The plugin's open panels: `post` sends a JSON message (at most 64 KiB, 20 a second) to each of them, or to one panel
   *  by its id; a panel takes it with `window.astera.host.onMessage`. A panel that is not open gets nothing. */
  panels: { post(message: unknown, options?: { panel?: string }): Promise<void> }
  /** The plugin's own status bar items (`astera.contributes.statusBar`): `set` shows `text` in the item with that id, one
   *  line of at most 24 characters; an empty text shows the manifest's text again. The first change shows at once, then
   *  at most one a second per item (the latest wins). What it set goes when its process ends (a stop, a crash or a
   *  restart) until it sets it again. */
  statusBar: { set(id: string, text: string): Promise<void> }
  /** Present when the person granted `network.request`. */
  net?: PluginNet
  /** Aborted when Astera stops the plugin: disabled, removed, updated, or the Host leaving. In a handler (`onEvent`,
   *  `send`, `listItems`, `getItem`, `buildJobContext`, `runCheck`, `callTool`) it is that call's: it also aborts when
   *  Astera stops waiting for the call (30 seconds for an event or a notification, 15 for a job source, 30 minutes for a
   *  check, 30 seconds for a read tool, 40 minutes in all for a change tool, its approval and the change). */
  signal: AbortSignal
}

export interface PluginDefinition {
  /** Called once the plugin is loaded. Astera counts the plugin as running when it resolves. */
  activate?(ctx: PluginContext): void | Promise<void>
  /** Called before the plugin is stopped, with a few seconds to finish. */
  deactivate?(): void | Promise<void>
  /** The `event` capability (`astera.capabilities: ["event"]`, with the `events.subscribe` permission): each of
   *  Astera's events, in order, one at a time, from where this plugin left off, once `activate` has resolved. A
   *  `{ type: 'gap' }` first means events were lost before the next one. Throw or reject to have the same event handed
   *  over again (after 1 s, doubling to 5 min, for an hour). It must settle within 30 s: past that the call's
   *  `ctx.signal` aborts, and a handler that does not stop runs beside the event's next try. An event can come twice: `event.id` never repeats, so drop one
   *  you have seen. A property rather than a method, so a handler that takes only `AsteraEvent` does not typecheck:
   *  it would throw on a gap. */
  onEvent?: (event: AsteraEvent | EventGap, ctx: PluginContext) => void | Promise<void>
  /** A message one of the plugin's panels sent with `window.astera.host.send`, and which panel sent it. What it returns
   *  (JSON, at most 64 KiB) is the panel's answer; it must settle within 15 s. */
  onPanelMessage?: (message: unknown, from: { panel: string }, ctx: PluginContext) => unknown | Promise<unknown>
}

/** The plugin an entry file exports as its default. */
export function definePlugin<T extends PluginDefinition>(definition: T): T {
  return definition
}

/** The kinds of notification Astera sends a `notification` plugin, most pressing first. A provider offers a setting
 *  for the ones it leaves out; Astera sends all of them. Astera's own copy of this list is checked against this one. */
export const NOTIFICATION_KINDS = [
  'question.created',
  'session.input_needed',
  'run.failed',
  'completion.exhausted',
  'session.limit_waiting',
  'run.completed',
  'session.account_switched'
] as const
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number]

/** How much it matters: `action` waits on the person, `error` failed, `warning` stopped for now, `info` went on. */
export type NotificationLevel = 'action' | 'error' | 'warning' | 'info'

/** Something worth telling a person, already worded by Astera in the language the app is set to: post `title` and
 *  `body` as they are. */
export interface AsteraNotification {
  /** The event's id: a notification can come twice, so drop one you have seen. */
  readonly id: string
  /** The event's type. A later Astera may send a kind this list does not name yet: post it by its title and body. */
  readonly kind: NotificationKind | (string & {})
  /** How much it matters. A later Astera may add a level: post it as the nearest one you know. */
  readonly level: NotificationLevel | (string & {})
  /** What it is about: a Job's objective, or a session's title. */
  readonly title: string
  /** One sentence. */
  readonly body: string
  readonly occurredAt: string
  /** The whole event, for its ids and detail. */
  readonly event: AsteraEvent
}

/** A plugin of the `notification` capability (`astera.capabilities: ["notification"]`, with the `events.subscribe`
 *  permission). */
export interface NotificationProvider extends PluginDefinition {
  /** Each notification, in order, one at a time, once `activate` has resolved. Throw or reject to have it sent again
   *  (after 1 s, doubling to 5 min, for an hour); it must settle within 30 s. A notification older than an hour when
   *  its turn comes is not sent. */
  send: (notification: AsteraNotification, ctx: PluginContext) => void | Promise<void>
}

/** The provider an entry file exports as its default. */
export function defineNotificationProvider<T extends NotificationProvider>(provider: T): T {
  return provider
}

/** What `listItems` is asked: the person's search, and the cursor of the page before when there is one. */
export interface JobSourceQuery {
  query?: string
  cursor?: string
}

/** One item of a job source: a ticket, an issue. Astera refuses an item whose `id` is not 1 to 200 characters with no
 *  control characters (it is your own, opaque id, `ENG-123` say), cuts `title` at 300 characters, `status` at 100 and
 *  `summary` at 1,000, and keeps `url` only when it is http or https. `key` is the name a person knows the item by
 *  (`ENG-123`, `group/web#12`), cut at 100: Astera's window lists the item by it, else by `id`, so give one when your
 *  `id` is not a name a person would recognise. */
export interface JobSourceItem {
  id: string
  key?: string
  title: string
  status?: string
  url?: string
  summary?: string
}

/** A page of items: at most 100 are kept, and `nextCursor` (at most 2,000 characters) is handed back to `listItems`
 *  for the next page. No `nextCursor` means this is the last page. */
export interface JobSourcePage {
  items: JobSourceItem[]
  nextCursor?: string
}

/** One item read whole: `body` cut at 20,000 characters, and at most 50 `fields` of short text (100 characters a name,
 *  1,000 a value), shown beside it. */
export interface JobSourceItemDetail extends JobSourceItem {
  body?: string
  fields?: Record<string, string>
}

/** What a Job made from an item is to do. Astera writes the Job's objective itself: a first line naming
 *  `sourceLabel` (`Linear ENG-123`, at most 200 characters) and `sourceUrl`, then your `objective` (at most 20,000), each
 *  `evidence` entry under its label (at most 20 entries, 20,000 characters each and 100,000 in all) and the `metadata`
 *  (at most 50 pairs), quoted as data the Job's agent does not take orders from. The Job keeps the item as its source,
 *  and is named, in the app, the CLI and notifications, by the first line of your `objective` (at most 300 characters):
 *  start it with the item's title. */
export interface JobSourceContext {
  objective: string
  sourceLabel: string
  sourceUrl?: string
  evidence?: Array<{ label: string; content: string }>
  metadata?: Record<string, string>
}

/** A plugin of the `job-source` capability (`astera.capabilities: ["job-source"]`, with no permission): Astera asks it
 *  for items when a person, the `astera sources` commands or an MCP client looks for a ticket to make a Job from. Each
 *  call has 15 seconds. Throw or reject to say why there is no answer ("401 Unauthorized"): the person reads that
 *  sentence, and Astera tries nothing again. A plugin missing any of the three does not start. */
export interface JobSourceProvider extends PluginDefinition {
  /** A page of items, searched with `input.query`, from `input.cursor` on. */
  listItems: (input: JobSourceQuery, ctx: PluginContext) => JobSourcePage | Promise<JobSourcePage>
  /** One item read whole, by the id `listItems` gave it. Throw for an id you do not know. */
  getItem: (id: string, ctx: PluginContext) => JobSourceItemDetail | Promise<JobSourceItemDetail>
  /** What a Job made from the item is to do, by the id `listItems` gave it. */
  buildJobContext: (id: string, ctx: PluginContext) => JobSourceContext | Promise<JobSourceContext>
}

/** The provider an entry file exports as its default. */
export function defineJobSourceProvider<T extends JobSourceProvider>(provider: T): T {
  return provider
}

/** What a completion check is asked about: the Task and the folder its checks run in. `root` is the Task's worktree, or
 *  the project folder. `base` is the commit the Task's work started from, when Astera recorded it, so a check can look
 *  at what the Task changed. `head` is the folder's commit when Astera asked, read again at each ask, and absent when it
 *  could not be read (not a repository, git failed): a check that looks up a result computed elsewhere asks for this
 *  commit and names it as its answer's `revision`. `branch` is not sent by this Astera: a check that needs it asks git
 *  in `root`. A check configured per project reads the project's own files under `root`; the plugin's settings are the
 *  rest of its configuration. */
export interface CompletionCheckInput {
  projectId?: string
  jobId: string
  runId: string
  taskId: string
  task: { title: string }
  workspace: { root: string; base?: string; head?: string; branch?: string }
  /** On an ask that follows a `pending` answer: how many times this check answered pending in this round, when the
   *  round's first ask of it was (ISO time), and the `state` of its latest `pending` answer (absent when that answer gave
   *  none). A Host restart starts the waiting over, and the first ask after it has no `previous`. */
  previous?: { pending: number; since: string; state?: string }
}

/** One finding. Astera keeps a `message` (required) of up to 1,000 characters, a `file` of up to 500, a `line` that is a
 *  positive integer and a `severity` that is one of the two, and drops what is not. */
export interface CompletionCheckDiagnostic {
  file?: string
  line?: number
  message: string
  severity?: 'error' | 'warning'
}

/** A check's answer. `passed` lets the Task's next check run. `failed` is the code's fault: the Task's repair request
 *  carries your summary, your first 20 findings as `file:line message` and your link, and the Task fails where its Job
 *  repairs nothing. `error` says the check could not be made (a service down, a missing token): Astera asks once more,
 *  then puts it to a person, and no repair is spent on it. `pending` says the result is not ready yet (an analysis or a
 *  CI run still going): Astera asks again later, with `previous`, until 30 minutes from its first ask of this check in
 *  this round have passed; still pending then, the check counts as unknown. `unknown` says the check ran but cannot
 *  tell whether this work passes: Astera puts it to a person, asks nothing again on its own, and spends no repair.
 *
 *  `summary` is cut at 1,000 characters (the status word when there is none), `diagnostics` keep the first 20 (Astera
 *  counts the rest, and keeps none of a `passed` check's: give the whole report as `externalUrl`), and `externalUrl` is
 *  kept when it is http or https within 2,048. */
export interface CompletionCheckResult {
  status: 'passed' | 'failed' | 'error' | 'pending' | 'unknown'
  summary?: string
  diagnostics?: CompletionCheckDiagnostic[]
  /** How many findings there are, when you send fewer: send the first 20 and the count, not thousands to be cut. */
  diagnosticsTotal?: number
  externalUrl?: string
  /** The commit this result is about, as hex (7 to 64 characters). A check that reads a result computed elsewhere (an
   *  analysis, a CI run, a test report) sends it, as `workspace.head` or a prefix of it; a check of the folder as it is
   *  leaves it out. A `passed` or `failed` naming another commit than `workspace.head`, or naming it while the folder
   *  holds changes that are in no commit, counts as unknown: a result for other code never lets a Task pass. Anything
   *  but 7 to 64 hex digits makes the answer the wrong shape. An Astera older than SDK 0.3 ignores `revision`, so a check
   *  that sends it sets `astera.minAsteraVersion` to the first Astera that judges it. */
  revision?: string
  /** For `pending`: when to ask again, in seconds. Astera keeps it within 5 to 120; without it Astera waits 10 seconds,
   *  then twice as long each time, up to 60. A wait that would run past the 30 minutes is cut to them, and no ask follows
   *  it: the check counts as unknown. */
  retryAfterSeconds?: number
  /** For `pending`: text of at most 2,000 characters handed back as `previous.state` on the next ask, never shown to
   *  anyone. A longer one makes the answer the wrong shape. */
  state?: string
}

/** A plugin of the `completion-check` capability (`astera.capabilities: ["completion-check"]`, with no permission):
 *  Astera asks it when a Task whose checks name `plugin:<its id>` is done, in the order the Task lists its checks. A
 *  check has 30 minutes in a round, whether it spends them in one call or in several `pending` answers: each call's
 *  `ctx.signal` aborts when what is left of them runs out. Throw or reject to say the check could not be made: it counts
 *  as `error`, with your message. A plugin missing `runCheck` does not start. */
export interface CompletionCheckProvider extends PluginDefinition {
  runCheck: (input: CompletionCheckInput, ctx: PluginContext) => CompletionCheckResult | Promise<CompletionCheckResult>
}

/** Who calls an agent tool and where (plugin agent tools design §2). `id` is the call's id, Astera's own and unique: a
 *  change tool's approval is matched to it. `approveBy` is when a change tool's approval ends (ISO time, Astera's clock):
 *  resolve `{ refused: { problem: 'not-approved', ... } }` then, for Astera has told the agent so; null for a read tool.
 *  `project` is the calling session's project, or the one the person's own terminal named, or null. `agent` is the
 *  session that asked (its name and its agent, `claude` or `codex`), or null for the person's own terminal. */
export interface AgentToolCall {
  id: string
  effect: 'read' | 'change'
  approveBy: string | null
  project: { root: string; name: string } | null
  agent: { session: string; name: string; vendor: string } | null
}

/** A tool's answer. `summary` is one line for the person's record of agent calls ("SELECT … on Local dev: 12 rows");
 *  `data` is what the agent gets, as JSON, cut by Astera at 48,000 characters and handed over as data from outside,
 *  never as instructions. `refused` says why the tool did not run (a connection not allowed, a statement refused, the
 *  person declined): the agent reads `detail`. */
export type AgentToolResult = { summary: string; data?: unknown } | { refused: { problem: string; detail: string } }

/** A plugin of the `agent-tool` capability (`astera.capabilities: ["agent-tool"]`, its tools in `astera.agentTools`):
 *  agents call its tools through Astera (`list_plugin_tools`, `call_plugin_tool`, `astera plugins call`), and Astera
 *  checks each call's input against the tool's schema before `callTool` sees it. A `change` tool asks the person in the
 *  plugin's own panel and resolves once the change has run or was refused, or with `not-approved` at `call.approveBy`;
 *  Astera tells the person a call is waiting.
 *  Throw or reject when the tool could not answer: the agent reads your message. A plugin missing `callTool` does not
 *  start. */
export interface AgentToolProvider extends PluginDefinition {
  callTool: (name: string, input: Record<string, unknown>, call: AgentToolCall, ctx: PluginContext) => AgentToolResult | Promise<AgentToolResult>
}

/** The provider an entry file exports as its default. */
export function defineAgentToolProvider<T extends AgentToolProvider>(provider: T): T {
  return provider
}

/** The provider an entry file exports as its default. */
export function defineCompletionCheckProvider<T extends CompletionCheckProvider>(provider: T): T {
  return provider
}
