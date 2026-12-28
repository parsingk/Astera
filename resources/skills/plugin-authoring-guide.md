# Writing an Astera plugin: the guide for a coding agent

This guide, which `astera plugins guide` prints, is for an agent writing or changing an Astera plugin with a person. It
ships with the Astera installed here, so it matches what that Astera runs. Every name the SDK has, with its signature,
limits and errors, is in the reference: `astera plugins guide --api`. Read it before you write code against the SDK.

A plugin is an npm package: a folder whose `package.json` holds an `astera` field. Astera installs it from the folder,
from npm or from a package file, after the person approves what it asks for.

## Choose the least trust

Pick the first kind that does the job. A plugin may mix them, and each mix asks the person for more trust.

1. **Themes only.** Colour themes over a built-in base, in `astera.contributes.themes`, with `themes.register`. No entry
   and no page: it runs no code, and Astera applies the colours itself.
2. **A page (restricted UI).** An `.html` page in `astera.ui`, shown in panels from `astera.contributes`. No entry: it
   starts no program, and the page reaches the network, files, secrets and storage only through `window.astera`, with
   the person's consent.
3. **Host code (trusted code).** A Node file in `astera.entry` that Astera starts with the person's rights. Only Host
   code serves a capability (`event`, `notification`, `job-source`, `completion-check`, `agent-tool`), takes settings, and calls
   `ctx.astera`. Tell the person a plugin with an entry is trusted code: its permissions limit what it asks Astera for,
   not what it can do.
4. **An agent (trusted code).** An agent Astera starts itself, declared in `astera.contributes.agents` (see Agents
   below). The program it names runs with the person's rights, so this too is trusted code, with or without an entry.

## The manifest

- `name` (the npm name, which is the plugin's id), `version` (semver), `license` (an SPDX id, with a LICENSE file), and
  optional `displayName` and `description`.
- `astera.apiVersion`: `"2"` for a page, contributions, themes or agents; Host code runs under either. Of `init`'s
  templates, the `ui`, `agent` and `adapter` templates write `"2"`, and the `host`, `check`, `source` and `tools`
  templates write `"1"`, which is right for Host code alone: change it to `"2"` when you add a page.
- `astera.entry` and `astera.ui`: relative to the folder, never leaving it.
- `astera.permissions`: only what the plugin uses. `astera.capabilities`: what its Host code serves.
- `astera.settingsSchema`, `astera.network.origins`, `astera.contributes`, `astera.minAsteraVersion` and, at the top,
  `engines.astera`, as the plugin needs them.

The SDK ships a JSON Schema of all of it, `manifest.schema.json`, at
`node_modules/@astera-app/plugin-sdk/manifest.schema.json` once the SDK is installed. `astera plugins validate` is the
check that counts: it holds rules a schema cannot.

## The loop

```sh
astera plugins init my-plugin --template ui
astera plugins validate --path my-plugin
astera plugins test --path my-plugin
astera plugins pack --path my-plugin
astera plugins publish --path my-plugin --artifact-url <url> --publisher <name>
```

1. **Start.** `init` writes a new folder from a template, `./my-plugin` here: `ui` (a panel), `host` (Host code),
   `check` (a completion check), `source` (a job source), `tools` (tools for agents), `agent` (an agent on a program of
   the person's) or `adapter` (an agent in a script). It names Apache-2.0 unless `--license MIT --author <name>`,
   and pins the SDK this Astera ships beside. Every command after it names that folder with `--path`. For a plugin
   folder that already exists, name that folder instead, never a folder that is not the plugin's.
2. **Validate after every change.** `validate` names each problem by its code and the field it is about. Fix the cause;
   its warnings name what an install or the official registry still takes (a license, a LICENSE file).
3. **Test.** `test` runs the plugin against a fake Host: it starts, answers its capability, lives through refused calls,
   starts again after a crash, and stops; each agent it declares is asked what a chat asks. Give settings with
   `--set key=value`, and Host answers and a completion check's input with `--fixtures <file>`. It runs the plugin's
   code on this machine.
4. **Try it in Astera.** Ask the person to run `astera plugins dev --path <folder> --yes` in their own terminal: it
   installs the folder, installs it again on each change, and asks them about any new permission. An agent session
   cannot run it.
5. **Package and publish.** `pack` writes a package beside the folder, with its sha256. `publish` prints the registry
   entry, and with `--registry <clone>` writes `registry.patch` and `pull-request.md` beside the package. Serving the
   package and opening the pull request are the person's.

## Use only what the SDK declares

The SDK has two entry points, and nothing outside them exists:

- `@astera-app/plugin-sdk`, for Host code: `definePlugin`, `defineNotificationProvider`, `defineJobSourceProvider`,
  `defineCompletionCheckProvider` and `defineAgentToolProvider`, and the context every handler gets: `ctx.astera`,
  `ctx.settings`, `ctx.secrets`, `ctx.storage`, `ctx.plugin`, `ctx.permissions`, `ctx.log`, `ctx.panels` and
  `ctx.signal`.
- `@astera-app/plugin-sdk/panel`, for a page: the types of `window.astera`, with `window.astera.context()`,
  `window.astera.net`, `window.astera.secrets`, `window.astera.files`, `window.astera.storage`, `window.astera.host` and
  `window.astera.agentCalls()`.

Look every member up in `astera plugins guide --api` (or, in a folder with the SDK installed,
`node_modules/@astera-app/plugin-sdk/dist/plugin-api.md` and the package's `.d.ts` files). When what the person wants
needs a method the reference does not list, it does not exist: say so, and do not guess a name.

## Agents

A plugin can add an agent that Astera starts itself, in a chat over ACP, in a terminal, or both. The plugin starts
nothing: it declares the agent in `contributes.agents`, and Astera runs the program the declaration names when a
session opens. The person then adds the agent in Settings, Agents, with its accounts.

- It needs Plugin API 2, the `agents.register` permission and `engines.astera` of `">=1.5.12"`, which leaves out every
  Astera before the first that runs agents. At most 4 agents to a plugin, and no two on one program.
- `init`'s `agent` template declares an agent on a program the person installs (`command`, found on PATH), with a
  `version` rule; its `adapter` template writes a whole ACP agent in a script (`script`) that Astera's Node runs from
  the installed copy, which needs nothing installed.
- A program Astera has built in, or one another installed plugin adds, is refused at install, by its name or, through
  `npx` and the like, by its package. Never declare one of Astera's own agents again through an adapter, and never
  give an agent a built-in agent's name or Astera's (`Claude`, `Codex`), which is refused however it is spaced or cased.
- Give an `account` block only for a program that keeps its sign in in a folder a variable names; without one, the
  agent uses the computer's own sign in.
- `astera plugins test --path <folder>` asks each agent, as a chat would: initialize, a new session, one prompt, a cancel
  and the close, each its own check. An agent on a program that is not on PATH fails its first check, and nothing of it
  starts. Fix what a failed check names before the person installs it.
- Every field, its limits, what an install shows the person and what happens to open sessions on an update or a
  removal are in the guide's Agents section (docs/plugins.md#agents).

## Permissions, secrets and the panel broker

- **Permissions.** Each `ctx.astera` method needs one Host command permission (the reference lists which), granted
  only to a plugin with an entry. The UI permissions are `commands.register`, `panels.register`, `workspace.read`,
  `themes.register`, `agents.register`, `network.request`, `files.read` and `files.write`. `event` and `notification` need
  `events.subscribe`. Ask for each permission the plugin uses and no other.
- **Secrets in Host code.** Keep them in `ctx.secrets`, or as a setting marked `secret` in `astera.settingsSchema`, which
  the person sets themselves. Never print one or put it in the log.
- **The panel broker.** A page has no network, Node or file system of its own. `window.astera.net.request` needs
  `network.request` and a key press or click in the panel, and the person allows each new origin; list the origins the
  plugin always needs in `astera.network.origins`. A page asks the person for a secret with
  `window.astera.secrets.request`, names it in a request as `{{secret:<name>}}`, and never reads its value. Files come
  as handles the person picked or opened. `window.astera.storage` keeps lasting state.
  `window.astera.clipboard.writeText(text)` puts text on the clipboard, called inside the click handler of the person's
  click; nothing reads the clipboard.
- **A page's code.** Its own script files only: no inline `<script>`, no `onclick`, nothing loaded from an address.
- **A page's look.** Astera sets `--astera-*` CSS variables from the person's theme on the page's `:root` before its
  first paint (`PANEL_THEME_VARIABLES` in the API reference) and again when the theme changes, then fires
  `astera:themechange` on `window`. Draw only from them, each with a fallback (`var(--astera-bg, #0a0a0a)`), never the
  browser's own colours or controls, so the page looks like the app in every theme; redraw scripted colours on the
  event.

## Never

- Never install, enable, disable, remove or configure a plugin, run `astera plugins dev`, or change the catalog or Safe
  Mode from an agent session: Astera refuses those there on purpose, and they are the person's.
- Never ask for a permission just in case, and never weaken a check to make `validate` or `test` pass.
- Never print, log or send a secret value, and never write outside the plugin's own data. Its installed copy is not
  that: Astera replaces it on every install, so nothing written there lasts (`astera plugins guide --api`, "Not in the
  SDK").
- Never call a name the reference does not list.
