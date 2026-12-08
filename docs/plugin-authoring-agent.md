# Writing an Astera plugin: instructions for a coding agent

Copy this file into a plugin's repository as `AGENTS.md` (or `CLAUDE.md`) so an agent working there follows Astera's
plugin contract. The full guide is [docs/plugins.md](https://github.com/parsingk/Astera/blob/main/docs/plugins.md);
every export, member and error code of the SDK is in
[the API reference](https://github.com/parsingk/Astera/blob/main/docs/plugin-api.md); the catalog rules are
[docs/plugin-registry.md](https://github.com/parsingk/Astera/blob/main/docs/plugin-registry.md).

Inside a session Astera started, the `astera-plugin-authoring` skill is the source instead: it sends the agent to
`astera plugins guide`, which prints the guide and (with `--api`) the reference of the Astera installed there.

## The contract

- The plugin is an npm package whose `package.json` holds an `astera` field. Plugin API 2 takes an `entry` (a Node
  file Astera starts, trusted code), a `ui` (a page shown in a sandboxed panel, restricted UI), themes only
  (declarative), or a mix. Choose the least: a page or themes need no program.
- Ask only for the permissions the plugin uses. `commands.register`, `panels.register`, `workspace.read`,
  `themes.register`, `network.request`, `files.read` and `files.write` are the UI's; the rest open Host commands for an
  `entry`.
- A page loads only its own files: no inline `<script>`, no `onclick`, no remote address. It reaches the network only
  through `window.astera.net.request`, with `network.request` and the person's consent for each origin, and files,
  secrets and storage only through `window.astera` too. Read where it is with `window.astera.context()`.
- Use only names the SDK declares. Look each one up in
  [the API reference](https://github.com/parsingk/Astera/blob/main/docs/plugin-api.md) or the SDK's `.d.ts` files; a
  method it does not list does not exist.
- A theme sets `#rrggbb` colours over a built-in base and must keep the contrast floors; surfaces stay dark.
- A page draws only from the `--astera-*` variables Astera sets from the person's theme (`PANEL_THEME_VARIABLES` in the
  API reference), each with a fallback, never the browser's own colours; it redraws scripted colours on
  `astera:themechange`. It copies with `window.astera.clipboard.writeText(text)` inside a click handler.

## The loop

1. `astera plugins init <name> --template ui|host|check|source` to start, or edit the folder you have.
2. `astera plugins validate --path .` after every change: it names each problem by its code.
3. `astera plugins test --path .` to run it against a fake Host (or its page and themes checks), with
   `--fixtures <file>` for the Host answers it needs.
4. `astera plugins dev --path . --yes` to install it and install again on each change. A person runs this: dev asks them
   in its terminal when the plugin asks for a new permission, and it is refused inside an agent session.
5. `astera plugins pack --path .` for a package, and `astera plugins publish --path . --artifact-url <url> --publisher
   <name>` for the registry entry; `publish --registry <clone>` also writes the patch and the pull request text beside
   the package. Publishing nothing: serving the package and opening the pull request are a person's.

## Never

- Never ask for a permission "just in case", never read or print a secret setting, never write outside the plugin's
  own data, and never weaken a check to make `validate` or `test` pass.
- Never install or enable a plugin from an agent session (Astera refuses both there on purpose), and never serve a
  package or open a registry pull request on the person's behalf: publishing is theirs.
