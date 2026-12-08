---
name: astera-plugin-authoring
description: Make or change an Astera plugin, with the guide and the SDK reference of the Astera installed here. Use whenever you work on a package.json with an astera field, run an `astera plugins` command, or write a plugin's panel page, Host code, completion check, job source, notification or event handler, or theme. Not for Claude Code plugins.
---

<!-- managed by Astera: the app owns this file. Local edits are overwritten on the next launch.
     Removing this marker makes the app treat the file as user-owned and stop updating it. -->

# Writing an Astera plugin (discovery stub)

The full guide comes from the CLI, beside the executable, so it matches the Astera installed here.

1. Read the guide first. This is also the tool check: if the command is not found, this session was not started by
   Astera. Say so. A plugin folder with the SDK installed (0.3.1 or later) still has the reference, at
   `node_modules/@astera-app/plugin-sdk/dist/plugin-api.md`: read that instead of guessing.
   ```
   astera plugins guide
   ```
2. Before writing code against the plugin SDK, read its reference: every export, member, panel method and error code,
   with its limits. Use no name it does not list.
   ```
   astera plugins guide --api
   ```

Installing, enabling and trying a plugin in Astera are the person's: those commands are refused in an agent session.
