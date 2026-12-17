# Plugin SDK API reference

Every export of `@astera-app/plugin-sdk`, what it does, its limits, what it needs and how it fails. The guide to
writing a plugin is [docs/plugins.md](plugins.md): this page is the reference beside it. Each signature is the one the
SDK declares; the SDK's own `.d.ts` files say the same.

An Astera you have installed prints this page as it shipped with it: `astera plugins guide --api`. A plugin folder with
the SDK installed has it as `node_modules/@astera-app/plugin-sdk/dist/plugin-api.md` (from 0.3.1). Those copies do not
carry the pages this one links, which are in the Astera repository's docs folder:
https://github.com/parsingk/Astera/tree/main/docs.

The package has two entry points:

- [`@astera-app/plugin-sdk`](#astera-appplugin-sdk), for a plugin's Host code: the entry file Astera starts.
- [`@astera-app/plugin-sdk/panel`](#astera-appplugin-sdkpanel), for a panel's page: the types of `window.astera`.

## Supported versions

| SDK | Astera it needs | Plugin API |
|---|---|---|
| 0.1 | 1.4.12 or later | 1 |
| 0.2 | 1.4.14 or later | 1 |
| 0.3 | newer than 1.5.6 (the release with the panel broker) | 1 and 2 |
| 0.4 | 1.5.7 or later (the theme variables and the clipboard) | 1 and 2 |
| 0.5 | 1.5.12 or later for a panel's own tabs; the rest as 0.4 | 1 and 2 |

A plugin can name the oldest Astera it runs on with `astera.minAsteraVersion`, and with Plugin API 2 a range with
`engines.astera`. [The migration guide](plugin-migration.md) says what changed at each step.

## @astera-app/plugin-sdk

The entry file exports its plugin as its default, built with one of the `define…` functions below. Each of them returns
what it is given: it is there for the types.

### `PLUGIN_API_VERSION`

```typescript
const PLUGIN_API_VERSION = '2'
```

The Plugin API this SDK describes, the manifest's `astera.apiVersion`. Plugin API 2 adds panels and the other
contributions of `astera.contributes`. A plugin written for API 1 is typed the same.

### `definePlugin`

```typescript
function definePlugin<T extends PluginDefinition>(definition: T): T
```

The plugin an entry file exports as its default.

```ts
import { definePlugin } from '@astera-app/plugin-sdk'

export default definePlugin({
  async activate(ctx) {
    const { items } = await ctx.astera.projects.list()
    ctx.log.info(`${items.length} projects`)
  }
})
```

### `PluginDefinition`

What a plugin may implement. Every member is optional.

| Member | Called | Limit |
|---|---|---|
| `activate(ctx)` | once the plugin is loaded; the plugin counts as running when it resolves | 30 s; past that, or a throw, is a crash |
| `deactivate()` | before the plugin is stopped, after `ctx.signal` aborts | 5 s, then Astera ends the process |
| `onEvent(event, ctx)` | the `event` capability: each of Astera's events, in order, one at a time, from where the plugin left off | 30 s a call |
| `onPanelMessage(message, from, ctx)` | a message one of the plugin's panels sent with `window.astera.host.send`, with `from.panel`; what it returns is the panel's answer | 15 s, JSON of at most 64 KiB |

`onEvent` takes `AsteraEvent | EventGap`: a `{ type: 'gap' }` means events were lost before the next one. Throw or
reject to have the same event handed over again (after 1 s, doubling to 5 minutes, for an hour). An event can come
twice: `event.id` never repeats, so drop one you have seen. It needs `astera.capabilities: ["event"]` and the
`events.subscribe` permission ([event plugins](plugins.md#event-plugins)).

A crash (an uncaught exception, an unhandled rejection, `process.exit()`) restarts the plugin after 1, then 2 seconds;
the third without 30 seconds of steady running marks it `failed` ([lifecycle](plugins.md#lifecycle)).

### `PluginContext`

What `activate` and every handler are given.

| Member | What it is |
|---|---|
| `ctx.astera` | A client of the Host (`AsteraClient` from `@astera-app/client`), answered within the permissions the plugin was granted. See [`ctx.astera`](#ctxastera). |
| `ctx.settings` | The settings a person set (`astera plugins configure`), with the manifest's defaults, secret ones included. Read when the plugin starts; a change restarts it. |
| `ctx.secrets` | The plugin's own secret store: [`PluginSecrets`](#pluginsecrets). |
| `ctx.storage` | The plugin's own store, the one its panels reach with `window.astera.storage`: [`PluginStorage`](#pluginstorage). |
| `ctx.net` | The network through Astera's broker, as the plugin's panels reach it, present when the person granted `network.request`: [`PluginNet`](#pluginnet). |
| `ctx.plugin` | This plugin as installed: `ctx.plugin.id` (the package name), `ctx.plugin.version` and `ctx.plugin.dir`, the folder it runs from. |
| `ctx.permissions` | The permissions the person granted, a subset of those the manifest asks for. |
| `ctx.log` | Lines to the plugin's log: [`PluginLog`](#pluginlog). |
| `ctx.panels` | `ctx.panels.post(message, { panel? })` sends a JSON message (at most 64 KiB, 20 a second) to each open panel of the plugin, or to one by its id; a panel takes it with `window.astera.host.onMessage`. A panel that is not open gets nothing. |
| `ctx.statusBar` | `ctx.statusBar.set(id, text)` changes the text of one of the plugin's own status bar items (`astera.contributes.statusBar`): one line of at most 24 characters with no control, invisible or direction-changing character; an empty text shows the manifest's again. The first change shows at once, then at most one a second per item (the latest wins); what it set goes when its process ends (a stop, a crash or a restart) and comes back only when it sets it again. |
| `ctx.signal` | An `AbortSignal` aborted when Astera stops the plugin. In a handler it is that call's: it also aborts when Astera stops waiting (30 s for an event or a notification, 15 s for a job source, 30 minutes for a check, 30 s for a read tool, 40 minutes in all for a change tool). |

#### `ctx.astera`

`ctx.astera` is the client of [the Astera SDK](sdk.md), whose guide covers its arguments, answers, errors and paging.
A plugin may call the methods below, each with the permission it needs; a call without it is refused with
`PERMISSION_DENIED` ([permissions](plugins.md#permissions)). `ctx.astera.agentProfiles` and `ctx.astera.agents` are closed to plugins, and so are `ctx.astera.tasks.delegate`, `ctx.astera.tasks.result`, `ctx.astera.tasks.revise`, `ctx.astera.tasks.review` and `ctx.astera.tasks.cancel`.

| Method | Permission |
|---|---|
| `ctx.astera.projects.list()` | `projects.read` |
| `ctx.astera.projects.get()` | `projects.read` |
| `ctx.astera.jobs.list()` | `jobs.read` |
| `ctx.astera.jobs.get()` | `jobs.read` |
| `ctx.astera.jobs.wait()` | `jobs.read` |
| `ctx.astera.jobs.create()` | `jobs.create` |
| `ctx.astera.jobs.run()` | `jobs.run` |
| `ctx.astera.runs.list()` | `runs.read` |
| `ctx.astera.runs.get()` | `runs.read` |
| `ctx.astera.runs.wait()` | `runs.read` |
| `ctx.astera.runs.follow()` | `runs.read` |
| `ctx.astera.runs.stop()` | `runs.control` |
| `ctx.astera.runs.resume()` | `runs.control` |
| `ctx.astera.tasks.list()` | `tasks.read` |
| `ctx.astera.tasks.get()` | `tasks.read` |
| `ctx.astera.tasks.create()` | `tasks.write` |
| `ctx.astera.questions.list()` | `questions.read` |
| `ctx.astera.questions.get()` | `questions.read` |
| `ctx.astera.questions.answer()` | `questions.answer` |
| `ctx.astera.completion.get()` | `completion.read` |
| `ctx.astera.events.list()` | `events.subscribe` |
| `ctx.astera.events.cursor()` | `events.subscribe` |
| `ctx.astera.events.subscribe()` | `events.subscribe` |

### `PluginLog`

| Member | What it does |
|---|---|
| `ctx.log.info(message)` | A line to the plugin's log, which `astera plugins logs` reads. |
| `ctx.log.warn(message)` | The same, as a warning. |
| `ctx.log.error(message)` | The same, as an error. |

Anything the plugin prints goes to the log too. Astera hides its secret values there ([logs](plugins.md#logs)).

### `PluginSecrets`

| Member | What it does |
|---|---|
| `ctx.secrets.get(name)` | The value, or `undefined` when there is none. |
| `ctx.secrets.set(name, value)` | Keeps it in Astera's store for this plugin alone, never shown to anyone. |
| `ctx.secrets.delete(name)` | Removes it. |

A name is letters, digits, `_`, `-` and `.`, at most 73, not starting or ending with `.`; `Token` is the same name as
`token`. A value is text of at most 65,536 characters. A name or value out of those rejects the call
([settings and secrets](plugins.md#settings-and-secrets)).

### `PluginStorage`

| Member | What it does |
|---|---|
| `ctx.storage.get(key)` | The value kept under `key`, or `undefined`. |
| `ctx.storage.set(key, value)` | Keeps a JSON value under `key`. |
| `ctx.storage.delete(key)` | Removes it. |
| `ctx.storage.keys()` | The keys kept. |

The same store a panel reaches with `window.astera.storage`, kept by Astera for this plugin alone: Host code reads what
its panels saved (Database Explorer reads the connections its panel keeps). A key is text of 1 to 128 characters; the
whole store is at most 5 MiB. A refusal rejects with Astera's words.

### `PluginNet`

| Member | What it does |
|---|---|
| `ctx.net.request(req, options?)` | Sends a [`PanelNetRequest`](#panelnetrequest) through Astera's broker and answers its [`PanelNetResponse`](#panelnetresponse). `options.origins` is the only origins the request may reach, its own and every redirect hop: its own origin outside them is refused `ORIGIN_NOT_LISTED`, and a redirect outside them stops the request with `redirectedTo`. `options.signal`, or the handler's `ctx.signal`, cancels it. |
| `ctx.net.origins()` | The origins the plugin holds: [`PluginNetOrigin`](#pluginnetorigin) each. |
| `ctx.net.secrets()` | The panel secrets by name with the origins each may be sent to ([`PanelSecretInfo`](#panelsecretinfo)), never a value. |

Present only when the person granted `network.request`. Everything a panel's `net.request` is held to holds here: only
origins the plugin holds, with the access the method needs (`read` for GET and HEAD, `send` for the rest); each address
checked and connected to as checked; at most 5 redirects; TLS always verified; a body up to 10 MiB, an answer up to
20 MiB, a wait up to 120 seconds; at most 6 requests at once for the plugin, its panels' included. A panel secret named
`{{secret:<name>}}` in a header value, a query value or the body is filled in by Astera, for the origins it is bound to,
and taken out of what comes back: the plugin never gets its value. For Basic auth, a header value may carry
`{{basic:<name>:<user>}}`, the user percent-encoded and not secret: Astera sends `base64(user:secret)` and takes both
the pair and the secret out of what comes back. Nothing asks the person, and no key press is needed:
an origin, or sending to it, is granted with the install (`astera.network.origins`) or from one of the plugin's panels
first. A request cancelled, or left when the plugin's process ends, is cancelled in the broker too. A refusal rejects with an `Error` whose
message is `CODE: sentence`, the codes a panel gets ([`PANEL_ERROR_CODES`](#panel_error_codes)) and `ORIGIN_NOT_LISTED`.
The audit records each request as it records a panel's.

### `PluginNetOrigin`

| Member | What it is |
|---|---|
| `origin` | `scheme://host[:port]`. |
| `access` | `read` (GET and HEAD) or `send` (every method). |
| `private` | Whether it may reach this computer or the local network. |
| `grantedAt` | When it was granted, in milliseconds since 1970: a grant removed and given again has another time. |

### `NOTIFICATION_KINDS`

```typescript
const NOTIFICATION_KINDS = ['question.created', 'session.input_needed', 'run.failed', 'completion.exhausted', 'session.limit_waiting', 'run.completed', 'session.account_switched'] as const
```

The kinds of notification Astera sends a notification plugin, most pressing first. A provider offers a setting for the
ones it leaves out; Astera sends all of them.

### `NotificationKind`

One of `NOTIFICATION_KINDS`.

### `NotificationLevel`

`'action' | 'error' | 'warning' | 'info'`: `action` waits on the person, `error` failed, `warning` stopped for now,
`info` went on.

### `AsteraNotification`

Something worth telling a person, worded by Astera in the app's language: post `title` and `body` as they are.
`id` (the event's id; a notification can come twice, so drop one you have seen), `kind` (a later Astera may send a kind
the list does not name: post it by its title and body), `level` (a later level: post it as the nearest one you know),
`title` (a Job's objective or a session's title), `body` (one sentence), `occurredAt`, and `event` (the whole event).

### `NotificationProvider`

A `PluginDefinition` with `send`. It needs `astera.capabilities: ["notification"]` and the `events.subscribe`
permission ([notification plugins](plugins.md#notification-plugins)).

| Member | Called | Limit |
|---|---|---|
| `send(notification, ctx)` | each notification, in order, one at a time, once `activate` has resolved | 30 s; throw or reject to have it sent again (after 1 s, doubling to 5 minutes, for an hour); one older than an hour when its turn comes is not sent |

### `defineNotificationProvider`

```typescript
function defineNotificationProvider<T extends NotificationProvider>(provider: T): T
```

The notification provider an entry file exports as its default.

```ts
import { defineNotificationProvider } from '@astera-app/plugin-sdk'

export default defineNotificationProvider({
  async send(n, ctx) {
    ctx.log.info(`${n.level}: ${n.title}: ${n.body}`)
  }
})
```

### `JobSourceQuery`

What `listItems` is asked: `query` (the person's search) and `cursor` (the page before's `nextCursor`), both optional.

### `JobSourceItem`

One ticket or issue: `id` (your own opaque id, 1 to 200 characters with no control characters, or the item is
refused), `title` (cut at 300), and optional `key` (the name a person knows the item by, such as `ENG-123`, cut at 100;
Astera's window lists the item by it, else by `id`), `status` (cut at 100), `url` (kept when http or https) and
`summary` (cut at 1,000).

### `JobSourcePage`

`items` (at most 100 are kept) and `nextCursor` (at most 2,000 characters), handed back for the next page; none means
the last page.

### `JobSourceItemDetail`

A `JobSourceItem` read whole: `body` (cut at 20,000) and `fields`, at most 50 pairs of short text (100 characters a
name, 1,000 a value).

### `JobSourceContext`

What a Job made from an item is to do: `objective` (at most 20,000; its first line, at most 300, names the Job, so
start it with the item's title), `sourceLabel` (such as `Linear ENG-123`, at most 200), and optional `sourceUrl`,
`evidence` (at most 20 `{ label, content }`, 20,000 characters each and 100,000 in all) and `metadata` (at most 50
pairs). Astera writes the Job's objective itself and quotes your text as data the Job's agent takes no orders from.

### `JobSourceProvider`

A `PluginDefinition` with three methods; a plugin missing any of them does not start. It needs
`astera.capabilities: ["job-source"]` and no permission. Each call has 15 seconds. Throw or reject to say why there is
no answer: the person reads that sentence, and Astera tries nothing again
([job source plugins](plugins.md#job-source-plugins)).

| Member | Answers |
|---|---|
| `listItems(input, ctx)` | a `JobSourcePage`, searched with `input.query`, from `input.cursor` on |
| `getItem(id, ctx)` | a `JobSourceItemDetail` for an id `listItems` gave; throw for one you do not know |
| `buildJobContext(id, ctx)` | the `JobSourceContext` of a Job made from that item |

### `defineJobSourceProvider`

```typescript
function defineJobSourceProvider<T extends JobSourceProvider>(provider: T): T
```

The job source an entry file exports as its default.

```ts
import { defineJobSourceProvider } from '@astera-app/plugin-sdk'

const ITEMS = [{ id: 'T-1', title: 'Fix the login page' }]

export default defineJobSourceProvider({
  listItems: () => ({ items: ITEMS }),
  getItem: (id) => {
    const item = ITEMS.find((i) => i.id === id)
    if (!item) throw new Error(`no item ${id}`)
    return item
  },
  buildJobContext: (id) => ({ objective: `${ITEMS.find((i) => i.id === id)?.title ?? id}\n\nDo the work.`, sourceLabel: `Tickets ${id}` })
})
```

### `CompletionCheckInput`

What a completion check is asked about: `jobId`, `runId`, `taskId`, `task.title`, optional `projectId`, and
`workspace`: `root` (the Task's worktree, or the project folder), `base` (the commit the work started from, when
recorded), `head` (the folder's commit when Astera asked, read again at each ask; absent when it could not be read) and
`branch` (not sent by this Astera: ask git in `root`). `previous` is there on an ask that follows a `pending` answer:
`pending` (how many times), `since` (the round's first ask) and `state` (your latest `pending` answer's).

### `CompletionCheckDiagnostic`

One finding: `message` (required, up to 1,000 characters), and optional `file` (up to 500), `line` (a positive
integer) and `severity` (`error` or `warning`). What is not that is dropped.

### `CompletionCheckResult`

| `status` | Means | What Astera does |
|---|---|---|
| `passed` | the work passes | the Task's next check runs |
| `failed` | the code's fault | the Task's repair carries your summary, first 20 findings and link; the Task fails where its Job repairs nothing |
| `error` | the check could not be made | asks once more, then puts it to a person; no repair is spent |
| `pending` | the result is not ready yet | asks again with `previous`, within 30 minutes from its first ask; still pending then, it counts as unknown |
| `unknown` | the check ran but cannot tell | puts it to a person and asks nothing again |

The other fields: `summary` (cut at 1,000), `diagnostics` (the first 20 are kept, none of a `passed` check's),
`diagnosticsTotal` (the count, when you send fewer), `externalUrl` (http or https within 2,048), `revision` (the commit
the result is about, 7 to 64 hex digits; a `passed` or `failed` for another commit than `workspace.head`, or for a
folder holding changes in no commit, counts as unknown), `retryAfterSeconds` (for `pending`, kept within 5 to 120;
without it Astera waits 10 seconds, doubling up to 60) and `state` (for `pending`, at most 2,000 characters, handed back
as `previous.state`). A `revision` or `state` out of those makes the answer the wrong shape. An Astera older than SDK 0.3
ignores `revision`, so a check that sends it sets `astera.minAsteraVersion`.

### `CompletionCheckProvider`

A `PluginDefinition` with `runCheck`; a plugin missing it does not start. It needs
`astera.capabilities: ["completion-check"]` and no permission. Astera asks it when a Task whose checks name
`plugin:<its id>` is done. A check has 30 minutes in a round, in one call or across `pending` answers: each call's
`ctx.signal` aborts when they run out. Throw or reject to say the check could not be made: it counts as `error`, with
your message ([completion check plugins](plugins.md#completion-check-plugins)).

| Member | Answers |
|---|---|
| `runCheck(input, ctx)` | a `CompletionCheckResult` |

### `defineCompletionCheckProvider`

```typescript
function defineCompletionCheckProvider<T extends CompletionCheckProvider>(provider: T): T
```

The completion check an entry file exports as its default.

```ts
import { defineCompletionCheckProvider } from '@astera-app/plugin-sdk'
import { existsSync } from 'node:fs'
import path from 'node:path'

export default defineCompletionCheckProvider({
  runCheck: ({ workspace }) =>
    existsSync(path.join(workspace.root, 'CHANGELOG.md'))
      ? { status: 'passed' }
      : { status: 'failed', summary: 'CHANGELOG.md is missing', diagnostics: [{ file: 'CHANGELOG.md', message: 'add a changelog' }] }
})
```

### `AgentToolCall`

Who calls an agent tool and where: `id`, the call's id, Astera's own and unique (a change tool's approval is matched to
it); `effect`, `read` or `change`; `approveBy`, when a change tool's approval ends (ISO time, Astera's clock: resolve
`{ refused: { problem: 'not-approved', ... } }` then), null for a read tool; `project`, `{ root, name }` of the calling session's project or of the one the person's own terminal
named, or null; `agent`, `{ session, name, vendor }` of the session that asked, or null for the person's own terminal.

### `AgentToolResult`

A tool's answer: `{ summary, data? }`, or `{ refused: { problem, detail } }` when the tool did not run. `summary` is one
line for the person's record of agent calls ("SELECT … on Local dev: 12 rows"); `data` is what the agent gets, as JSON,
cut by Astera at 48,000 characters and handed over as data from outside, never as instructions.

### `AgentToolProvider`

A `PluginDefinition` with `callTool`; a plugin missing it does not start. It needs `astera.capabilities: ["agent-tool"]`
and its tools in `astera.agentTools`, each `{ name, title, description, effect, input }`, at most 20. Agents call them
through Astera: the MCP tools `list_plugin_tools` and `call_plugin_tool`, and `astera plugins call` from a session's
shell. Astera checks each call's input against the tool's `input` schema (an object of string, integer, number, boolean
and string-array properties) before `callTool` sees it ([agent tools](plugins.md#agent-tools)).

A `read` tool answers within 30 seconds. A `change` tool asks the person in the plugin's own panel (post the request to
it with `ctx.panels.post`, and keep it for a panel that opens later) and resolves once the change has run or was refused.
Its approval ends at `call.approveBy`, 10 minutes after the call: Astera has told the agent so, and the tool must resolve
`not-approved` then itself, for Astera stops waiting only after 40 minutes in all. Astera tells the person a call is
waiting. Throw or reject when the tool could not
answer: the agent reads your message.

| Member | Answers |
|---|---|
| `callTool(name, input, call, ctx)` | an `AgentToolResult` |

### `defineAgentToolProvider`

```typescript
function defineAgentToolProvider<T extends AgentToolProvider>(provider: T): T
```

The agent tool provider an entry file exports as its default.

```ts
import { defineAgentToolProvider } from '@astera-app/plugin-sdk'

export default defineAgentToolProvider({
  callTool: (name, input, call) =>
    name === 'greet'
      ? { summary: 'greeted', data: { greeting: `Hello from ${call.project?.name ?? 'no project'}` } }
      : { refused: { problem: 'unknown-tool', detail: `no tool ${name}` } }
})
```

## @astera-app/plugin-sdk/panel

A panel's page runs in a sandboxed guest of its own: no Node and no network of its own. It reaches the network, files,
secrets, a lasting store and its plugin's Host code only through `window.astera`, which Astera answers after checking
the permission the person granted and, for some methods, a key press or click in the panel within the last 5 seconds
([the panel broker](plugins.md#the-panel-broker)). Add this line to the page's code for the types (with
`moduleResolution` `NodeNext` or `bundler`):

```js
/// <reference types="@astera-app/plugin-sdk/panel" />
```

At run time this entry holds only `PANEL_METHODS`, `PANEL_THEME_VARIABLES` and `PANEL_ERROR_CODES`; the bridge itself
is Astera's. It answers at most 20 calls a second.

### `AsteraPanelBridge`

The type of `window.astera`. Each method answers a promise that rejects with an `Error` whose message is
`CODE: sentence` when Astera refuses the call: read the code before the first `:`. "Gesture" means a key press or click
in the panel within the last 5 seconds. A file the person picks or names in Astera's window for `files.pick` or
`files.create` counts as one from the moment they answer, so the save that follows needs no second click.

| Method | Needs | Gesture | Answers |
|---|---|---|---|
| `window.astera.context()` | nothing | no | a [`PanelContext`](#panelcontext) |
| `window.astera.net.request(req)` | `network.request` | yes | a [`PanelNetResponse`](#panelnetresponse); the first request to an origin the plugin may not reach yet asks the person |
| `window.astera.net.cancel(id)` | `network.request` | no | `{ cancelled }` |
| `window.astera.secrets.list()` | `network.request` | no | `{ secrets }`, each a [`PanelSecretInfo`](#panelsecretinfo) |
| `window.astera.secrets.request(name, label, { origins })` | `network.request` | yes | `{ secrets }`; asks the person to enter it, for origins the plugin already holds |
| `window.astera.secrets.delete(name)` | `network.request` | yes | `{ secrets }` |
| `window.astera.files.pick({ extensions? })` | `files.read` | yes | a [`PanelFileHandle`](#panelfilehandle), or null when the person picked nothing |
| `window.astera.files.read(handle)` | `files.read` | no | a [`PanelFileText`](#panelfiletext) |
| `window.astera.files.create({ suggestedName, extensions? })` | `files.write` | yes | a `PanelFileHandle` for a folder and name the person chose in the project, or null; its first save takes `revision: null` |
| `window.astera.files.save(handle, text, { revision })` | `files.write` | yes | `{ revision }`; `revision` is the one last read or saved (`CONFLICT` otherwise) |
| `window.astera.files.onOpen(listener)` | `files.read` | no | a function that stops listening; the listener gets each file the person opens in this panel |
| `window.astera.storage.get(key)` | nothing | no | the value, `undefined` when there is none, `null` for a stored null |
| `window.astera.storage.set(key, value)` | nothing | no | `null`; a JSON value (the call at most 64 KiB), keys of at most 128 characters, at most 5 MiB a plugin |
| `window.astera.storage.delete(key)` | nothing | no | `null` |
| `window.astera.storage.keys()` | nothing | no | the keys |
| `window.astera.host.send(message)` | Host code | no | the plugin's `onPanelMessage` answer; JSON, at most 64 KiB |
| `window.astera.host.onMessage(listener)` | Host code | no | a function that stops listening; the listener gets each `ctx.panels.post` message |
| `window.astera.clipboard.writeText(text)` | nothing | yes | `null`; the text is on the clipboard. Nothing reads the clipboard |
| `window.astera.agentCalls()` | nothing | no | `{ calls }`: what agents asked of this plugin's tools in the panel's project, newest first ([`PanelAgentCall`](#panelagentcall)) |
| `window.astera.jobs.fromSource(itemId)` | nothing | yes | `{ opened: true }`: Astera's own window for making a Job from the plugin's item (1 to 200 characters, no control character) opened in the panel's project, where the person makes the Job or not. Only for a plugin with the `job-source` capability (`NOT_A_SOURCE` otherwise); `NO_PROJECT` for a panel opened in no project |
| `window.astera.panels.open(tab?)` | nothing | yes | `{ opened: true }`: one of the panel's own workbench tabs opened, or came forward when it was open ([`PanelTabRequest`](#paneltabrequest)). One tab for each key press or click |
| `window.astera.panels.update({ title?, hint?, data? })` | nothing | no | `null`; changes the tab this page is in: its title, its hint (an empty one shows the plugin's name again), or the data it is opened with after a restart. Only in a tab `panels.open` opened under a key or for a file (`NOT_A_TAB` otherwise) |
| `window.astera.panels.onOpen(listener)` | nothing | no | a function that stops listening; the listener gets a [`PanelTab`](#paneltab) each time `panels.open` names this tab while it is open, and once, when it starts to listen, for what was asked before the page loaded |

An Astera before 1.5.12 has no `window.astera.panels` and gives no `view` in `context()`: check for both, and draw the
whole panel there.

A call's arguments travel as JSON, at most 64 KiB, or 10 MiB for `window.astera.net.request`,
`window.astera.files.save` and `window.astera.clipboard.writeText`; a larger call is refused with `PAYLOAD_TOO_LARGE`
before Astera reads it.
`context()` names the project only when the plugin has `workspace.read`. A network request waits 30 seconds, or its
`timeoutMs` up to 120,000; at most 6 run at once for a plugin; Astera follows at most 5 redirects, each to an origin the
plugin holds. A plugin has one prompt or picker open at a time.

```js
const button = document.querySelector('#refresh')
button.addEventListener('click', async () => {
  try {
    const res = await window.astera.net.request({ method: 'GET', url: 'https://api.example.com/status' })
    document.querySelector('#out').textContent = res.body
  } catch (e) {
    document.querySelector('#out').textContent = String(e.message).split(':')[0]
  }
})
```

### `PANEL_METHODS`

```typescript
const PANEL_METHODS = ['context', 'net.request', 'net.cancel', 'secrets.list', 'secrets.request', 'secrets.delete', 'files.pick', 'files.read', 'files.create', 'files.save', 'files.onOpen', 'storage.get', 'storage.set', 'storage.delete', 'storage.keys', 'host.send', 'host.onMessage', 'clipboard.writeText', 'agentCalls', 'jobs.fromSource', 'panels.open', 'panels.update', 'panels.onOpen'] as const
```

The methods of `window.astera`, as Astera's bridge names them.

### `PanelMethod`

One of `PANEL_METHODS`.

### `PANEL_THEME_VARIABLES`

```typescript
const PANEL_THEME_VARIABLES = ['--astera-bg', '--astera-rail', '--astera-panel', '--astera-elevated', '--astera-surface-hover', '--astera-term-bg', '--astera-line', '--astera-line-soft', '--astera-text', '--astera-text-dim', '--astera-text-faint', '--astera-accent', '--astera-accent-ink', '--astera-ring', '--astera-radius', '--astera-radius-lg', '--astera-radius-sm', '--astera-marker-w', '--astera-shadow-sm', '--astera-shadow-lg', '--astera-row-pad-y', '--astera-control-h', '--astera-font-sans', '--astera-font-mono', '--astera-tracking', '--astera-danger', '--astera-danger-bg', '--astera-danger-line', '--astera-warn', '--astera-warn-ink', '--astera-warn-bg', '--astera-warn-line', '--astera-ok', '--astera-ok-bg', '--astera-info', '--astera-info-bg', '--astera-info-line', '--astera-confirm', '--astera-confirm-hover'] as const
```

The CSS variables Astera sets on a panel page's `:root` from the theme the person picked (a plugin theme too), before
the page's first paint, and sets again when they pick another; `window` then gets an `astera:themechange` event, after
which `getComputedStyle(document.documentElement)` reads the new values. Write each with a fallback, such as
`var(--astera-bg, #0a0a0a)`, so the page still draws where Astera is not (a browser, a test). The same style gives the
page the app's own scrollbars (`::-webkit-scrollbar` rules drawn from these variables); a rule of the page's own for them
comes later and wins.

| Variables | What they are |
|---|---|
| `--astera-bg`, `--astera-panel`, `--astera-elevated`, `--astera-surface-hover`, `--astera-rail`, `--astera-term-bg` | surfaces: the page, a sidebar, a raised or picked row, a row under the pointer, the activity rail, a terminal or code block |
| `--astera-line`, `--astera-line-soft` | dividers: between regions, between rows |
| `--astera-text`, `--astera-text-dim`, `--astera-text-faint` | text, from strongest to faintest |
| `--astera-accent`, `--astera-accent-ink`, `--astera-ring` | the accent (a primary button, a picked tab), text on it, and the focus ring |
| `--astera-radius`, `--astera-radius-lg`, `--astera-radius-sm`, `--astera-marker-w` | corners, and the width of a picked row's marker (0 when the theme marks with a fill) |
| `--astera-shadow-sm`, `--astera-shadow-lg` | shadows, for a menu or a dialog |
| `--astera-row-pad-y`, `--astera-control-h` | the theme's density: a row's vertical padding, a control's height |
| `--astera-font-sans`, `--astera-font-mono`, `--astera-tracking` | the theme's faces and letter spacing; Astera serves its own faces to the page |
| `--astera-danger`, `--astera-warn`, `--astera-ok`, `--astera-info`, `--astera-confirm` and their `-bg`, `-line`, `-ink`, `-hover` | state colours every theme shares |

### `PanelThemeVariable`

One of `PANEL_THEME_VARIABLES`.

### `PANEL_ERROR_CODES`

Every code a call can be refused with. The sentence after the code is for a person and may change; the code does not.

| Code | Means |
|---|---|
| `BAD_HANDLE` | the handle is not a file this panel was given |
| `BAD_KEY` | a storage key is not text of 1 to 128 characters |
| `BAD_REQUEST` | the request is not one Astera can make (a missing name, value or origin, a malformed address) |
| `BAD_SECRET` | the secret's name or value is not one the store keeps |
| `BAD_VALUE` | the value to store is not JSON |
| `BLOCKED_ADDRESS` | the address is one no panel may reach (link-local, cloud metadata) |
| `BUSY` | the plugin already has a prompt or picker open |
| `CANCELLED` | `net.cancel` stopped the request |
| `CONFLICT` | the file changed, appeared or went since the panel read it |
| `ENCODING` | an answer to a request carrying a secret came in an encoding Astera cannot check for the secret |
| `EXISTS` | a file is already where the person named a new one |
| `FAILED` | the call failed for a reason with no code of its own |
| `FORBIDDEN` | the Host refused the call |
| `HOST` | the Host cannot be asked: not running, or gone |
| `INVALID_ARGUMENTS` | the call's arguments are not what the method takes |
| `NETWORK` | the address could not be resolved or reached |
| `NOT_ANSWERED` | the person closed the prompt without answering; the next call asks again |
| `NOT_A_SOURCE` | `jobs.fromSource` from the panel of a plugin with no job source |
| `NOT_A_TAB` | `panels.update` from the sidebar's view or the panel's own tab, which have no name of their own to change |
| `NOT_FOUND` | the file is not there, is not a file, or has not been saved yet |
| `NOT_GRANTED` | the plugin may not reach that origin, or not for that method |
| `NOT_INSTALLED` | the plugin is not installed |
| `NOT_SUPPORTED` | this Host runs no plugin code |
| `NOT_UTF8` | `files.read` reads UTF-8 text files only, and this file is not one |
| `NO_GESTURE` | the method needs a key press or click in the panel within the last 5 seconds |
| `NO_HOST_CODE` | `host.send` or `host.onMessage` in a plugin with no Host code |
| `NO_PERMISSION` | the plugin was not granted the permission the method needs |
| `NO_PROJECT` | the panel was opened with no project open, or its project is no longer open |
| `OUTSIDE_PROJECT` | the file is not in the panel's project, or now points outside it |
| `PAYLOAD_NOT_JSON` | the message cannot be sent as JSON |
| `PAYLOAD_TOO_LARGE` | the call's arguments, as JSON, pass 64 KiB (10 MiB for `net.request`, `files.save` and `clipboard.writeText`) |
| `PLUGIN_FAILED` | the plugin's `onPanelMessage` threw |
| `PLUGIN_NOT_RUNNING` | the plugin's Host code is not running |
| `PLUGIN_OFF` | the plugin is turned off |
| `PRIVATE_ADDRESS` | the address is this computer or the local network, which the person has not allowed for that origin |
| `REDIRECT_LIMIT` | more than 5 redirects |
| `REFUSED` | the person refused: the origin, or entering the secret |
| `REPLY_TOO_LARGE` | the plugin's answer is larger than 64 KiB |
| `SAFE_MODE` | Safe Mode is on: no plugin runs |
| `SAVE_FAILED` | the file could not be written, or the editor holding it could not save it |
| `SECRET_NOT_BOUND` | the request names a secret at an origin it may not be sent to |
| `SECRET_UNKNOWN` | the request names a secret the panel does not have: ask for it with `secrets.request` |
| `STORAGE_FULL` | the plugin's store would pass 5 MiB |
| `TIMEOUT` | the request, or the plugin's answer, took too long |
| `TLS` | the server's certificate was refused |
| `TOO_LARGE` | a message to the plugin's Host code passes 64 KiB, or a file to read passes 5 MiB |
| `TOO_MANY_CALLS` | more than 20 calls in a second |
| `TOO_MANY_REQUESTS` | more than 6 network requests at once |
| `UNKNOWN_METHOD` | no such method |
| `UNSAVED_IN_EDITOR` | the file has unsaved changes in an editor tab |
| `WRONG_TYPE` | the file's extension is not one the panel takes |

### `PanelErrorCode`

One of `PANEL_ERROR_CODES`.

### `PanelContext`

What `context()` answers: `plugin` (its id), `panel` (the panel's id), `project` (`project.root` and
`project.name`, only with `workspace.read` and a project open when the panel opened) and `lang`, the app's language
at the time of the call (`en`, `ko`, `ja` or `es` today). More languages may come, so fall back to English for one the
panel has no text for, and when an Astera that does not send it leaves `lang` out.

`view` is where the page is drawn: `sidebar`, at most 520 pixels wide, or `tab`. In a tab `panels.open` opened under a key
or for a file, `tab` is there too, a [`PanelTab`](#paneltab). So one page draws three shapes: the part a person picks in
(`view` is `sidebar`), the part that shows what they picked (`tab` is there), and both side by side (a tab without `tab`,
which the plugin's command opens, and an Astera that gives no `view`).

### `PanelTab`

A tab a panel opened under a key: `key`, and `data`, what `panels.open` was given or the tab last set with
`panels.update`. It comes back with the tab after a restart, so it says what to load, not the loaded thing. It is the
tab's own: `panels.open` naming an open tab does not change it, so nothing the person left in the tab is written over. The
page gets what was asked through `panels.onOpen`, and keeps it with `panels.update` if the tab is for that now.

### `PanelTabRequest`

What `panels.open` takes, one of three:

- `key` (1 to 128 characters on one line), `title`, and optional `hint` and `data`: the panel's tab under that key. The
  title is cut at 80 characters and the hint, dimmed after it, at 120; without a hint the plugin's name is there. `data` is
  JSON of at most 16 KiB (`TOO_LARGE` past it).
- `file`, a handle this panel was given, and optional `title`, `hint` and `data`: that file's own tab, named by the file,
  which gets the file through `files.onOpen`, after a restart too.
- nothing: the panel's own tab, the one its command opens.

The tab opens in the calling panel's project. One already open under that key in another project is loaded again in this
one.

### `PanelNetRequest`

`method`, `url`, and optional `headers`, `body` (text, at most 10 MiB), `timeoutMs` (up to 120,000; 30,000 without it)
and `id` (at most 64 characters, what `net.cancel` takes; Astera makes one when it is left out). A header value, a query
value or the body may name a secret as `{{secret:<name>}}`, which Astera fills in just before sending, and only to an
origin the secret is bound to. A header value may also carry `{{basic:<name>:<user>}}` (the user percent-encoded), which
Astera sends as `base64(user:secret)` for Basic auth; anywhere else it is refused.

### `PanelNetResponse`

`status`, `headers`, `body`, `bodyEncoding` (`text`, or `base64` for anything else), `ms`, and `truncated` (the body
passed 20 MiB and was cut) and `redirectedTo` (the origin a redirect pointed at that the plugin may not reach: the
request stopped there) when they apply. Every secret of the plugin in it reads `[redacted]`, and so does the Basic pair
a `{{basic:}}` reference sent.

### `PanelSecretInfo`

A secret entered for the plugin's panels: `name` and the `origins` it may be sent to. A panel never reads a value.

### `PanelFileHandle`

A file the person picked, named or opened in the panel: `handle` (never a path) and `name`.

### `PanelFileText`

A file's UTF-8 text (`text`, at most 5 MiB) and the `revision` `files.save` must be given next.

### `PanelAgentCall`

One call of the plugin's agent tools in the panel's project, as `agentCalls` gives it: `at` (milliseconds), `session`,
`agent` (the session's name) and `vendor` (`claude` or `codex`), both null for the person's own terminal, `tool`, `effect`
(`read` or `change`), `summary` (the tool's own line) and `outcome` (`done`, `refused`, `failed` or `not-approved`).
Astera keeps the last 200 calls of the last 7 days.

## Not in the SDK

What agents and authors often reach for, and what to use instead:

- **A panel's own network.** A page cannot fetch or open a socket: its Content-Security-Policy refuses every request.
  Use `window.astera.net.request`, with the `network.request` permission.
- **Node in a page.** A page has no `require`, no `process` and no file system. Read and save the person's files with
  `window.astera.files`, keep data with `window.astera.storage`, and do the rest in Host code reached with
  `window.astera.host.send`.
- **A data folder.** Astera gives a plugin none yet. Its installed copy, `ctx.plugin.dir`, is replaced on every install
  and update (and on each change under `astera plugins dev`), so nothing written there lasts. Keep secrets in
  `ctx.secrets`, settings in `astera.settingsSchema`, a panel's state in `window.astera.storage` (which Host code reads
  as `ctx.storage`), and anything else in a
  folder of the plugin's own outside the installed copy. Host code is trusted code and could write anywhere the person
  can: it must not write outside what it owns.
- **A method the tables above do not list.** There is none: if you need one, say so rather than calling a name that is
  not here.
