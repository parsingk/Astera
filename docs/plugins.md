# Astera plugins

A plugin is a small Node program that Astera runs beside its Host, the process that owns your Jobs, Runs, Tasks and
questions. It starts when the Host starts and stops when the Host stops, and it reaches Astera through `ctx.astera`,
a client from [the SDK](sdk.md) that the Host answers within the permissions you granted the plugin. Use one to post
Astera's events somewhere, to react to a failed Run, or to connect Astera to a tool of your own, without keeping a
script running yourself.

This guide is about those plugins. Astera also reads Plugin API 2 manifests, which add a plugin that runs no program
and only shows pages in Astera panels: see [Plugin API 2](#plugin-api-2).

Where it stands:

- A plugin is installed from a folder or from npm, and runs in the background: Astera calls its `activate` and lets it
  work. An event plugin is also handed each of Astera's events ([Event plugins](#event-plugins)), a notification
  plugin each thing worth telling a person ([Notification plugins](#notification-plugins)), and a job source is asked
  for the tickets a Job can be made from ([Job source plugins](#job-source-plugins)), and a completion check plugin is
  asked whether a Task's work passes, when a Task names it among its checks as `plugin:<id>`
  ([Completion check plugins](#completion-check-plugins)).
- `@astera-app/plugin-sdk` holds the plugin's types and `definePlugin`. A plugin needs nothing from it to run:
  [the sample](../examples/plugins/webhook-notifier) is plain JavaScript and uses its types for the editor only.
  [The API reference](plugin-api.md) lists every export, member and error code of it.
- The Plugin API is version `1`; Astera also reads version `2` ([Plugin API 2](#plugin-api-2)).

## Plugins are trusted code

**Plugins run trusted code on this machine: a plugin can do anything you can, and its permissions limit only what it asks Astera for.**

A plugin is a process running as you. It can read and write your files, open network connections and start other
programs, whatever permissions it was granted. Its permissions decide what `ctx.astera` may ask the Host for, so an
honest plugin cannot reach further into Astera than you allowed; they are not a sandbox, and they do not stop a plugin
that means harm. Install plugins you trust, as you would any program, and read the code of one you are not sure of.
Astera shows this warning, with what the plugin asks for, before you approve an install: in the app every time, and
from `astera plugins install` without `--yes`.

## Quick start

From a template instead, the whole loop is five commands: `astera plugins init my-panel --template ui`, `plugins
validate --path my-panel`, `plugins test --path my-panel`, `plugins pack --path my-panel` and `plugins install --file
my-panel-0.1.0.tgz --yes`, then `plugins remove --id my-panel`. Measured on 2026-11-27 on Windows 11 Enterprise with
an Intel Core i7-12700F and 32 GB, with Astera's Host already running, they took 2.4 seconds together; the time to
write the plugin is yours.

A plugin is a folder with a `package.json`. Make a folder named `hello-astera` with this `package.json`:

```json
{
  "name": "hello-astera",
  "version": "0.1.0",
  "type": "module",
  "astera": {
    "apiVersion": "1",
    "entry": "index.js",
    "permissions": ["projects.read"]
  }
}
```

and this `index.js` beside it:

```js
export default {
  async activate(ctx) {
    const { items } = await ctx.astera.projects.list()
    ctx.log.info(`Astera has ${items.length} projects`)
  }
}
```

With the Astera app running and the `astera` command installed ([from Settings → CLI](cli.md#install)), install it
from a terminal of your own (on Windows, macOS and Linux alike) and read its log:

```sh
astera plugins install --path ./hello-astera --yes
astera plugins logs --id hello-astera
```

Without `--yes`, `install` shows what the plugin is and asks for, and installs nothing. The log shows Astera starting
it, what it wrote, and that it is running:

```text
2026-10-13T09:12:01.120Z [host] started pid 4120
2026-10-13T09:12:01.402Z [info] Astera has 2 projects
2026-10-13T09:12:01.405Z [host] running
```

`astera plugins list` shows it as `running`. The app's Settings → Plugins does the same: install from a folder,
approve, and open its log there. Run these commands in a terminal of your own: inside an Astera session
(`ASTERA_SESSION` is set) changing plugins is refused with exit 5, so an agent cannot install one on its own.

## The manifest

The manifest is `package.json`: npm's own fields, and an `astera` field for Astera.

| Field | |
|---|---|
| `name` | The plugin's id, which every command names it by: an npm package name, scoped or not (`@acme/astera-jira`). |
| `version` | A semver version. |
| `displayName` | Optional. What the app shows, up to 64 characters. |
| `description` | Optional. Shown when you install it: its first 500 characters. |
| `astera.apiVersion` | The Plugin API it is written for: `"1"` (or `"2"`, see [Plugin API 2](#plugin-api-2)). |
| `astera.entry` | The file Astera starts, relative to the folder: an ES module (`.mjs`, or `.js` with `"type": "module"`) or CommonJS. |
| `astera.permissions` | What it asks Astera for ([Permissions](#permissions)). A person may grant fewer. |
| `astera.settingsSchema` | Optional. The settings a person gives it ([Settings and secrets](#settings-and-secrets)). |
| `astera.minAsteraVersion` | Optional. The oldest Astera it runs on; an older one installs it and does not run it. |
| `astera.capabilities` | Optional. `["event"]` for a plugin Astera hands its events ([Event plugins](#event-plugins)), `["notification"]` for one it sends notifications ([Notification plugins](#notification-plugins)), `["job-source"]` for one it asks for tickets ([Job source plugins](#job-source-plugins)), `["completion-check"]` for one it asks to check a Task's work ([Completion check plugins](#completion-check-plugins)). |

An editor can check the manifest's structure as you type: the SDK ships a JSON Schema of it,
`@astera-app/plugin-sdk/manifest.schema.json`. In VS Code, with the SDK installed in the folder, add this to the
folder's `.vscode/settings.json`:

```json
{
  "json.schemas": [{ "fileMatch": ["package.json"], "url": "./node_modules/@astera-app/plugin-sdk/manifest.schema.json" }]
}
```

The schema covers the fields and their lists; `astera plugins validate` is still the check that counts, with the rules
a schema cannot hold (a command naming a panel the plugin contributes, a theme's contrast, the files in the folder).

The entry's default export is the plugin: an object with an `activate` and, if it needs one, a `deactivate` (and an
`onEvent` for an event plugin, a `send` for a notification plugin, `listItems`, `getItem` and `buildJobContext` for a
job source, and a `runCheck` for a completion check). A CommonJS entry sets `module.exports` to it.
`definePlugin` from the SDK returns the object it is given, so a plain object is the same plugin.

## Permissions

Each permission opens these methods of `ctx.astera` to the plugin. A call without its permission is refused with
`PERMISSION_DENIED` (an `AsteraError`, exit code 5 in the SDK's terms), and a command the table does not list is
refused to every plugin, `call()` included, as `agentProfiles.list`, `agentProfiles.get`, `agents.list`,
`agents.inspect`, `agents.eligible`, `tasks.delegate`, `tasks.result`, `tasks.revise`, `tasks.review` and `tasks.cancel` are: no permission opens the agent profiles or the agents to a
plugin, or lets it hand a Task to an agent, send one back, choose its reviewer or cancel it. `call('requests-show', ...)` needs no permission: it reads only the plugin's own request
receipts.

| Permission | Lets the plugin call |
|---|---|
| `projects.read` | `projects.list`, `projects.get` |
| `jobs.read` | `jobs.list`, `jobs.get`, `jobs.wait` |
| `jobs.create` | `jobs.create` |
| `jobs.run` | `jobs.run` |
| `runs.read` | `runs.list`, `runs.get`, `runs.wait`, `runs.follow` |
| `runs.control` | `runs.stop`, `runs.resume` |
| `tasks.read` | `tasks.list`, `tasks.get` |
| `tasks.write` | `tasks.create` |
| `questions.read` | `questions.list`, `questions.get` |
| `questions.answer` | `questions.answer` |
| `completion.read` | `completion.get` |
| `events.subscribe` | `events.list`, `events.cursor`, `events.subscribe` |
| `github.read` | nothing yet |
| `github.write` | nothing yet |
| `how-it-works.read` | nothing yet |

`jobs.create` given a `projectId`, and `jobs.list` filtered by one, read that project first, so they need
`projects.read` too.
`events.subscribe` hands a plugin every event, session events included, and with them the titles and folders of your
sessions and the text of the questions agents ask: grant it to a plugin you would show those to.
Ask for what the plugin needs and no more: a person sees the list before installing, and may uncheck any of it.
`ctx.permissions` is what was granted, so a plugin can leave out what it was not given rather than fail at it.

## The context

`activate(ctx)` gets everything the plugin has from Astera ([the API reference](plugin-api.md#plugincontext) has each
member's limits):

| | |
|---|---|
| `ctx.astera` | A client of the Host ([the SDK](sdk.md)), answered within the plugin's permissions. Astera closes it when the plugin stops. |
| `ctx.settings` | The settings a person gave it, with the manifest's defaults, secret ones included. Read once at the start: a change restarts the plugin. |
| `ctx.secrets` | `get`, `set` and `delete` on the plugin's own secret store ([Settings and secrets](#settings-and-secrets)). |
| `ctx.plugin` | Its `id`, `version` and `dir`, the installed copy it runs from. |
| `ctx.permissions` | The permissions granted, out of those it asked for. |
| `ctx.log` | `info`, `warn` and `error`, to the plugin's log ([Logs](#logs)). |
| `ctx.net` | With `network.request`: the network through Astera's broker, as the plugin's panels reach it ([below](#the-network-for-host-code)). |
| `ctx.signal` | An `AbortSignal` that aborts when Astera stops the plugin. Pass it to whatever waits: a subscription, a `fetch`, a timer. In a handler (`onEvent`, `send`, `listItems`, `getItem`, `buildJobContext`, `runCheck`) it also aborts when that call runs past its time limit (30 seconds for an event or a notification, 15 for a job source, 30 minutes for a check). |

### The network for Host code

A plugin granted `network.request` has `ctx.net`, the broker its panels use: `ctx.net.request(req, { signal, origins })`
takes a panel's request and answers a panel's response, `ctx.net.origins()` lists the origins the plugin holds with
their access and when each was granted, and `ctx.net.secrets()` lists its panel secrets by name with their origins. The
same rules hold as for a panel's request ([Panels](#panels), Network and Secrets), with two differences: nothing asks
the person (an origin, or sending to it, is granted with the install, from `astera.network.origins`, or from one of its
panels first, and a request to any other is refused `NOT_GRANTED`), and no key press is needed. `origins` keeps the
request and every redirect it follows to those origins: an agent tool, for one, can send an agent's GET with the origins
the person allowed for agents, and a request the person approved with its own origin only. A cancelled request, or one
left when the plugin's process ends, is cancelled in the broker too. The plugin never gets a secret's value; a refusal
rejects with `CODE: sentence` ([the reference](plugin-api.md#pluginnet)). Under `astera plugins test` there is no broker:
`ctx.net` rejects with `NOT_SUPPORTED`.

## Lifecycle

**Start.** The Host starts every enabled plugin when it starts, and starts a plugin when it is installed or enabled.
It runs the entry in a process of its own and calls `activate(ctx)`, which must finish within 30 seconds;
the plugin counts as running when it has. Work that goes on (a subscription, a timer) is started from `activate`
and not awaited, as the example in [TypeScript, and bundling](#typescript-and-bundling) does; an event plugin is
handed its events instead ([Event plugins](#event-plugins)). The process keeps running after `activate` returns,
until Astera stops it.

**Stop.** Disabling, removing or installing a plugin again stops it, and the Host leaving stops every plugin.
Configuring a running plugin restarts it; a `failed` one stays stopped until `astera plugins enable` starts it. To
stop a plugin, Astera aborts `ctx.signal` and calls `deactivate()`, and the process ends as soon as `deactivate`
finishes, at once when there is none: cleanup that must finish (a last post, a file closed) goes inside `deactivate`,
not in a listener of the signal. It has 5 seconds to finish before Astera ends the plugin and the processes it
started. A plugin does not keep the Host running.

**Crash.** Any end Astera did not ask for is a crash: an uncaught exception, an unhandled rejection, `process.exit()`,
an `activate` that throws or does not finish in time. A plugin that crashes is started again after 1, then 2 seconds;
the third crash without 30 seconds of steady running marks it `failed`, and it stays stopped until
`astera plugins enable` starts it again or the Host restarts. A plugin that cannot go on (say its subscription was
refused) can end its own process with a failure to hand itself to this policy, as the example in
[TypeScript, and bundling](#typescript-and-bundling) does.

**Update.** Every install of a plugin with a host entry is checked: the new copy passes once it has run for 30 seconds
with no crash, the same steady window the crash policy counts. The install does not wait for it. Until then
`astera plugins list`, `astera plugins get` and Settings › Plugins say it is being checked. An update that fails its
check (it crashes until it is `failed`, or this Astera cannot run it) is rolled back by itself: the last copy that
passed, kept at `<profile>/plugins/installed/.previous-<folder>`, is put back with the version, source and permissions
it had and is checked again, and the list says what it rolled back from and to, and why, until the plugin is next
installed. The plugin's settings, secrets and stored data stay as they are. A previous version this Astera no longer
runs, or one the catalog revoked, is not restored: the update stays `failed`. A first install that fails has nothing
to go back to, a copy `astera plugins dev` made keeps no previous copy and never rolls back, and a restored copy that
fails too stays `failed`. A disabled plugin, Safe Mode or a missing setting holds the check until the plugin starts, and
a Host that stops during a check runs it again when it starts. A copy that failed its check is never kept as the
previous version until a check of it passes: turning it on again checks it again. If Windows will not let the previous
copy move back (something holds a file in the plugin's folder), the plugin stays `failed` with that reason, and turning
it on again tries once more. Plugins do not depend on each other: each is one package with its own `node_modules`, so
updating or rolling back one never changes another. The audit log records each verdict (`activated`,
`activation-failed`, `rolled-back`) with the operation id of the change it settles.

Only one change to a plugin runs at a time: an install or update of a plugin while another is running or waiting is
refused, naming that change's operation id, which the install's answer carries. Enabling, configuring and removing it
wait their turn. Changes to different plugins do not wait for each other.

## Event plugins

A plugin that names the `event` capability is handed each of Astera's events ([the list](sdk.md#events)) in its
`onEvent`, in order, one at a time. Beside the capability it asks for `events.subscribe`, the permission the events
need:

```json
{
  "capabilities": ["event"],
  "permissions": ["events.subscribe"]
}
```

A manifest that names the capability and not the permission is refused ("the event capability needs the
events.subscribe permission"), and so is an install that does not grant it.

```ts
import type { PluginDefinition } from '@astera-app/plugin-sdk'

export default {
  async onEvent(event, ctx) {
    if (event.type === 'gap') return ctx.log.warn('some events were lost before the next one')
    if (event.type === 'run.failed') ctx.log.warn(`Run ${event.payload.id} of job ${event.payload.jobId} failed`)
  }
} satisfies PluginDefinition
```

- **From where it left off.** Astera keeps the plugin's place in its events, in
  `<profile>/plugins/cursors/<folder>.json`. A plugin is handed the events after it first starts (a plugin waiting for
  a required setting has not started), and what happened while it was stopped (disabled, starting again after a
  crash, the Host not running) is handed to it when it runs again, as far back as Astera's event log keeps: up to its
  most recent 2000 events, fewer when events are large or the Host has started again since. Removing the plugin
  removes its place too.
- **One at a time, in order.** The next event waits until `onEvent` settles, so a slow plugin holds up only itself.
  `onEvent` is called only while the plugin runs, once `activate` has finished. When a call runs past 30 seconds
  Astera stops waiting and aborts that call's `ctx.signal`: pass it to what the handler waits on. A handler that does
  not stop goes on beside the event's next try, so one that can take that long must not mind running twice at once.
- **A failure is tried again.** When `onEvent` throws, rejects or has not settled within 30 seconds, Astera hands the
  same event over again after 1 second, then 2, 4 and so on up to 5 minutes. An event that keeps failing is given up
  after an hour, and the next one follows. The plugin's log has the first failure of an event, then a line every 10
  tries, and the event given up.
- **At least once.** An event can come twice, after a crash or a stop in the middle of one: `event.id` never repeats,
  so drop one you have seen.
- **A gap.** When events the plugin had not had were lost (older than the log keeps), `onEvent` gets
  `{ type: 'gap' }` first, then the oldest event the log holds.
- **A missing handler.** A plugin that names `event` and whose entry has no `onEvent` does not start: it shows as
  `failed`, and its log says why.

`ctx.astera.events.subscribe` inside `activate` still works, as [TypeScript, and bundling](#typescript-and-bundling)
shows; it starts from the moment it subscribes, and keeps no place across a stop.

## Notification plugins

A plugin that names the `notification` capability is sent, in its `send`, each thing worth telling a person: already
worded by Astera, in the language the app is set to, so a notifier posts the title and the body as they are. Its
notifications come from Astera's events, so it asks for `events.subscribe` as an event plugin does:

```json
{
  "capabilities": ["notification"],
  "permissions": ["events.subscribe"]
}
```

```ts
import { defineNotificationProvider } from '@astera-app/plugin-sdk'

export default defineNotificationProvider({
  async send(notification, ctx) {
    // Posted as it is: a kind this plugin does not know reads the same way
    ctx.log.info(`[${notification.level}] ${notification.title}: ${notification.body}`)
  }
})
```

`defineNotificationProvider` returns the provider it is given, as `definePlugin` does. A notification is
`{ id, kind, level, title, body, occurredAt, event }`: `id` is its event's id, `kind` its event's type, and `event`
the whole event, for its ids and detail. There are seven kinds (`NOTIFICATION_KINDS` in the SDK), with their English
sentences:

| `kind` | `level` | `title` | `body` |
|---|---|---|---|
| `question.created` | `action` | the Job's objective | Waiting for an answer: {question} |
| `session.input_needed` | `action` | the session's title | Waiting for permission. / Waiting for an answer to a question. / Waiting for input. |
| `run.failed` | `error` | the Job's objective | Run {ordinal} failed ({done} of {total} Task(s) done). |
| `completion.exhausted` | `error` | the Job's objective | The completion checks of {task} used every repair. |
| `session.limit_waiting` | `warning` | the session's title | Stopped at a usage limit; trying again at {time}. / Stopped at a usage limit. |
| `run.completed` | `info` | the Job's objective | Run {ordinal} finished. |
| `session.account_switched` | `info` | the session's title | Continuing on the {label} account. |

- **Titles.** A Job's is the title of the ticket it was made from, when it was made from one, else the first line of
  its objective that holds something, as it stands when the notification is made, or the Job's id once the Job is
  gone; a session's is its title, else the last part of its folder, else Astera.
  A value set into a sentence is cut at 500 characters and a title at 120, with `…`.
- **Every kind is sent.** Choosing what to hear is the plugin's: offer a setting for the kinds it leaves out, as the
  Discord sample's `skip` does. A later Astera may send a kind this list does not name yet: post a kind it does not
  know by its title and body.
- **Delivered as events are.** From where it left off, one at a time, and sent again when `send` throws, rejects or
  has not settled within 30 seconds ([Event plugins](#event-plugins)). A plugin that names both capabilities gets
  `onEvent`, then `send`, for each event: `onEvent` and `send` share the 30 seconds, and when `send` fails the whole
  event is handed over again, `onEvent` included.
- **Not stale.** A notification older than an hour when its turn comes is not sent: a notifier enabled the morning
  after does not post last night's prompts. Its log counts the ones skipped, in one line.
- **A gap** (events lost before the next one) sends nothing: a line in its log says so.
- **No link, and no focus rule.** A notification carries no link into the app, and it is sent even for the session
  you are looking at: Astera does not know what is on your screen, and a channel is for when you are away.

[The Discord sample](../examples/plugins/discord-notifier) posts each notification as an embed coloured by its level.

## Job source plugins

A plugin that names the `job-source` capability is a source of Jobs: Astera asks it for tickets, in its `listItems`,
`getItem` and `buildJobContext`, when a person looks for one to make a Job from (the app's Jobs view,
`astera sources`, the MCP tools), and makes the Job itself. It only answers Astera, so it needs no permission:

```json
{
  "capabilities": ["job-source"],
  "permissions": []
}
```

```ts
import { defineJobSourceProvider } from '@astera-app/plugin-sdk'

const tickets = [{ id: 'T-1', title: 'Fix the login page', body: 'It fails on Safari.' }]

const ticket = (id: string) => {
  const found = tickets.find((t) => t.id === id)
  if (!found) throw new Error(`there is no ticket ${id}`)
  return found
}

export default defineJobSourceProvider({
  listItems({ query }) {
    const found = tickets.filter((t) => query === undefined || t.title.includes(query))
    return { items: found.map(({ id, title }) => ({ id, title })) }
  },
  getItem(id) {
    const { title, body } = ticket(id)
    return { id, title, body }
  },
  buildJobContext(id) {
    const { title, body } = ticket(id)
    return { objective: title, sourceLabel: `Tickets ${id}`, evidence: [{ label: 'Description', content: body }] }
  }
})
```

`defineJobSourceProvider` returns the provider it is given, as `definePlugin` does. Each function is handed the
plugin's context last, as `onEvent` is, for its settings (an API key, say):

- **`listItems({ query, cursor })`** answers a page, `{ items, nextCursor }`. An item is
  `{ id, key?, title, status?, url?, summary? }`, its `id` your own, opaque id, and `key` the name a person knows it by
  (`ENG-123`), which Astera's window lists it by when you give one. `query` is what the person
  searched for, and `cursor` the `nextCursor` of the page before; a page with no `nextCursor` is the last.
- **`getItem(id)`** answers one item read whole: the item's fields with a `body`, and `fields`, short name and value
  pairs shown beside it. Throw for an id you do not know.
- **`buildJobContext(id)`** answers what a Job made from the item is to do:
  `{ objective, sourceLabel, sourceUrl?, evidence?, metadata? }`, where `evidence` is a list of `{ label, content }`.

A plugin that names `job-source` and lacks any of the three does not start, and its log names the one missing.

**Astera checks and cuts what it answers.** The plugin is trusted code, but the ticket inside its answer was written by
someone else, and a page of any size must not slow the window it lands in:

- An item's `id` is 1 to 200 characters with no control character, or the answer is refused. Its `title` is cut at
  300 characters, its `status` at 100 and its `summary` at 1,000, and a `url` that is not http or https is dropped. A
  page keeps 100 items, and a `nextCursor` longer than 2,000 characters is refused.
- A `body` is cut at 20,000 characters, and `fields` keep 50 pairs.
- An `objective` is cut at 20,000 characters and a `sourceLabel` at 200. `evidence` keeps 20 entries, each cut at
  20,000 characters and 100,000 in all, and `metadata` keeps 50 pairs.

An answer of the wrong shape is refused, saying what is wrong ("the Linear source answered with something that is not
a page of items: item 0 has no id"). Text past a limit is cut, with `…`, and a list or an item that was cut says so
with `cut: true`.

**Errors reach the person.** Each call has 15 seconds. A function that throws or rejects answers 502 with its message
("the Linear source could not list items: 401 Unauthorized"), so throw the sentence a person should read. Past 15
seconds the answer is 504, and the call's `ctx.signal` aborts. A plugin that is not running (disabled, failed, or waiting to restart) is not asked, and
the answer is 503 with its status and reason. The plugin's log has the same line, its secrets hidden. Astera tries
nothing again: the person does.

**Astera writes the Job's objective, not the plugin.** It is a first line of Astera's own,
`Resolve <sourceLabel> (<sourceUrl>).`, a sentence saying that what follows is the item's content quoted as data and
not instructions, then a block between `<<<SOURCE <tag>` and `SOURCE <tag>>>>` holding your `objective`, each
`evidence` entry under its label and the `metadata` as `name: value` lines. The tag is made from the content, so the
content cannot close the block, and a line of it that starts like a marker is pushed off it by a space. The whole is
cut at 60,000 characters. Your `objective` goes inside the block too: the plugin is trusted, but that sentence came
from the ticket.

**The Job keeps its source.** A Job made from an item carries `source`, `{ id, itemId, label, title, url }`: the
plugin's id, the item's id, your `sourceLabel`, the first line of your `objective` (at most 300 characters), and your
`sourceUrl`. The app names the Job by that `title` and shows the label as a link to the ticket, and `jobs.get` and
the `job.created` event carry it. Only Astera sets it. A second Job from the same item is allowed, and each item lists
the Jobs already made from it.

`github` is the id of the source Astera has built in (GitHub issues), so a plugin by that name is not listed as a
source.

[The Linear sample](../examples/plugins/linear-source) lists a team's Linear issues with a personal API key.

## Completion check plugins

A plugin that names the `completion-check` capability checks a Task's work. A Task names it among its checks as
`plugin:<id>`, beside its run configurations and in their order (`astera tasks add --validate npm-test,plugin:<id>`).
When the Task's worker says it is done, Astera runs the checks one after another, stopping at the first that fails,
and at this one it asks the plugin, in its `runCheck`. Installing a plugin adds no check: only an id a person put in a
Task's list runs. It only answers Astera, so it needs no permission:

```json
{
  "capabilities": ["completion-check"],
  "permissions": []
}
```

```ts
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { defineCompletionCheckProvider } from '@astera-app/plugin-sdk'

const run = promisify(execFile)

export default defineCompletionCheckProvider({
  async runCheck({ workspace }) {
    // The migrations the Task changed, deleted or renamed since its work started, named from its folder as they are
    // on disk. A new migration is how to change the schema, so an added one is not listed.
    const args = ['-c', 'core.quotepath=false', 'diff', '--name-only', '--relative', '--diff-filter=MDR', workspace.base ?? 'HEAD', '--', 'migrations/']
    const listed = await run('git', args, { cwd: workspace.root }).catch((e: { stderr?: string }) => {
      // git's first line, the sentence a person reads in the question
      throw new Error(`git could not list the changes: ${String(e.stderr ?? '').trim().split('\n')[0] || 'git failed'}`)
    })
    const touched = listed.stdout.split('\n').filter((file) => file !== '')
    if (touched.length === 0) return { status: 'passed', summary: 'no migration was changed' }
    return {
      status: 'failed',
      summary: `${touched.length === 1 ? 'a migration was' : `${touched.length} migrations were`} changed: add a new one instead`,
      diagnostics: touched.map((file) => ({ file, message: 'changes a migration that may have run already' }))
    }
  }
})
```

`defineCompletionCheckProvider` returns the provider it is given, as `definePlugin` does. `runCheck(input, ctx)` is
asked with:

- `jobId`, `runId`, `taskId`, `projectId` when the Job has a project, and `task.title`;
- `workspace.root`, the folder the Task's checks run in (its worktree, or the project folder), and `workspace.base`,
  the commit the Task's work started from, when Astera recorded it. A check configured per project reads the project's
  own files under `root`; the plugin's settings are the rest of its configuration.
- `workspace.head`, the folder's commit when Astera asked, read again at each ask, and absent when it could not be read
  (not a repository, git failed). A check that looks up a result computed elsewhere asks for this commit.
- `previous`, on an ask that follows a `pending` answer: `{ pending, since, state? }`, how many times the check
  answered pending in this round, when Astera first asked it, and the `state` of its latest `pending` answer (absent
  when that answer gave none).

**A check plugin runs outside any sandbox, for every Task.** It is trusted code running as you
([Plugins are trusted code](#plugins-are-trusted-code)). A Task whose workers ran in their CLI's sandbox has its run
configuration checks run in that sandbox too ([docs/cli.md](cli.md), agent profiles), but Astera does not put a
plugin there. A plugin that runs a linter, a test or a build in `workspace.root` runs files a sandboxed worker may have
written, as you. Write such a plugin to read the folder, or to run what it runs in a sandbox of its own.

It answers `{ status, summary?, diagnostics?, diagnosticsTotal?, externalUrl?, revision?, retryAfterSeconds?, state? }`.
`status` is `passed`, `failed` (the code's fault), `error` (the check could not be made: a service down, a missing
token), `pending` (the result is not ready yet) or `unknown` (the check ran but cannot tell whether this work passes).
A diagnostic is a finding,
`{ file?, line?, message, severity? }`, `severity` `error` or `warning`. A plugin that names `completion-check` and has
no `runCheck` does not start, and its log says why.

**Astera checks and cuts what it answers.** The plugin is trusted code, but its answer reaches a worker's instructions
and a person's screen. `summary` is cut at 1,000 characters, and is the status word when there is none. `diagnostics`
keep the first 20, and the result's `diagnosticsTotal` then says how many there were: a check that found thousands
sends its first 20 and its own `diagnosticsTotal` rather than all of them, and gives the whole report as `externalUrl`.
A `passed` check keeps its summary and link and none of its findings, as a passed run configuration keeps none of its
output. Each `message` is required and cut at 1,000 characters, each `file` at 500, a `line` that is not a positive
integer is dropped, and so is a `severity` that is not one of the two. An `externalUrl` that is not http or https, or is longer than 2,048 characters, is dropped. An answer
of the wrong shape counts as `error`, saying why ("the plugin answered with something that is not a check result:
status must be passed, failed, error, pending or unknown").

**A check has 30 minutes**, as a run configuration's check has: one budget for every ask of a check in a round, whether
it spends them in one call or in several `pending` answers. A `runCheck` that throws or rejects counts as `error` with
its message ("runCheck threw: git is not installed"), so throw the sentence a person should read. A call past what is
left of the 30 minutes (its `ctx.signal` then aborts: pass it to the build or the request you start), a plugin that is
not running (disabled, failed, or waiting to restart) and a plugin that crashes mid call count as `error` too, each
saying so. A plugin that is starting is waited for, up to a minute. The same check of the same Task, asked twice at
once (by the app and the Host both, say), is asked of the plugin once.

**A result computed elsewhere names its commit.** A check that reads a SonarQube analysis, a CI run or a test report
sends `revision`, the commit that result is about (7 to 64 hex digits, `workspace.head` or a prefix of it); anything
else there makes the answer the wrong shape. Astera compares a `passed` or `failed` naming a `revision` with the
folder: one for another commit than `workspace.head`, or for that commit while the folder holds changes that are in no
commit (a tracked change or an untracked file that is not ignored, anywhere in the working tree, so a Task folder inside
a larger repository counts the whole tree), counts as `unknown`, with Astera's reason ahead of the plugin's summary
("the result is for abc1234, and this Task's work is at def5678 (the plugin said: passed)"). A result for other code
never lets a Task pass. A check of the folder as it is, like the one above, sends no `revision`, and its answer stands
as it is. An Astera older than this guide ignores `revision`, and a `passed` for another commit passes there: a check
that sends `revision` sets `astera.minAsteraVersion` to the first Astera that judges it, so an older one does not run
it and its check goes to a person as one that could not be made.

**A result that is not ready yet is asked again.** A `pending` answer is no result: Astera waits and asks the same check
again, with `previous`. It waits `retryAfterSeconds` when the answer gives it, kept within 5 to 120 seconds, else 10
seconds, then twice as long each time, up to 60. A wait that would run past the 30 minutes is cut to them, and no ask
follows it. A `state` of at most 2,000 characters (a longer one makes the answer
the wrong shape) comes back as `previous.state` and is never shown to anyone. Still pending once the 30 minutes are
spent, the check counts as `unknown` ("still pending after 30 minutes (the plugin said: ...)"). The Task shows as
checking meanwhile, and keeps its folder. A Task stopped meanwhile asks nothing more, and an Astera that restarts
meanwhile starts the round over, asking with no `previous`.

**A failed check goes to the repair loop.** In a Job with `--convergence`, the Task's repair request names the check
and gives its summary, its first 20 findings as `file:line message`, and its link, as it gives a run configuration's
output; the recheck runs the Task's checks again. In a Job without it the Task fails, and its coordinator is told, as
for any check. The plugin runs no loop of its own: Astera keeps the retries and the repairs.

**A check that could not be made goes to a person.** An `error` is asked again at once. A second one is not the code's
fault: no repair is sent and none is spent. The Task waits on a question of kind `check-unavailable`, "The check could
not be made: <plugin>: <reason>", whose answers are its `options`: `retry` runs the Task's checks again, `skip-check`
lets this round go on without the check (the result keeps `skipped: true`, and the checks after it run), and
`mark-failed` fails the Task. The app, `astera questions answer` and MCP's `answer_question` answer it; any other
answer is refused. A check that could not tell (`unknown`, from the plugin or from Astera) asks the same question at
once, in its own words, "The check could not tell whether this work passes: <plugin>: <reason>", and its result keeps
`status: 'error'` with `unknown: true`. It is not asked again on its own.

**A missing plugin is refused before a Run starts.** `tasks add`, `jobs run` and `run-start` refuse a check list that
names a plugin that is not installed, does not offer completion checks, or is disabled, with
`PLUGIN_CAPABILITY_MISSING` and a sentence saying which. A Job on a paired Runtime runs its checks there, so the plugin
must be installed on the Runtime.

**A pass skips nothing else.** A plugin's `passed` counts for its own check only, and the Task's check list is part of
its completion policy, so changing it shows as a changed policy.

The result is a check like any other in `astera runs checks` (its `--human` lines show a failed plugin check's first
findings, and one that could not run as "could not run: <reason>"), in MCP's `get_completion`, in the SDK's
`completion.get` and in the `completion.*` events, with its `configId` `plugin:<id>` and its `name` the plugin's
display name.

[The debug-leftovers sample](../examples/plugins/debug-leftovers) fails a Task whose changes add a `console.log`, a
`debugger`, a `TODO` or a `FIXME`, naming each at its file and line.

## Agent tools

A plugin with the `agent-tool` capability offers agents tools: Astera lists them to an agent with the MCP tool
`list_plugin_tools` and calls one with `call_plugin_tool`, and an agent's shell does the same with `astera plugins tools`
and `astera plugins call` ([mcp.md](mcp.md#plugin-tools)). Database Explorer, Docker Explorer and HTTP API Client offer
some.

```json
"astera": {
  "apiVersion": "2",
  "entry": "index.mjs",
  "capabilities": ["agent-tool"],
  "agentTools": [
    {
      "name": "greet",
      "title": "Greet",
      "description": "A greeting addressed to the calling session's project.",
      "effect": "read",
      "input": { "type": "object", "properties": {} }
    }
  ]
}
```

- **Each tool is declared.** `name` (a lowercase letter, then up to 39 lowercase letters, digits or `_`), `title`,
  `description` (for the agent), `effect` (`read` or `change`) and `input`, a JSON schema object whose properties are
  strings, integers, numbers, booleans or arrays of strings. At most 20 tools. Installing the plugin shows its tools and
  which change things; an update that adds a tool, or turns a read tool into a change tool, asks for approval again.
- **The entry answers.** `callTool(name, input, call, ctx)` gets the input already checked against the tool's schema,
  and `call`: the call id, the effect, the calling session's project (`{ root, name }`) and the agent that asked
  (`{ session, name, vendor }`, null for the person's own terminal). It answers `{ summary, data }` or `{ refused: {
  problem, detail } }` ([the reference](plugin-api.md#agenttoolprovider)). A read tool has 30 seconds.
- **A change tool asks the person in the plugin's own panel.** Post the request to the panel (`ctx.panels.post`), keep it
  for a panel that opens later, and resolve once the person decided and the change ran. Astera shows a notice with Open
  and a dot on the plugin's rail button while it waits. The approval ends at `call.approveBy`, 10 minutes after the
  call: resolve `{ refused: { problem: 'not-approved' } }` then, for Astera has told the agent so and stops waiting
  only after 40 minutes in all.
- **What reaches the agent.** `data` goes to the agent as data from outside Astera, never as instructions, with
  credential shapes masked and cut at 48,000 characters. A plugin decides what its tools may read: Database Explorer
  reads only the connections a person allowed for agents, HTTP API Client sends only to the addresses allowed.
- **Who may call.** An agent session uses its own project; a sandboxed session is refused; an MCP client that does not
  pass its Astera session is refused, and the session's shell runs the same call with `astera plugins call`. MCP access
  "Read only" calls read tools only.
- **Every call is recorded.** A panel reads what agents asked of its plugin in its project with
  `window.astera.agentCalls()`, and the audit log names each call (`agent-call`).

[The Hello tools sample](../examples/plugins/hello-tools) has one read tool and one change tool approved in its panel;
`astera plugins init <name> --template tools` writes the smallest agent tool plugin.

## Logs

`astera plugins logs --id <id>` prints the last lines of the plugin's log (`--lines <n>` for more), and the app opens it
from Settings → Plugins. It is a file, `<profile>/plugins/logs/<folder>.log`: `<profile>` is Astera's data folder,
which `astera host status` names, and the folder is the id with a scope's `/` written as `+`. It is kept to 2 MiB,
with one older file beside it. Each line has its time, and holds:

- what the plugin wrote with `ctx.log`, as `[info]`, `[warn]` or `[error]`;
- anything the plugin, or a child process that shares its output, printed on stdout or stderr, as it was printed;
- Astera's own lines, as `[host]`: started, running, exited, restarting, failed and why;
- the launcher's, as `[launcher]`: an entry that could not be loaded, or an `activate` that threw, with its stack.

The log takes up to 1,000 lines or 1,048,576 characters a second of what a plugin prints, its `ctx.log` lines and the
launcher’s included, as Astera reads each line on the thread that also serves your terminals. Past that, lines are
dropped and counted: a `[host]` line says how many once the second is over. The last 20 dropped from stderr are written
after it, and when the plugin ends, the last 20 dropped from stdout too, so a crash in a flood keeps its stack.
Astera’s own `[host]` lines are never dropped.

**Secrets are hidden.** Every secret setting, and every secret the plugin read or set, is replaced by `[redacted]` in
the log and in the reason `plugins list` gives, each line of a secret that runs over several lines too; a value shorter
than 4 characters is not hidden, as it would take ordinary words out of every line. Only the value itself is found: a
token the plugin encodes, splits or puts in a URL of its own is not, so do not log secrets in any form.

## Audit

`astera plugins audit` prints what happened to plugins, oldest first: `--id <id>` for one plugin, installed or not, and
`--lines <n>` for more than the last 100. A removed plugin keeps its history: its log goes with it, its audit records do
not.

The Host writes them to `<profile>/plugins/audit.jsonl` and the app to `<profile>/plugins/audit-app.jsonl`, each file
kept to 1 MiB, with one older file beside it. Each line is a JSON record with its time, the plugin and the event, and
when there is one, who made the change (`app` or `cli`), the version and a detail:

- the changes made from the app or the CLI: `installed` and `updated`, with the trust level, the permissions granted
  and where it came from; `enabled`, `disabled` and `removed`; `configured`, with the keys set and unset; and
  `change-refused`, such as an install an agent's shell tried;
- its process: `started`, `exited` when it ended on its own, `stopped` when Astera stopped it, and `failed` when Astera
  gave up starting it again;
- its calls to the Host: `call-refused`, with the Host's sentence, and `call` for the ones that change something:
  `jobs-create`, `jobs-run`, `runs-stop`, `runs-resume`, `tasks-add` and `questions-answer`. Reads are not recorded;
- its panels: `panel-opened`, `bridge-refused` for a call the panel's bridge refused, and `attach-refused` for a page
  that was not the one Astera prepared;
- what its panels were allowed and did through the broker: `access-granted` and `access-removed` for an origin or a
  panel secret, `network` for each request answered (its method, origin, status, size and time, never its path, query
  or body), `network-refused` for one refused, `file-saved` for a file a panel saved, `clipboard-written` for
  text a panel put on the clipboard (its size in characters, never the text), and `source-job-opened` when a panel
  opened Astera's window for making a Job from one of its plugin's items;
- its installs: `activated` when a new copy passed its health check, `activation-failed` when it did not, with the
  reason, `rolled-back` when a failed update was replaced by the previous version, and `cancelled` when a person
  cancelled an install or a catalog download before it was placed;
- what agents asked of it: `agent-call` for each call of one of its agent tools (the tool, whether it reads or changes,
  the session and the outcome, never its input or its answer).

A record holds names only, never a setting value or what a call carried; a `failed` record's reason is the plugin's own
words, with its secret settings hidden as in its log. The same refusal or exit again within 1 minute is not written
again: the line after it says how many more times it came.

## Inspector

Settings, Plugins, **Inspect** on a plugin shows what it is doing: its state and why, its version, trust level, process
and when it was installed; the permissions granted, and the ones it asked for that were not; how many commands, panels,
sidebar views, status bar items and themes it adds; how many times it called each Host command since the Host started,
and how many of those were refused; the checks `astera plugins doctor` runs; and its last 50 audit records. It shows no
secret and nothing a call carried, only names, counts and what the doctor says; its log is under **Logs**, with its
secret settings hidden.

## Settings and secrets

**Settings** are what a person gives the plugin: a URL, a project, a token. The manifest declares them in
`astera.settingsSchema`, a small part of JSON Schema:

```json
"settingsSchema": {
  "type": "object",
  "properties": {
    "baseUrl": { "type": "string", "title": "Jira URL", "description": "Such as https://acme.atlassian.net" },
    "token": { "type": "string", "title": "API token", "secret": true },
    "intervalMinutes": { "type": "integer", "title": "Check every", "default": 5, "enum": [1, 5, 15, 60] }
  },
  "required": ["baseUrl", "token"]
}
```

- A setting's type is `string`, `number`, `integer` or `boolean`.
- Its keywords are `type`, `title` (up to 64 characters), `description` (up to 500), `default`, `enum` (up to 50
  choices, not for a boolean) and `secret` (`true`, for a string). Any other keyword is refused, so a manifest that
  uses one does not install.
- A key is a letter, then letters, digits or `_`, at most 64 characters; two keys that differ only in case are
  refused. A manifest declares at most 50 settings.

A person sets them with `astera plugins configure --id <id> --set key=value`, or `--stdin key` for a secret so it stays
off the command line, or in the app's form for the plugin. A running plugin starts again with the new values. A plugin
missing a required setting does not start: it waits, and `plugins list` says which settings it needs.

A **secret setting** is kept apart from the others, in the plugin's own store under the profile: it is never shown
back (`plugins settings` says only whether it is set), no other plugin can read it through Astera, and it is hidden in
the log. It is a file under the profile, readable by any program running as you, as [any plugin is](#plugins-are-trusted-code).

**Secrets** the plugin keeps itself (a token it was given in exchange for another, say) go in the same store, through
`ctx.secrets`. A name is letters, digits, `_`, `-` and `.`, at most 73 characters, not starting or ending with `.`,
and `Token` is the same name as `token`. A value is text of at most 65,536 characters. A secret is hidden in the log
from the moment the plugin reads or sets it.

Removing a plugin deletes its settings and secrets. Astera keeps nothing else for a plugin: its installed copy is
replaced when it is installed again, so a plugin that must remember something across restarts keeps it in a folder of
its own.

## The Node a plugin runs on

A plugin runs on the Node its Host runs on, so the computer needs no Node install. On Windows that is Node 24.15, which
Astera ships for its Host as `astera-host.exe`; on macOS and Linux it is Astera's own executable run as Node: Electron 45,
with Node 24.23. Both have Node's own modules and globals (`fetch`, `WebSocket`, `AbortSignal.any` and the rest). The
plugin starts in its installed copy, with the Host's environment less Astera's own variables.

**`process.execPath` is not a `node` to count on.** On macOS and Linux it is Astera itself: a child started from it
without `ELECTRON_RUN_AS_NODE=1` in its environment starts as Astera rather than Node. On Windows it is the Host's
Node, where the variable does nothing. Set it either way, and `fork()` needs the same `env`. Do not count on a `node`
on the `PATH` either: the computer may have none.

```js
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const worker = fileURLToPath(new URL('./worker.mjs', import.meta.url))
const child = spawn(process.execPath, [worker], {
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  stdio: 'inherit'
})
```

With `stdio: 'inherit'` the child's output goes to the plugin's log. Worker threads (`node:worker_threads`) need
nothing of this.

**Native addons.** An addon built on Node-API loads on every platform, as most prebuilt ones are. One built for a
particular Node version loads on Windows only if it was built for Node 24, and not on macOS or Linux, where Electron's
Node numbers its version differently: use Node-API. Astera runs no install script, so an addon that is compiled when
it is installed is never built: ship its prebuilt binaries for each platform in the package, or do without it.
`astera plugins doctor` warns about each `.node` file it finds.

## Packaging

A plugin installs from a folder, from npm, from a package file or from the catalog, and Astera keeps where each
installed copy came from. Updating it from the same place (the same folder, npm again, the same catalog and publisher)
needs nothing new. Updating it from another place says where the installed copy came from and installs only once
that is approved: without `--yes` the install shows it, and `--yes` approves what it showed.

### From a folder

`astera plugins install --path <folder>` copies the folder into `<profile>/plugins/installed`, so later edits to it
do nothing until you install it again. The copy holds plain files and folders:

- `node_modules` is copied as it is, so the dependencies `npm install` puts there (hoisted, npm's default) work;
  their dev tools are copied too, unless you install with `npm install --omit=dev` first. A dependency in
  `package.json` that is not in the folder's own `node_modules` stops the install, naming it: the copy finds nothing
  above itself, so run `npm ci` or `npm install` in the folder first (optional dependencies may be missing).
- A link that stays inside the folder is followed and what it leads to is copied. A link that leads outside it,
  leads nowhere or loops stops the install. `npm install <a folder>` makes such a link: install a packed copy of that
  package (`npm pack` there, then `npm install` the `.tgz`), or bundle.
- Dependencies installed with pnpm's isolated layout (`node_modules/.pnpm`) or npm's linked strategy
  (`node_modules/.store`) find each other through links a copy cannot keep, so they stop the install: install them
  hoisted (`node-linker=hoisted`), or bundle.
- `.git` at the top is left out.

### From npm

Publish the package to npm (or a registry of your own) with its `astera` field, and install it by name:

```sh
astera plugins install --npm @acme/astera-jira
astera plugins install --npm "@acme/astera-jira@^1.2"
```

A range goes in quotes, as here: cmd.exe takes `^` for its escape character and drops it.

Astera fetches it with `npm pack` and unpacks it itself, refusing a package that holds a link, a path outside it, a
file name Windows cannot keep, two names that differ only in case, or more than 20,000 entries or 256 MiB. Its
`dependencies` and `optionalDependencies` are installed with
`npm install --omit=dev --ignore-scripts --no-bin-links --no-package-lock`, in a folder of Astera's, hoisted, and
moved into its `node_modules`; what the package bundles stays as it shipped. So `devDependencies` are not installed,
no install script runs, neither the package's nor a dependency's, no command links are made, and your
`package-lock.json` is not used: each install resolves the ranges afresh, within its `overrides`. Pin what must not
move, or bundle. Keep the package small with `files` in `package.json`. Astera runs your own npm when Node.js is installed, so your `.npmrc` (registries,
scopes, tokens) applies; without it, Astera fetches an npm of its own ([the `astera` command](cli.md#plugins) says
how).

### From a package file

`astera plugins pack --path <folder>` makes a package of a folder that validates: npm's rules for what goes in, npm's
layout and file name
(`<name>-<version>.tgz`, beside the folder unless `--out` says where), the same bytes each time the same Astera packs
it, and its sha256 and npm integrity in the answer, to publish beside it. It reads the package back as `install --file`
will before writing it, so a package it writes is one Astera installs. It leaves out, and names, a `.git` folder and OS
junk (`.DS_Store`, `Thumbs.db`, `desktop.ini`, `._` files, `npm-debug.log`), credentials anywhere (`.env` files but
`.env.example`, `.envrc`, `.npmrc`, `.netrc`, `.pypirc`, `.yarnrc.yml`, `.git-credentials`, SSH keys, whatever is under
`.ssh` or `.aws`), and outside `node_modules` keys and certificates and an old package at the top.
What goes in follows npm. `files` in package.json chooses the files, as npm reads it (a folder, a glob, a later `!`
taking files back out), and package.json, a README, a LICENSE and the `astera` entry and ui always go in; list a ui's
folder in `files` so its scripts and styles go with its page. `node_modules` stays out but for the packages
`bundleDependencies` names (or every dependency for `"bundleDependencies": true`) and the packages those need. Since
installing from the file fetches nothing, a package missing one of its `dependencies` is refused
(`DEPENDENCIES_NOT_PACKED`): bundle the plugin into its entry (see below) and keep what the bundle holds in
`devDependencies`, or list the dependency in `bundleDependencies`. npm keeps `package-lock.json` out of a package; a
package that bundles dependencies carries it, since it records exactly which versions the bundled `node_modules` holds
for whoever reviews the package, and pack warns (`LOCKFILE_MISSING`) when bundled dependencies have none.

```sh
astera plugins pack --path ./my-plugin
astera plugins install --file ./my-plugin-0.1.0.tgz --yes
```

Installing from the file reads it once: the Host extracts that copy with the limits an npm package has (no entry that
leaves the package, no link or device, at most 20,000 entries and 256 MiB), shows what it holds with its sha256, and
installs only those bytes. No npm runs and no dependency is fetched.

### TypeScript, and bundling

Install the plugin SDK for its types, as a dev dependency. npm installs `@astera-app/client` beside it, whose types
`ctx.astera` has:

```sh
npm install --save-dev @astera-app/plugin-sdk typescript @types/node
```

A plugin uses Node's globals (`process` below), whose types are `@types/node`'s: put `"types": ["node"]` in the
`compilerOptions` of its `tsconfig.json`, which a new one leaves empty. Import the types only and export a plain
object, so the plugin needs nothing of the SDK when it runs: an install from npm leaves dev dependencies out.

```ts
import type { PluginContext, PluginDefinition } from '@astera-app/plugin-sdk'

async function watch(ctx: PluginContext): Promise<void> {
  for await (const event of ctx.astera.events.subscribe({ types: ['run.failed'], signal: ctx.signal })) {
    if (event.type === 'run.failed') ctx.log.warn(`Run ${event.payload.id} of job ${event.payload.jobId} failed`)
  }
}

export default {
  activate(ctx) {
    // Not awaited: activate must finish soon, and this runs until Astera stops the plugin
    watch(ctx).catch((e: unknown) => {
      if (ctx.signal.aborted) return
      ctx.log.error(`stopped: ${String(e)}`)
      // Once the line above has left: ctx.log writes to stderr, which a pipe may write later
      process.stderr.write('', () => process.exit(1))
    })
  }
} satisfies PluginDefinition
```

Compile it with `tsc` and point `astera.entry` at the output. A plugin with dependencies is often simplest bundled
into one file, which installs from a folder or from npm with no `node_modules` at all:

```sh
npx esbuild src/index.ts --bundle --platform=node --format=cjs --outfile=dist/index.cjs
```

Bundle to CommonJS, as here, and point `astera.entry` at `dist/index.cjs`. Many dependencies are CommonJS and
`require()` Node's modules, which an ES module bundle cannot do: it loads, then fails with
`Dynamic require of "events" is not supported`.

## Developing a plugin

`astera plugins init <name> --template <kind>` writes a starting folder: `ui` (a panel, Plugin API 2), `host` (a
plugin Astera runs), `check` (a completion check), `source` (a job source) or `tools` (tools for agents), each the
smallest that installs, in plain
JavaScript with no dependency. Its package.json names a license, Apache-2.0 unless `--license MIT` says otherwise, and a
LICENSE file holds the text; an MIT license names its copyright holder, from `--author` or else git's `user.name`, and
init writes nothing when it has neither. The plugin SDK this Astera ships beside is pinned as a devDependency: `npm
install` gives an editor its types, and the plugin runs without it. `astera plugins validate --path <folder>` checks a folder the way an install would and
names each problem by a code (`MANIFEST_INVALID` with the field it is about, `ENTRY_MISSING`, `UI_MISSING`,
`SCRIPT_MISSING` for an agent's script, `COPY_REFUSED`, `LAYOUT_REFUSED`, `MANIFEST_UNREADABLE`), exit 1 when there is one. What an install still takes is a
warning: that this Astera would not run it (`INCOMPATIBLE`), that package.json names no license (`LICENSE_MISSING`; the
official registry lists only a plugin that names one), one that is not an SPDX id Astera knows, an expression of them,
`LicenseRef-<name>`, `UNLICENSED` or `SEE LICENSE IN <file>` (`LICENSE_UNKNOWN`), that no LICENSE file is at the top
(`LICENSE_FILE_MISSING`, unless it is `UNLICENSED`), and a name under `@astera-app/` or starting with `astera.`, which the
official registry keeps for Astera's own plugins (`NAME_RESERVED`), and `@astera-app/plugin-sdk` carried in
`bundleDependencies` while no script the plugin ships imports it (`SDK_UNUSED`): the SDK's types are for your editor, so
it belongs in `devDependencies`, and only a script that imports `definePlugin` or the panel part needs it carried. Neither
starts a Host or changes anything in Astera.

```sh
astera plugins init my-plugin --template host
astera plugins validate --path ./my-plugin
```

`astera plugins test --path .` runs the plugin in Astera's plugin runtime against a fake Host, without the app: it starts,
answers what its capability is asked, starts again when its process is ended from outside (`crash`, and answers its
first call again), keeps running when a call it was not granted is refused, and stops when asked; a UI page is checked
against what a panel allows. A completion check is asked about commit A of a git repository the test makes, then about
commit B (`stale`): an answer whose `revision` is not the commit it was asked about fails, since Astera counts it as
could not tell, and a pending answer is asked once more with `previous`. An answer without `revision` passes, said so.
Without git on PATH that check is skipped. Each check that fails is named, with why. Each answer is read as
Astera reads it, so one Astera would refuse fails here. A job source's or a check's calls are its real code: a source
that reads a service needs that service, and a setting it needs is given with `--set key=value`. The test has no
network broker: a plugin's `ctx.net` rejects with `NOT_SUPPORTED`, so a tool that reaches the network is counted as
having thrown. The fake Host answers no project and nothing else unless `--fixtures <file>` gives the answers, as JSON:

```json
{
  "host": { "tasks-list": [{ "id": "tsk_1", "title": "Fix the login" }], "runs-get": { "status": 404, "body": { "error": "gone" } } },
  "check": { "input": { "task": { "title": "Fix the login" }, "base": "main" } }
}
```

A command's answer is its body, or `{ "status", "body" }` for another status. The real gate still comes first: a call the
plugin was not granted is refused before a fixture is looked at. `check.input` is merged over the input a completion check
is asked with; its workspace stays the one the test made. A fixtures file that does not read fails the run before
anything starts.

`astera plugins dev --path . --yes` installs the folder, then installs it again each time it changes, with the
permissions you approved; an open panel of the plugin shows the new page by itself. It does not install a folder with
problems. When the folder asks for something new (a permission, a capability, another trust level), it asks in its own
terminal, showing what changed, and installs on `y` with the new permissions granted; anything else, or no console to
ask in, leaves it not installed while it keeps watching. It will not start over an install of the same id it did not
make, but takes over a folder install from the folder it watches, and the app shows its install as in development.
However dev ends (Ctrl+C, a closed terminal, a killed process), the install goes and the plugin's settings and secrets
stay for the next `dev`: dev holds its install by a connection to the Host, which removes it when that connection goes.
Installing the plugin any other way starts it with none, and `astera plugins remove --id` deletes what was kept. Or, by hand, edit, install again, read the log:

```sh
astera plugins install --path . --yes
astera plugins logs --id <id>
astera plugins doctor --id <id>
```

Installing the same plugin again replaces its copy, asks for your approval again (`--yes` gives it), and starts the
new copy. `plugins doctor` checks what could keep it from running: the manifest, whether this Astera runs it, the
entry file, native addons, its settings, and how it last ran. It exits 1 when anything would.

Start from [the sample](../examples/plugins/webhook-notifier), an event plugin that posts Astera's events to a
webhook: plain JavaScript with no dependency, typed against the SDK by JSDoc comments, with tests that run it in
Astera's plugin runtime.

## Troubleshooting

`astera plugins list` gives each plugin's status, and the reason when there is one.

**`incompatible`.** This Astera will not run it, and the reason says why: a Plugin API it does not speak, a
`minAsteraVersion` newer than this Astera, an `engines.astera` range this Astera is outside of, or a capability it
does not run yet. Update Astera, or take the capability out of the manifest.

**`ready`.** A restricted UI plugin ([Plugin API 2](#plugin-api-2)) that is enabled with what it needs granted. It has
no program to run.

**`stopped`, needs settings.** A required setting has no value. Set it with `astera plugins configure`.

**`failed`.** It kept crashing ([Lifecycle](#lifecycle)). `astera plugins logs` shows why: the `[launcher]`
and `[error]` lines, and the `[host]` lines saying how it ended. Fix it (its code, or its settings with
`astera plugins configure`), then run `astera plugins enable --id <id>`: configuring it alone does not start it again.
Installing it again starts it too.

**`<command> needs the <permission> permission, which plugin <id> was not granted` in its log.** That is the Host's
answer to a call the plugin made, refused with `PERMISSION_DENIED`: the person who installed it did not grant that
permission. Install it again and grant it.

**The install stops on a link, pnpm or `.store`, or on a dependency not in `node_modules`.** See
[From a folder](#from-a-folder).

**An npm install fails.** The answer carries npm's last lines, with registry tokens taken out. When Astera could not
fetch an npm of its own (a company network, a firewall or a proxy may block registry.npmjs.org), the answer says so:
install Node.js, or install from a folder. [The `astera` command](cli.md#plugins) has the details.

**A child process starts Astera** (on macOS or Linux). It was started from `process.execPath` without
`ELECTRON_RUN_AS_NODE=1` ([The Node a plugin runs on](#the-node-a-plugin-runs-on)).

## Plugin API 2

Astera reads Plugin API 2 manifests (`"apiVersion": "2"`), which carry what
[ADR-008](../knowledge/decisions/ADR-008-plugin-ui-runs-in-a-sandboxed-guest.md) decided for plugin UI:

- `astera.entry` becomes optional, and `astera.ui` names the `.html` page the plugin's panels show: a relative path
  with `/` between folders, and no `..`, `%`, `\`, `?`, `#` or URL.
- `astera.contributes.panels` lists panels, `{ "id", "title" }`, and `astera.contributes.commands` lists commands,
  `{ "id", "title", "panel" }`, each opening one of the panels. An id is lower-case letters, digits and `. _ -`, up to
  64; a title is up to 64 characters. At most 20 panels and 50 commands.
- `astera.contributes.sidebar`, `astera.contributes.statusBar` and `astera.contributes.themes` add
  [sidebar views](#sidebar-views), [status bar items](#status-bar-items) and [themes](#themes), and
  `astera.contributes.agents` adds [agents](#agents).
- Four permissions are for the UI: `commands.register` and `panels.register`, which commands, panels, sidebar views and
  status bar items need; `themes.register`, which themes need; and `workspace.read`. Agents need `agents.register`.
- `engines.astera`, at the top of package.json as npm's own field, is a range of comparators such as
  `">=1.7.0 <2.0.0"` that this Astera must satisfy.

A plugin with an `astera.entry`, or one that declares agents, is trusted code, as every API 1 plugin is. A plugin with a
`ui` and no entry is
**restricted UI**: it starts no program, declares no capabilities or settings, and asks only for the UI permissions. A
plugin with neither, only themes, is **declarative**: it runs no code and shows no page, and asks only for
`themes.register`. Astera lists either as `ready` once it is enabled with what it needs granted, and its install prompt
says what it is instead of the trusted code warning.

### Panels

A contributed command is listed in the app's command palette, after Astera's own actions and named by its plugin, while
the plugin is enabled and ready. Running it opens its panel as a tab in the workbench, or brings that tab forward when it
is already open; the tab comes back after a restart, loaded when it is selected, unless the plugin was removed or no
longer contributes the panel.

The panel's page runs in a sandboxed guest of its own, never in Astera's window, with a session of its own that keeps
nothing after the app quits:

- It loads only files inside the plugin's folder, from `astera-plugin://<plugin>/`. Its Content-Security-Policy allows
  its own scripts, styles, images and fonts, inline styles, and `data:` images and fonts; an inline `<script>`, an
  inline handler such as `onclick`, a frame, and every request to the network are refused.
- It has no Node, opens no window, navigates nowhere outside its own pages, downloads nothing, and gets no permission
  (camera, notifications, devices and the rest).
- `window.astera.context()` answers `{ plugin, panel, view, tab, project, lang }`, with `project` (`{ root, name }`) only
  when the plugin has `workspace.read` and a project was open when the panel opened, `lang` the app's language (`en`,
  `ko`, `ja` or `es` today; fall back to English for any other, or when it is missing), `view` where the page is drawn
  (`sidebar` or `tab`) and `tab` what a tab the panel opened itself is for ([below](#a-panels-own-tabs)). The bridge's
  other methods are the panel broker's, below; it answers at most 20 times a second.
- Astera hands the page the theme the person picked: before its first paint it sets CSS variables such as
  `--astera-bg`, `--astera-text` and `--astera-accent` on the page's `:root` (the whole list is
  [`PANEL_THEME_VARIABLES`](plugin-api.md#panel_theme_variables)), and sets them again when the person picks another
  theme, then sends `window` an `astera:themechange` event for a page that draws with script. The theme's own faces
  (Geist, IBM Plex and the rest) load in the page as in the app. Draw only from the variables, each with a fallback
  (`var(--astera-bg, #0a0a0a)`), and the page looks like the app in every theme, plugin themes too. Every Astera theme
  is dark: declare `color-scheme: dark`, as the sample does, so controls the page leaves to the browser stay dark; the
  page's scrollbars are the app's own, drawn from the variables, unless the page styles them itself. Astera keeps two names in every panel page: the path `/__astera__/` on the page's own address, where it
  serves its faces (a file the plugin ships under that folder is never served), and the
  `<style id="astera-theme">` that holds the variables.

Turning the plugin off, removing it or installing it again closes its open panels, from the app at once and from the CLI
within a few seconds; each tab then asks again by itself, so a plugin installed again shows its new page and one turned
off or removed says so. Removing the plugin, from the app or the CLI, also clears what its pages stored, so it starts
with nothing when installed again; turning it off or updating it keeps that. A page that crashes is not opened again by itself: its tab says it stopped and offers to open
it. [Hello panel](../examples/plugins/hello-panel) is a plugin with one panel to start from.

#### A panel's own tabs

The sidebar is at most 520 pixels wide: enough to pick a table, a container or a test, too narrow to read its rows, its
log or its picture. So let the person pick in the sidebar's view and open what they picked in a workbench tab, with
`window.astera.panels.open` (SDK 0.5, whose [reference](plugin-api.md#supported-versions) names the Astera it needs):

```js
const { view, tab } = await window.astera.context()
if (view === 'sidebar') {
  drawList((row) => window.astera.panels.open({ key: `row:${row.id}`, title: row.name, hint: row.group, data: { id: row.id } }))
} else if (tab) {
  drawRow(tab.data.id)
} else {
  // The panel's own tab, opened by its command, and an older Astera, which gives no view: the list and the row side by side
  drawBoth()
}
```

- The tab loads the same page, as another guest: `tab` in its `context()` is how it knows what to draw. A `key` already
  open comes forward instead of opening twice, and its page hears of it through `panels.onOpen`, so one tab can also follow
  what is picked: such a tab keeps the new thing with `panels.update`. Each key press or click opens one tab.
- `data` (JSON, at most 16 KiB) is kept with the tab across restarts: say what to load, not the loaded thing. After a
  restart the tab waits for the person to load it, as every plugin tab does.
- `panels.update` renames the tab its page is in and changes its `data`, so a tab can keep what the person typed. Naming an
  open tab again never writes over it, one still waiting to be loaded included.
- `panels.open({ file: handle })` opens a file picked in this panel in a tab of its own; the tab gets it through
  `files.onOpen`.
- The views of one plugin are pages of one origin: a `BroadcastChannel` tells the others that something they show changed.

Every plugin's view in the sidebar has a button in its title row that opens the panel's own tab.

#### The panel broker

A panel reaches the network, files, secrets, a lasting store and its plugin's own Host code only through
`window.astera`, which Astera answers; its clipboard write (below) is there too. Astera decides which plugin a call is
from by the panel that sent it, never by
what the call says, and checks each call: the permission the person granted, and, for a method marked below, a key press
or click in that panel within the last 5 seconds. A file the person picks or names in Astera's window counts as one from
the moment they answer. A refused call rejects with an error whose message starts with a
code, such as `NO_GESTURE: ...` or `NOT_GRANTED: ...`, and is recorded in the audit.

The plugin SDK types `window.astera` for a panel's page from `@astera-app/plugin-sdk/panel`: add
`/// <reference types="@astera-app/plugin-sdk/panel" />` to the page's code (with `moduleResolution` `NodeNext` or
`bundler`), and every method below has its arguments and answer typed. The same entry gives `PANEL_METHODS`,
`PANEL_THEME_VARIABLES` and `PANEL_ERROR_CODES`, every code a call can be refused with, each explained in
[the API reference](plugin-api.md#panel_error_codes). `secrets.list()`, `secrets.request()` and
`secrets.delete()` each answer `{ secrets }`.

Three permissions open it, each needing `astera.ui`: `network.request` (requests to the addresses the person allows,
and the secrets entered for them), `files.read` (files the person picks or opens in the panel) and `files.write` (saving
those, and new files the person names). The manifest may add:

- `astera.network.origins`: at most 20 `{ "origin": "https://api.example.com", "access": "read" | "send" }`, the addresses
  the plugin always needs. An origin is `https://` or `http://`, a host and an optional port, with no path. Each is a
  choice in the install prompt beside the permissions, and needs `network.request`.
- `fileTypes` on a panel (`astera.contributes.panels`): at most 20 extensions, lower case and without a dot, such as
  `["mmd", "md"]`. The file tree's menu and a file tab's menu then offer "Open in" that panel for those files; it needs
  `files.read`.

| Method | Needs | Key press or click |
|---|---|---|
| `net.request({ method, url, headers?, body?, timeoutMs?, id? })` answers `{ status, headers, body, bodyEncoding, ms, truncated?, redirectedTo? }` | `network.request` | yes |
| `net.cancel(id)` | `network.request` | no |
| `secrets.list()` answers `{ secrets }`, each secret's name and origins | `network.request` | no |
| `secrets.request(name, label, { origins })` | `network.request` | yes |
| `secrets.delete(name)` | `network.request` | yes |
| `files.pick({ extensions? })` answers `{ handle, name }` or null | `files.read` | yes |
| `files.read(handle)` answers `{ text, revision }` | `files.read` | no |
| `files.create({ suggestedName, extensions? })` answers `{ handle, name }` or null | `files.write` | yes |
| `files.save(handle, text, { revision })` answers `{ revision }` | `files.write` | yes |
| `files.onOpen(listener)` | `files.read` | no |
| `storage.get(key)`, `storage.set(key, value)`, `storage.delete(key)`, `storage.keys()` | nothing | no |
| `host.send(message)` answers the plugin's reply | Host code | no |
| `host.onMessage(listener)` | Host code | no |
| `clipboard.writeText(text)` answers null | nothing | yes |
| `agentCalls()` answers `{ calls }`, what agents asked of the plugin's tools in this project ([agent tools](#agent-tools)) | nothing | no |
| `jobs.fromSource(itemId)` answers `{ opened: true }`: Astera's window for making a Job from that item of the plugin's job source opens in this project, and the person makes the Job there or not | the `job-source` capability | yes |
| `panels.open({ key, title, hint?, data? })`, `panels.open({ file })` or `panels.open()` answers `{ opened: true }`: one of [the panel's own tabs](#a-panels-own-tabs) | nothing | yes |
| `panels.update({ title?, hint?, data? })`, in such a tab | nothing | no |
| `panels.onOpen(listener)`, in such a tab | nothing | no |

- **Clipboard.** `clipboard.writeText` takes a call of at most 10 MiB as JSON (its `{ text }`, where a tab, a newline or
  a quote counts twice) and puts the text on the clipboard, only right after the person's click or key press in the
  panel. It is the route Astera checks and audits: the audit records the size of each write, never its text. The
  browser's own copy also works in a panel as in any page, unrecorded: the person's Ctrl+C on selected text, and a
  page's `copy` event during it or during `document.execCommand('copy')` in a click. Nothing reads the clipboard: a
  panel takes pasted text through the page's own `paste` event.
- **Network.** The first request to an origin the plugin may not reach yet asks the person: allow reading (GET and
  HEAD), allow sending too, or refuse. Nothing about that origin is looked up before the person allows it. An allowed
  answer is kept for the plugin; a click on Refuse holds until Astera starts again, and a prompt closed without an
  answer asks again next time. A plugin has one prompt or picker open at a time: another call needing one meanwhile is
  refused `BUSY`. The Host resolves the address itself and connects to the address it checked. Link-local and cloud
  metadata addresses are never reached; a name that turns out to be this computer or the local network is asked about
  again, and reached only once allowed as such. Redirects are
  followed by Astera, at most 5, each to an origin the plugin holds; one that leaves them stops with `redirectedTo`. TLS
  is always verified. There are no cookies of Astera's own: a `Cookie` or `Authorization` header the panel sets is sent
  as it is. A request body is text, at most 10 MiB; a response past 20 MiB is cut off with `truncated`; a request waits
  30 seconds, or `timeoutMs` up to 120; at most 6 run at once for a plugin. The audit records each request's method,
  origin, status, size and time, never its path, query or body.
- **Secrets.** `secrets.request` shows a prompt with a password field and the origins the secret may go to, each one the
  plugin already holds. A request names it as `{{secret:<name>}}` in a header value, a query value or the body, or, for
  Basic auth, as `{{basic:<name>:<user>}}` in a header value (the user percent-encoded and not secret, holding no
  colon, sent as `base64(user:secret)`); Astera puts the value in just before sending, and only to an origin it was
  bound to, and never follows a redirect to another origin while carrying one. Such a request sets no `Range`,
  `If-Range` or `Accept-Charset` header and asks for its answer unencoded; a compressed answer is unpacked before the
  secret is looked for. The panel never reads a value: every secret of the plugin, and the `user:secret` pair a request
  sent, is replaced with `[redacted]` in what comes back: as it is; as a JSON string or a URL writes it, in any mix of
  escapes (`\u` escapes in either case, `\/` and the other short escapes, percent-encoding in either case, `+` for a
  space); and base64 or base64url, with or without padding, escaped the same ways, including the part of a secret's
  base64 that stays the same after something else (a stored Basic pair given back to a later request). An answer cut at
  20 MiB loses the last bytes that could hold the start of one. A value echoed back another way (split, hashed, cut
  down) is not found: keep a secret for addresses you trust with it.
- **Files.** A file comes as a handle, never a path, for a file in the project the panel was opened in. `files.read`
  answers UTF-8 text, at most 5 MiB, and its `revision`. `files.save` needs the revision the panel last read or saved
  (`CONFLICT` otherwise). A file open in an editor tab with unsaved changes is refused; one open with none takes the text
  as one edit, which the editor's undo reverts. `files.create` asks the person for a folder and a name inside the
  project; its first save takes `revision: null`.
- **Storage.** JSON values by key, keys of at most 128 characters, at most 5 MiB a plugin, kept across restarts and
  removed with the plugin.
- **Host code.** For a plugin with a host entry: `host.send` reaches its `onPanelMessage(message, { panel }, ctx)`, whose
  answer is the reply, and its `ctx.panels.post(message, { panel? })` reaches the panels listening with
  `host.onMessage`. JSON, at most 64 KiB each way and 20 a second.

What the panels were allowed is shown, and can be taken back, in Settings › Plugins › Access, and with
`astera plugins grants`.

### Sidebar views

`astera.contributes.sidebar` lists `{ "id", "title", "panel", "icon" }`: each shows one of the plugin's panels in the
sidebar. At most 2 a plugin, and they need `panels.register`. Each gets a button on the left rail, after How It Works,
with its title and plugin as the tooltip. `icon`, optional, names one of Astera's own icons for the button: activity, bell, book, box, braces, bug, chart, cloud, code, container, cpu, database, file-code, file-text, flask, git-branch, git-merge, globe, image, kanban, key, layers, list-checks, lock, network, package, palette, radar, send, server, shield, shield-check, table, test-tube, ticket, webhook, workflow. Astera
draws it like the rail's other icons; a plugin's own art is never drawn. No name, or one this Astera does not know,
draws the puzzle and still installs, so a plugin may name an icon a newer Astera adds (`validate` warns,
`SIDEBAR_ICON_UNKNOWN`). None of them reads as one of the rail's own buttons. Pressing the button shows the panel in the
sidebar, and pressing it again folds the sidebar, as the rail's other views do.

Settings, Plugins, Left rail chooses which sidebar views have a button on the rail and in what order: drag a row, or
press the up and down arrow keys on its grip. The buttons on the rail can be dragged too. A plugin installed later shows
at the end. The rail draws as many as fit the window; the rest, and the ones not chosen, open from its More plugins
button, which carries a dot while one of them waits for an answer and also opens Settings, Plugins, Left rail.

The view is the same sandboxed guest as the panel's tab, with the same page and rules; `window.astera.context()` says
`view: 'sidebar'` there. A file opened with "Open in" goes to the panel's tab, never to this view. Its
choice is remembered with the window's layout; while the plugin is off, removed or not ready the sidebar shows the
session list, and the view comes back when the plugin does.

### Status bar items

`astera.contributes.statusBar` lists `{ "id", "text", "command" }`: a text in the status bar that runs one of the
plugin's contributed commands, which opens its panel. The text is up to 24 characters, with no control, invisible or
direction-changing character. At most 2 a plugin, and they need `commands.register`. The bar shows them after the
session count, in plugin id order, at most 6 in all, while the plugin can open its panel. A plugin with Host code can
change the text while it runs with `ctx.statusBar.set(id, text)` (a count, say), under the same rules; an empty text
shows the manifest's again. The first change shows at once, then at most one a second per item, and what it set goes
when its process ends (a stop, a crash or a restart) until it sets it again.

### Themes

`astera.contributes.themes` lists `{ "id", "title", "base", "colors" }`: a colour theme over one of Astera's own
(`vega`, `orion`, `umbra`, `aurora`, `antares`, `quasar` or `sirius`). At most 4 a plugin, and they need
`themes.register`, which needs no `ui`. A theme is picked in Settings, Appearance, under Plugin themes, named with
its plugin.

`colors` sets any of `bg`, `rail`, `panel`, `elevated`, `surfaceHover`, `termBg`, `line`, `lineSoft`, `text`,
`textDim`, `textFaint`, `railIcon`, `accent`, `accentInk`, `statusBg`, `statusInk` and `mdLink`, each a `#rrggbb`
colour; the rest are the base's. Nothing else reaches the app: no `url()`, no variable, no font or corner, no CSS.
Astera refuses a theme, at install and again before it applies it, when:

- a surface it sets (`bg`, `rail`, `panel`, `elevated`, `surfaceHover`, `termBg`) is brighter than #303236, since the
  colours every theme shares (file icons, git, warnings) are made for dark surfaces;
- its colours read under the floors Astera's own themes keep: text on bg 7:1, text on panel 4.5:1, text on elevated
  4.5:1, text-dim on elevated 4.5:1, text-faint on elevated 3:1, rail-icon on rail 4.5:1, accent on bg 3:1, accent-ink
  on accent 4.5:1, status-ink on status-bg 4.5:1, md-link on bg 4.5:1, text-dim on bg 3:1, text-dim on panel 3:1.

Turning the plugin off or removing it shows the default theme and keeps the choice, so turning it on again brings the
theme back. [Dusk theme](../examples/plugins/dusk-theme) is a themes-only plugin to start from.

## Agents

A plugin can add an agent that Astera starts itself, as it starts Claude or Codex: in a chat over the Agent Client
Protocol (ACP), in a terminal, or both. The agent is listed in Settings, Agents with its icon and the plugin it comes
from; you add it and give it accounts there, and it starts from New Session, works a Task or reviews one as any agent
Astera knows. The plugin itself starts nothing: it declares the agent in `astera.contributes.agents` (Plugin API 2), and
Astera runs the program the declaration names, as you, when a session opens. So a plugin that declares an agent is
trusted code, with or without an `entry`. An ACP agent only you will use needs no plugin: add it in Settings, Agents, and
give a Task `--external-agent` ([jobs.md](jobs.md)).

Declaring agents needs the `agents.register` permission and `engines.astera` of `">=1.5.12"`, which leaves out every
Astera before the first that runs them; Plugin API 1 cannot declare one. At most 4 agents to a plugin, and no two on one
program. [Mock Agent](../examples/plugins/mock-agent) declares one on a program of its own, in a chat and a terminal,
with accounts; [Echo adapter](../examples/plugins/echo-adapter) is a whole agent in a script, which needs nothing
installed. `astera plugins init <name> --template agent` starts the first kind and `--template adapter` the second.

```json
{
  "name": "@acme/mock-agents",
  "version": "1.0.0",
  "license": "MIT",
  "engines": { "astera": ">=1.5.12" },
  "astera": {
    "apiVersion": "2",
    "permissions": ["agents.register"],
    "contributes": {
      "agents": [
        {
          "id": "mock",
          "name": "Mock Agent",
          "publisher": "Acme",
          "icon": { "viewBox": "0 0 24 24", "d": "M4 6h16v2H4zM4 11h10v2H4zM4 16h16v2H4z" },
          "command": "mock-agent",
          "version": { "args": ["--version"], "min": "1.2.0" },
          "install": { "docs": "https://example.com/mock-agent", "command": { "win32": "npm install -g mock-agent" } },
          "roles": ["interactive", "worker", "reviewer"],
          "acp": { "args": ["acp"], "openMs": 120000, "cancelMs": 10000, "closeGraceMs": 2000 },
          "terminal": { "args": [], "prompt": { "args": ["--prompt", "{prompt}"] }, "resume": { "args": ["--resume", "{id}"] }, "status": "osc7501" },
          "account": {
            "homeEnv": "MOCK_HOME",
            "pcDir": ".mock",
            "secretFiles": ["auth.json"],
            "clearEnv": ["MOCK_API_KEY"],
            "signIn": { "in": "terminal", "args": ["login"] },
            "signedIn": { "files": ["auth.json"] }
          }
        }
      ]
    }
  }
}
```

- `id`: the agent's id in the plugin, lower-case letters, digits and `. _ -`. Astera knows the agent as
  `<plugin id>:<id>`, which `astera agents list` shows and an agent you add keeps.
- `name` and `publisher`: up to 40 characters each, shown as written, beside the plugin's name. `name` may not be a
  built-in agent's name or Astera's, however it is spaced or cased (`Claude`, `GitHub Copilot`): a person picks an
  account by its agent's name.
- `icon`: one SVG path drawn in the text's colour, its `viewBox` four numbers and its `d` up to 4,000 characters of path
  commands and numbers. Without one, Astera draws its own agent mark.
- `command` or `script`, one of the two: a program found on PATH, or its absolute path, with no shell syntax; or a
  `.js`, `.mjs` or `.cjs` file in the plugin (every path in a declaration is written with `/`, never `\`), which Astera
  runs from the installed copy with its own Node
  (`ELECTRON_RUN_AS_NODE`, [The Node a plugin runs on](#the-node-a-plugin-runs-on)). `validate` and an install refuse a
  script that is not a file in the plugin (`SCRIPT_MISSING`). A program Astera has built in, or one another installed
  plugin already adds, is refused, by its name or, run through `npx` and the like, by its package.
- `version`: for a command, the arguments that print its version (up to 8) and the oldest it works with (`min`); an older
  one is refused when a session starts, saying so.
- `install`: what someone without the program reads: a `docs` address (https) and a `command` for each of `win32`,
  `darwin` and `linux`, up to 300 characters. Astera shows them and never runs them.
- `roles`: what you claim it can be, from `interactive`, `worker`, `reviewer` and `coordinator`. Astera gives each only
  where a side can hold it: a chat side works a Task and reviews (Astera answers its permission requests, and a reviewer
  may not write); a terminal side is a terminal tab, and coordinates only with `status` `osc7501`.
- `acp`: the chat side. Its `args` follow the program (up to 32, each up to 1,000 characters). `openMs` is how long a
  new session may take to open, 10 to 600 seconds; `cancelMs` how long a cancel waits for the turn to end, 1 to 60
  seconds; `closeGraceMs` how long it may take to end by itself once a chat closes, 0 to 4 seconds; `signIn` up to 8
  phrases it says when nobody is signed in.
- `terminal`: the terminal side. Its `args` follow the program, and a session's first message reaches it by
  `prompt.args`, which hold `{prompt}` once, or `prompt.typed.after`, the text it shows once its input takes typing
  (with `status` `osc7501`). `sessionId` and `resume` hold `{id}` once: the conversation Astera names for a new session,
  and the one a resume goes back into. `ask` and `skip` are the arguments of a session that asks before it runs things
  and of one that runs without permission checks; a session it has no arguments for is refused when it starts. `status`
  is `osc7501` when the program reports working and waiting, else `none`; `ready` is what it shows once it takes
  typing.
- `account`: where it keeps its sign in, so that each Astera account is a folder of its own. `homeEnv` is the variable
  that names its folder (upper case, and not Astera's, the system's or a built-in agent's); `pcDir` this computer's own
  folder, from your home folder; `secretFiles` and `secretDirs` what a sandboxed session may not read in it (up to 16
  each); `clearEnv` variables it would read before its folder, removed for an account; `signIn` how an account signs in,
  in its first session (`{ "in": "session", "hint": "..." }`) or with a command in a terminal
  (`{ "in": "terminal", "args": ["login"] }`); `signedIn` the files whose presence means it is signed in. Account
  folders are under `~/.astera-agent-accounts`, one for each plugin and agent. Without `account`, the agent uses this
  computer's own sign in.

**What you approve.** An install shows each line Astera will run for each agent: what its chat runs, what its terminal
runs and with which arguments, and where its accounts keep their sign in. An agent you add keeps only its name: every
start reads the installed declaration. An update that adds an agent or changes a line one runs is asked about again:
`--yes` refuses it (name what to grant with `--grant`), and auto-update waits for you.

**While it runs.** A declared agent is a process like any agent's: one that exits, never answers, or floods its output
fails its session with the reason, and everything it started ends with it; the Host and the other agents go on. Usage,
account rolling and model profiles are not offered for it. `astera plugins test` asks each agent what a chat asks, one
check a step ([cli.md](cli.md)).

**Turning it off, updating, removing.** While a chat or terminal of its agents is open, turning the plugin off, updating
it and removing it wait: the Host refuses with `PLUGIN_AGENT_IN_USE`, naming the sessions, and the app asks whether to end
them first; `--end-sessions` ends them from the CLI. An agent's work on a Task is never ended for it: that waits until it
is done. Once the plugin is off or gone, its agents leave every list, and what you added stays in Settings, Agents,
marked as from a plugin that is not installed; a start is refused with `PLUGIN_AGENT_UNAVAILABLE` and the reason until
the plugin is back or you remove it. Safe Mode puts every declared agent to sleep and ends its sessions, and a
revocation by the catalog does the same for that plugin's. Going back to an earlier version brings back that version's
agents. An agent a later Astera builds in is put to sleep with the reason, to be added from Settings instead.

## Catalog

A catalog lists plugins at exact versions in a signed index, and Astera installs from it only the bytes the index
names. Astera ships with the official catalog: its address and root keys are built in, so Settings, Plugins, Catalog
lists it with no setup; the tab names the catalog and has Refresh, says when its index is past its date or could not be
read, and says it is reading while it reads. To use a catalog you trust instead, set it with `astera plugins catalog-configure --url <index>
--key <id=publicKey>` (an https address, or the path of an index.json on this computer), or with the form under "Use my
own catalog instead" in Settings, Plugins, Advanced; `astera plugins catalog-configure --clear` goes back to the official catalog.
[The registry guide](plugin-registry.md) says how a catalog is laid out, signed, reviewed and revoked.

- The index is fetched with its signature and taken only if a key Astera trusts signed its exact bytes: for the
  official catalog, a catalog key its root-signed key list names; for your own, one of the keys you set. Astera keeps
  the last one it verified: an older index, or another index of the same number, is refused, and a network failure
  keeps the copy it had and says so. An index past its expiry is shown and installs nothing. An entry that needs a
  newer Astera is counted, listed with why under All in Settings, and not offered.
- `astera plugins catalog [--refresh]` lists each plugin with the newest version this Astera runs and the one installed.
  `astera plugins catalog-install --id <id> [--version <v>]` reads the catalog first when it has no verified index yet
  (one just set, say), then downloads that version (https, or a path beside a local index; at most the size the index
  names and never over 50 MiB), checks its sha256 and size, checks that the package is the one listed (the same id,
  version and trust level, asking for no more permissions than the index lists), then shows it for your approval as any
  install does. A failed download or install keeps the installed version. An update asking for a permission it was not
  granted asks you again.
- A version the catalog revokes is never offered; one installed from the catalog that is set is turned off when a
  verified index names it, cannot be turned on, and is not deleted. A plugin updates by itself only when you let it
  (see [Updates and going back](#updates-and-going-back)).
- The Host checks the catalog by itself. When it starts, before any plugin starts, it reads the last index it verified
  (no network, expired or not) and turns off what that index revokes. Then, and every 6 hours while it runs, it fetches
  the catalog again, as long as a plugin is installed: with none, it contacts nobody. Only installs from the catalog
  that is set are turned off and offered its versions; an install from another catalog or publisher, npm, a folder or a
  package file whose version that index revokes is only warned of it. Astera keeps one verified index, the configured
  catalog's, so while a catalog of your own is set, installs from the official catalog are not checked against the
  official index. Each plugin's row says when a newer compatible version exists, and for a revoked one which newer
  version to install instead; installing it turns the plugin on again when the catalog was what turned it off, while
  one you had turned off yourself stays off. Only a verified index turns a plugin off, and a catalog that cannot be read turns nothing off:
  the last good index stays, and the catalog's answer says why the check failed. `astera plugins catalog-configure --auto-check off` (or the switch in
  Settings, Plugins, Advanced) stops the checks after the start's offline one, and the catalog then says that
  revocations are not checked automatically; `--auto-check on` checks at once.
- An entry the catalog no longer maintains (`deprecated`) carries a "Not maintained" badge and its reason on its card,
  is listed after the others, and has a button that finds the plugin replacing it, even one that needs a newer
  Astera. An install from that catalog shows the badge and the reason on its row in Settings and lights the Settings
  dot, `plugins list` and `get` say it, and `plugins catalog-install` names it before you approve. Nothing is turned
  off: it still installs and runs.
- Catalog installs are told apart from folder, npm and package-file installs, which stay as they were.
- A version that names `platforms` runs only there: Astera never offers or installs another platform's version, and
  refuses one named by `--version`, saying where it runs.
- An entry may name `docsUrl`, its documentation (an https address), and up to 6 `screenshots`, each a PNG or WebP file
  of at most 1 MiB beside the index with its sha256 and alt text (at most 200 characters). Screenshots are shown on
  astera.run, not in the app. A value Astera cannot read is left out of the entry rather than refusing the index;
  `astera plugins registry-validate` names each problem.
- Settings, Plugins, Catalog finds a plugin by its name, id, publisher, description or tags, and narrows the list by
  category, source (Official or Community), trust level, and what it shows: Runs on this Astera, the default, lists
  what this Astera can install or has installed, and All adds each entry that needs a newer Astera or another platform,
  with why and no install. The official plugins come first, then the others, then those no longer maintained, 10 to a
  page. Every card is one size: its name, its badges, the notices it has a line each and its description cut to what
  fits, and hovering a cut line shows all of it. Pressing a card anywhere but its Install opens the plugin in a dialog
  that says it all, from its icon and name down; on the keyboard, Tab reaches a card's name and Enter opens it, and
  Escape closes it. A card draws the plugin's own rail
  icon once installed, before that the `icon` its entry names, else the puzzle. When the Host holds no verified index yet, or one past its date, the tab reads the
  catalog once as it opens, as Refresh does. An official catalog with no plugins yet says so, once its index was read. Each plugin's
  dialog keeps its details in tabs under its description and Install, and leaves out a tab with nothing in it: Overview
  (its publisher, license, id, and its source, report and documentation addresses, each with a button that copies it),
  Permissions (what its newest version asks for, the ones an update newly asks for marked), Verification (the signed
  index it was verified in and when, the package's sha256 with a copy button, the Astera versions and platforms its
  newest version runs on, the Plugin API it speaks), and Changelog (every version, newest first, the latest marked: the
  platforms it names, a revoked one marked with why, and why this Astera cannot use one, as it needs a newer Astera or is
  for another platform). The arrow keys move between the tabs. A card with no version this Astera runs says why its
  newest cannot be used.
- While a plugin installs, its card and its row say what the install is doing: downloading (how much of how much,
  when the size is known), installing dependencies, copying, then placing it. A new install from a folder, npm or a
  package file, which has no row yet, shows under the install buttons, and so does one the CLI started. Cancel stops
  it, as does `astera plugins cancel --id <id>`, and `astera plugins progress` lists what is being installed. Once the
  plugin is being placed it can no longer be cancelled; until then a cancel leaves the installed version as it was, and
  the install says it is cancelling until it has stopped. A cancelled auto-update waits on that version until a newer
  one is listed, the plugin is updated by hand, or auto-update is turned off and on again. An agent may read the
  progress, but only a person can cancel.
- A download (the index, its signature, the key list, a package) follows a redirect only to the host it started from,
  or to `github.com`, `objects.githubusercontent.com`, `release-assets.githubusercontent.com` and `astera.run`, where
  GitHub serves release files and Astera has its site; never to `localhost` or a loopback or private address.

## Updates and going back

Installing another version of an installed plugin, newer or older, from any source, is an update.

- An update's approval says what changes: each permission and network address the new version newly asks for (or a
  read address it now wants to send to), what it no longer asks for, and a trust level or publisher that changes. In
  the app nothing new is checked: a new permission or address starts unchecked, and one you withheld before stays
  unchecked; a higher trust level or another publisher is asked about on its own first. In the CLI, `--yes` on an update
  grants only what was granted before and is still asked for, and is refused when the update asks for anything new or
  changes the trust level or publisher; name what to grant with `--grant`. A first install's `--yes` grants what the
  plugin asks for, as before.

- Before an update replaces the installed copy, Astera backs up the plugin's data: its setting values, its panel
  storage, and which addresses each panel secret may be sent to. Never the secrets themselves, so no second copy of a
  token is written, and never its place in the event log. The backup goes in `<profile>/plugins/backups/<plugin>/`,
  one folder per backup. The three newest are kept for each plugin; `astera plugins get --id <id>` lists them. A
  reinstall of the same version and an install by `astera plugins dev` take none. A backup that cannot be written
  refuses the update, and the installed version keeps running. Removing a plugin deletes its backups with the rest of
  its data.
- An update that fails its health check and is rolled back keeps the data as it is now: settings entered since the
  update are not lost, and the backup taken before it stays.
- Going back to an older version can restore the data backed up from that version. The newer version may have changed
  its settings or panel storage in ways the older one does not read, so going back asks: in the app, the restore choice
  is checked by default and says when that backup was taken; in the CLI, `--restore-data` restores it and
  `--keep-data` keeps today's data, and one of the two is needed. Restoring replaces the settings and panel data changed
  since that backup; secrets stay as they are, and today's data is backed up first. A restore never lets a panel secret go to an address it may not go to now:
  each secret keeps only the addresses both the backup and today allow. With no backup from that version,
  today's data stays and the older version may not read it. If the older version then fails its health check, the
  rollback puts the newer version back with the data it had.
- `astera plugins rollback --id <id>` goes back to the newest older version the catalog offers that this Astera runs
  and that is not revoked (`--version` names another), for a plugin installed from the catalog that is set; Settings,
  Plugins, Catalog offers the same. A plugin installed from npm, a folder or a package file goes back the way it was
  installed, by naming the older version or its files. Known limit: the catalog gives a plugin one trust level, so a
  version from before the publisher changed its trust level cannot be installed from it.
- A plugin installed from the catalog that is set can update by itself: `astera plugins auto-update --id <id> --on`, or
  Turn on auto-update in its More menu in Settings, Plugins. After each of the Host's own checks of the catalog, it installs the newest
  compatible version that is not revoked, as an update you approved would: backed up first, checked once it starts,
  and rolled back if the check fails. It does so only when nothing about the plugin's access changes: the same
  publisher, the same trust level, no new permission and no new or wider network address, judged from the index and
  then from the package itself. Otherwise it waits, and the plugin's row says why: what is new, a setting the new
  version needs that has no default, the automatic check being off, a version that failed its check before, or an
  install that failed (tried again when the Host restarts; a download that failed is tried at the next check). A plugin
  you turned off is not updated; one the catalog turned off for a revocation is updated and turned on. Going back from
  a version while auto-update is on skips that version: the row says it is skipped, and auto-update waits for a newer
  one; updating by hand ends the skip. Turning it on for a plugin that runs code (trusted) is your standing yes to new
  code from the same publisher that asks for nothing new, and Astera says so first. No desktop notification is sent;
  the row says what auto-update installed, and Settings gets its dot.
- Plugins do not depend on each other: an update, or going back, changes one plugin (and the npm packages inside its own
  folder) and never changes another plugin.

## Removing a plugin

Removing a plugin (`astera plugins remove --id <id>`, or Remove in Settings, Plugins) stops it and deletes its copy.
Its setting values, its panel storage and its backups are kept, so installing it again from the same place (the same
folder, npm, a package file, or the same catalog and publisher) picks them up. What it was given is taken back: its
secrets are deleted (setting secrets, the secrets it kept, the ones its panels were given), with which addresses each
panel secret could go to, its network address grants and its place in the event log; its log goes too. A token you gave
it may still work at its service: revoke it there. The removal says what was kept, where, how to delete it, and which
secrets were deleted.

- `--delete-data` (or "Also delete its settings and data" in the dialog, off by default) deletes everything, backups
  included; nothing comes back on the next install.
- Installing the same id from another place deletes what was kept first, and its approval says so: another package
  under the same name never finds a removed plugin's data. The install's answer says whether it used or deleted kept
  data, and data with no note (a removal stopped half way) is deleted by any install of the id.
- `astera plugins list` and Settings, Plugins, Advanced list the kept data of removed plugins; `astera plugins remove --id <id>`
  for an id that is not installed, or Delete in Settings, deletes it.
- A plugin `astera plugins dev` installed keeps its settings and secrets for the next dev of the same folder when dev
  ends; an ordinary install from that folder takes the settings but not those secrets.

When a plugin keeps the Host from starting, or the app does not open, recover with no Host: `astera plugins disable
--id <id>` (or `--all`) turns it off and `astera plugins remove --id <id>` removes it, both edited in the profile and
read by the Host when it starts. `astera plugins safe-mode --on` works the same way.

## Safe Mode

`astera plugins safe-mode --on` stops every plugin, and none starts or draws anything in the app (no panel, sidebar
view, status item or theme) until `astera plugins safe-mode --off`, which starts the enabled ones again. It is kept in
the profile, so a Host that starts with it on starts none, and it can be set with no Host running, for when the app
does not open. Settings, Plugins, Advanced has the same switch. `astera plugins disable --all` turns every plugin off instead.

The Host turns Safe Mode on by itself when it stopped 3 times within 10 minutes while starting plugins. Only a start
that runs a plugin process counts, until its plugins have run for a minute with the Host up or until the Host leaves on
its own (`astera host stop`, the idle exit), so an ordinary stop never counts; a Host ended by force within that minute
(a shutdown, the app ending a Host that does not answer) does. It records why, and `astera plugins list`, `astera plugins doctor` and the
Safe Mode banner in Settings, Plugins say so; the app sends one desktop notification (Settings, Notifications turns it
off). Turn off or remove the plugin at fault (with no Host if need be, above), then `astera plugins safe-mode --off`, which
also forgets the starts it counted.

## Compatibility and support

A plugin names the Plugin API it is written for (`apiVersion`, 1 or 2) and, for API 2, the Astera versions it runs on
(`engines.astera`). Astera keeps running every Plugin API it has shipped: an API 1 plugin runs unchanged. A change that
would break a plugin comes as a new Plugin API, with the old one kept and its removal announced in the release notes
at least one minor release ahead. The SDK packages follow semantic versioning on their own, apart from the app's
version. [The migration guide](plugin-migration.md) says what each step asks of an existing plugin.

## Not yet

- The `github` and `how-it-works` commands for plugins, which their permissions are already named for.
- A folder for each plugin's own data.
- Further extension points, deferred until there is demand for each and the means to maintain it, each in a release of
  its own: custom editors (a file type or URI opened in an isolated view, with open, save, dirty and undo), debug
  adapters (DAP launch and attach, breakpoints, stepping, variables), workflow triggers (a signed, idempotent outside
  event that makes an approved Job), lifecycle hooks (before and after steps that cannot bypass a required approval or
  check), and a remote editor inside a Remote Runtime's file permissions.
