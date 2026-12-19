# Changelog

`@astera-app/plugin-sdk` is versioned apart from the Astera app. [docs/plugins.md](https://github.com/parsingk/Astera/blob/main/docs/plugins.md)
is the guide.

## 0.5.0

- `window.astera.panels.open`: what the person picked in a panel opens as a workbench tab of the same panel, under a key,
  with a title, a hint and a small JSON value that comes back after a restart; or a picked file in a tab of its own
  (`{ file: handle }`); or the panel's own tab. One tab for each key press or click, no permission (Astera 1.5.12).
- `window.astera.panels.update` renames the tab a page is in and changes its data; `window.astera.panels.onOpen` tells it
  that it was asked for again while open. The new refusal code is `NOT_A_TAB`.
- `context()` says where the page is drawn (`view`: `sidebar` or `tab`) and, in a tab it opened, what for (`tab`), so one
  page can be a list in the sidebar and its result in a tab. An older Astera gives neither: draw everything there.
- `manifest.schema.json` lists `contributes.agents`: up to four agents Astera starts itself, over ACP, in a terminal or
  both, each with its program (`command` on PATH, or a `script` in the plugin that Astera's Node runs) and, if it keeps a
  sign-in, its `account` folder. It needs the new `agents.register` permission and `engines.astera` of `>=1.5.12`; a
  plugin that declares agents is trusted code (Astera 1.5.12).

## 0.4.1

- `manifest.schema.json` lists `contributes.sidebar[].icon`: one of Astera's own icons for a sidebar view's rail button
  (Astera 1.5.8), which its panel tabs and its catalog card wear too. A name Astera does not draw still installs and shows
  the puzzle; `astera plugins validate` warns about it.

## 0.4.0

- `{{basic:<name>:<user>}}` in a request's header value: Basic auth built from a panel secret and a plain user name
  (percent-encoded), sent as `base64(user:secret)`, both forms redacted from what comes back.
- `PANEL_THEME_VARIABLES`: the CSS variables Astera sets on a panel page, from the theme the person picked, before the
  page's first paint and again when they pick another (`window` then gets an `astera:themechange` event). A panel draws
  from them to look like the app in every theme; write each with a fallback. The same style gives the page the app's
  scrollbars, which a rule of the page's own overrides.
- `window.astera.clipboard.writeText(text)`: writes text to the clipboard right after the person's click or key press in
  the panel; the call, `{ text }` as JSON, is at most 10 MiB. No permission; nothing reads the clipboard.
- `ctx.storage`: the plugin's own store in Host code, the one its panels reach with `window.astera.storage`.
- `AgentToolProvider`, `defineAgentToolProvider`, `AgentToolCall` and `AgentToolResult`: the `agent-tool` capability, tools
  agents call through Astera (`astera.agentTools`), answered by `callTool`; a change tool asks the person in the plugin's
  panel and refuses itself at `AgentToolCall.approveBy`, when Astera's approval ends.
- `window.astera.agentCalls()` and `PanelAgentCall`: a panel reads what agents asked of its plugin in its project, newest
  first, as Astera recorded each call.
- `ctx.net`, `PluginNet` and `PluginNetOrigin`: Host code granted `network.request` reaches the network through Astera's
  broker, as its panels do, with the panel secrets filled in by Astera and never handed to the plugin; `origins` keeps a
  request and its redirects to a list of origins; `ctx.net.origins()` and `ctx.net.secrets()` list what the plugin holds.
- `window.astera.jobs.fromSource(itemId)`: a job source plugin's panel opens Astera's own window for making a Job from one
  of its items, in the panel's project, after the person's click; the person makes the Job there. New refusal code
  `NOT_A_SOURCE`.
- `JobSourceItem.key`: the name a person knows an item by (`ENG-123`, `group/web#12`), at most 100 characters; Astera's
  window lists the item by it instead of its opaque `id`.
- `ctx.statusBar.set(id, text)`: Host code changes the text of one of its own status bar items (at most 24 characters,
  one line; an empty text shows the manifest's again), shown at once and then at most once a second per item.

Needs Astera 1.5.7 for all of them; on an older Astera the variables are missing (the fallbacks draw), the clipboard and
`agentCalls` calls are refused, `window.astera.jobs` is missing, `ctx.storage`, `ctx.net` and `ctx.statusBar` are absent and
an `agent-tool` plugin does not install. Give such a plugin
`astera.minAsteraVersion` 1.5.7, so the catalog says why.

## 0.3.2

- `PanelContext.lang`: the app's language (`en`, `ko`, `ja` or `es` today), so a panel can show its own text in it. An
  Astera that does not send it leaves it out: fall back to English then, and for a language the panel has no text for.
- `NOT_UTF8` in `PANEL_ERROR_CODES`: `files.read` always refused a file that is not UTF-8 text with it; the list missed it.

Additive only: it needs the same Astera as 0.3.0.

## 0.3.1

- `@astera-app/plugin-sdk/manifest.schema.json`, a JSON Schema of a plugin's `package.json`, for an editor: point
  VS Code's `json.schemas` at `./node_modules/@astera-app/plugin-sdk/manifest.schema.json` for `package.json`.
  `astera plugins validate` stays the authority, and checks rules a schema cannot hold.
- `dist/plugin-api.md`, the API reference of this SDK: every export, member, panel method and error code.

No API change: it needs the same Astera as 0.3.0.

## 0.3.0

- `PLUGIN_API_VERSION` is `'2'`: Plugin API 2, panels and the other contributions of `astera.contributes`. A plugin
  written for API 1 is typed the same.
- `ctx.panels`, whose `post(message, { panel? })` sends a message to the plugin's open panels, and `onPanelMessage`,
  called as `onPanelMessage(message, { panel }, ctx)`, which answers what a panel sends with `window.astera.host.send`.
- `@astera-app/plugin-sdk/panel`, a second entry point for a panel's page: `AsteraPanelBridge`, the type of
  `window.astera` (declared on `Window` once the page references the entry), with each method's arguments and answer;
  `PANEL_METHODS`; and `PANEL_ERROR_CODES` with `PanelErrorCode`, every code a call can be refused with. A refused call
  rejects with `CODE: sentence`. `secrets.list()` answers `{ secrets }`, as `secrets.request()` and
  `secrets.delete()` do.
- Completion checks can answer `pending` (not ready yet: Astera asks again, with `previous`, within 30 minutes from
  its first ask; `retryAfterSeconds` says when, `state` is handed back) and `unknown` (the check ran but cannot tell
  whether this work passes: a person chooses). A result computed elsewhere names its commit as `revision`; a `passed`
  or `failed` for another commit than `workspace.head`, or for a folder holding changes in no commit, counts as
  `unknown`. `workspace.head` is now the folder's commit when Astera asked, read at each ask.

All of it needs an Astera newer than 1.5.6, from the release that ships the panel broker and these completion checks.
An older Astera answers no panel broker call and reads `pending` and `unknown` as an answer of the wrong shape, but it
ignores `revision`: a `passed` for another commit passes there. A check that sends `revision` sets
`astera.minAsteraVersion` to that release, so an older Astera does not run it and its check goes to a person as one that
could not be made.

## 0.2.0

- `onEvent` on a plugin: the `event` capability, which hands the plugin each of Astera's events in order, from where
  it left off, and tries an event again when the handler throws.
- `defineNotificationProvider` and its `send`: the `notification` capability, which hands the plugin each thing worth
  telling a person (a question, a session waiting, a failed or finished Run, a usage limit), worded by Astera in the
  person's language. `NOTIFICATION_KINDS` lists the kinds, for a provider's setting of the ones it leaves out.
- `defineJobSourceProvider` and its `listItems`, `getItem` and `buildJobContext`, with the types they answer
  (`JobSourceItem`, `JobSourcePage`, `JobSourceItemDetail`, `JobSourceContext`): the `job-source` capability, from
  which a person, the `astera sources` commands and MCP clients pick a ticket to make a Job from. The Job is named by
  the first line of the context's `objective`, so a provider starts it with the item's title.
- `defineCompletionCheckProvider` and its `runCheck`, with the types it is asked with and answers
  (`CompletionCheckInput`, `CompletionCheckResult`, `CompletionCheckDiagnostic`): the `completion-check` capability,
  which a Task names among its checks as `plugin:<id>`. Its `failed` goes to the Task's repair loop with its findings
  (Astera keeps the first 20; a check that found more sends 20 and its own `diagnosticsTotal`); its `error` is asked
  once more, then put to a person.
- In a handler (`onEvent`, `send`, `listItems`, `getItem`, `buildJobContext`, `runCheck`), `ctx.signal` is that call's:
  it also aborts when Astera stops waiting for the call, so a handler can stop the work it started.

All five need Astera 1.4.14 or later. The plugin SDK needs `@astera-app/client` 0.2.0 or later, whose events include the
session events.

## 0.1.0

The first release on npm: `definePlugin` and the types of the plugin context, for Plugin API 1, which Astera 1.4.12
and later run. `ctx.astera` is typed by `@astera-app/client`, which npm installs beside it.
