# Moving a plugin forward

What an existing plugin and its folder need at each step: Plugin API 1 to 2, each SDK version, and the plugin tools.
Nothing here is required to keep a plugin running: Astera runs every Plugin API it has shipped, and each SDK version
types the plugins of the one before. The guide is [docs/plugins.md](plugins.md); every export is in
[the API reference](plugin-api.md).

## Plugin API 1 to 2

An API 1 plugin (`"apiVersion": "1"`) runs unchanged. It keeps its `entry`, which API 1 requires, and its permissions.
A UI permission in an API 1 manifest is refused by `astera plugins validate`, which says it needs Plugin API 2.

Plugin API 2 (`"apiVersion": "2"`) adds:

- `ui`: the `.html` page the plugin's panels show, relative to its folder. `entry` becomes optional.
- `contributes`: `commands` (each opens a panel), `panels` (with optional `fileTypes`), `sidebar`, `statusBar`,
  `themes` and, from Astera 1.5.12, `agents`.
- The UI permissions: `commands.register`, `panels.register`, `workspace.read`, `themes.register`, for the panel
  broker `network.request`, `files.read` and `files.write`, and `agents.register` for declared agents.
- `network.origins`, the addresses the plugin always needs, granted with the install; and `engines.astera` at the top of
  `package.json`, the range of Astera versions it runs on.
- A trust level read from what the plugin has: with an `entry` or declared agents it is trusted code, as every API 1
  plugin is; with a `ui` and no entry it is restricted UI (it starts no program and asks only for UI permissions); with
  neither, it is themes only (it runs no code and shows no page).

To move a plugin:

1. Set `"apiVersion": "2"`. Keep the `entry` if the plugin has Host code.
2. Add `ui`, `contributes` and the permissions each contribution needs: `panels.register` for panels and sidebar views,
   `commands.register` for commands and status bar items, `themes.register` for themes, `files.read` for a panel's
   `fileTypes`, `network.request` for `network.origins`.
3. Add `engines.astera` if it needs a newer Astera than the oldest one that reads API 2.
4. Run `astera plugins validate --path .` and `astera plugins test --path .`.

What a person sees change: the install prompt names the trust level, and asks again for any permission the plugin did
not have. A restricted UI or themes only plugin's prompt says it starts no program instead of the trusted code warning.
Its commands appear in the command palette, its panels as tabs, its themes in Settings, Appearance, under Plugin themes.

## SDK 0.1 to 0.2

Nothing in an 0.1 plugin changes. 0.2 adds, each needing Astera 1.4.14 or later:

- `onEvent`, for the `event` capability, with the `events.subscribe` permission.
- `defineNotificationProvider` and its `send`, for the `notification` capability, also with `events.subscribe`.
- `defineJobSourceProvider` with `listItems`, `getItem` and `buildJobContext`, for the `job-source` capability.
- `defineCompletionCheckProvider` with `runCheck`, for the `completion-check` capability.
- In a handler, `ctx.signal` is that call's, aborted when Astera stops waiting for it.

The SDK then needs `@astera-app/client` 0.2.0 or later, which npm installs beside it. A plugin using any of these sets
`astera.minAsteraVersion` to `1.4.14`, so an older Astera does not run it.

## SDK 0.2 to 0.3

Nothing in an 0.2 plugin changes. 0.3 needs an Astera newer than 1.5.6 for what it adds:

- `PLUGIN_API_VERSION` is `'2'`. A plugin written for API 1 is typed the same.
- `ctx.panels.post` and `onPanelMessage`, between a plugin's Host code and its panels, and the
  `@astera-app/plugin-sdk/panel` entry, the types of `window.astera` for a panel's page.
- A completion check can answer `pending` (asked again, with `previous`, within 30 minutes) and `unknown` (put to a
  person). A result computed elsewhere names its commit as `revision`; a `passed` or `failed` for another commit than
  `workspace.head` counts as unknown.

An older Astera answers no panel broker call and reads `pending` and `unknown` as an answer of the wrong shape, but it
ignores `revision`, so a `passed` for another commit would pass there. A check that sends `revision` sets
`astera.minAsteraVersion` to the first Astera newer than 1.5.6 (its release notes name it).

## SDK 0.3.0 to 0.3.1

No API change, and the same Astera as 0.3.0. The package now carries:

- `manifest.schema.json`, a JSON Schema of `package.json` for an editor ([how to use it](plugins.md#the-manifest)).
  `astera plugins validate` stays the check that counts.
- `dist/plugin-api.md`, [the API reference](plugin-api.md) of this version.

A folder `astera plugins init` made pins the SDK in its `devDependencies`: change the pin to `0.3.1` to get both.

## SDK 0.3.1 to 0.3.2

Additive only, and the same Astera as 0.3.0: no code change is needed.

- `PanelContext.lang`, the app's language, so a panel can show its own text in it. Fall back to English for a language
  the panel has no text for, and when an Astera that does not send it leaves it out.
- `NOT_UTF8` in `PANEL_ERROR_CODES`. `files.read` always refused a file that is not UTF-8 text with it; the list missed it.

## SDK 0.3.2 to 0.4.0

Additive only: nothing in an 0.3 plugin changes. What it adds needs Astera 1.5.7.

- `PANEL_THEME_VARIABLES`, the CSS variables Astera sets on a panel page from the person's theme, and the
  `astera:themechange` event when they change. Redraw a page from them, each with a fallback, so it looks like the app:
  [the guide](plugins.md#panels) shows how, and the Hello panel sample does it.
- `window.astera.clipboard.writeText(text)`, right after the person's click or key press.

## SDK 0.4 to 0.5.0

Additive only: nothing in an 0.4 plugin changes. What it adds needs Astera 1.5.12.

- `window.astera.panels.open`, `panels.update` and `panels.onOpen`, and `view` and `tab` in `context()`: what the person
  picks in the sidebar's view opens as a tab of the panel ([the guide](plugins.md#a-panels-own-tabs)). A page that uses
  them still runs on an older Astera if it draws the whole panel when `view` is missing, as before, so
  `astera.minAsteraVersion` need not change.

## The plugin tools

What changed in the commands for a plugin folder that already exists:

- **init** names a license in the `package.json` it writes, Apache-2.0 unless `--license MIT` (whose copyright holder is
  `--author`, else git's `user.name`), with the LICENSE file beside it, and pins the SDK this Astera ships beside. An
  older folder adds a `license` and a LICENSE file itself.
- **validate** warns, without refusing, about what an install or the official registry still takes: no license
  (`LICENSE_MISSING`), one Astera does not know (`LICENSE_UNKNOWN`), no LICENSE file (`LICENSE_FILE_MISSING`), and a name
  kept for Astera's own plugins (`NAME_RESERVED`).
- **pack** puts `package-lock.json` in only beside bundled dependencies, and warns `LOCKFILE_MISSING` when there are
  bundled dependencies and no lockfile.
- **test** takes `--fixtures <file>`, the Host's answers and a completion check's input as JSON. It also checks `crash`
  (the plugin's process is ended from outside, and it starts again and answers its first call again) and, for a
  completion check, `stale` (asked about two commits, an answer naming another commit than the one asked about fails;
  skipped without git). A check that reads a result computed elsewhere passes `stale` by sending `revision`.
- **publish** takes `--registry <clone>`, a local clone of a registry repository, and writes `registry.patch` and
  `pull-request.md` beside the package (or in `--out-dir`), never into the clone or the plugin folder.
- **dev**: `astera plugins dev` asks in its terminal when the folder asks for a new permission, capability or trust level
  (`Install with these? [y/N]`). It will not start over an install of the same id it did not make, and takes over a
  folder install from the folder it watches. Its install goes when dev ends, however it ends, and the plugin's settings
  and secrets stay for the next dev of the same id. A person runs it: it is refused inside an agent session.

## Checklist

- [ ] `astera plugins validate --path .` passes, with a license named and a LICENSE file.
- [ ] `apiVersion` is the one the plugin uses; an API 2 plugin asks for the UI permissions its contributions need.
- [ ] A plugin that needs a newer Astera says so: `astera.minAsteraVersion`, or `engines.astera` for API 2.
- [ ] A completion check that reads a result computed elsewhere sends `revision`.
- [ ] `astera plugins test --path .` passes, with `--fixtures` for the Host answers it needs.
- [ ] `astera plugins pack --path .` warns about nothing you have not chosen.
