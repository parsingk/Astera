# Echo adapter

A plugin that adds an agent (Plugin API 2): **Echo**, which says back what it is told, one word at a time. Its program
is a script in the plugin, `dist/echo.mjs`, which speaks the Agent Client Protocol (ACP) on its standard input and
output; Astera runs it with its own Node, so nothing needs to be installed. [The plugin guide](../../../docs/plugins.md#agents)
says what an agent may declare.

## Install it

From a clone of the Astera repository, with the Astera app running:

```sh
astera plugins validate --path examples/plugins/echo-adapter
astera plugins test --path examples/plugins/echo-adapter
astera plugins install --path examples/plugins/echo-adapter
```

`test` asks the agent what a chat asks (initialize, a new session, a prompt, a cancel) and says how each went. `install`
shows what the plugin adds and the line Astera will run for it, as trusted code. Approve it with `--yes`, or in the app
under Settings, Plugins, Install from a folder.

## Use it

Open Settings, Agents: **Echo** is listed from the plugin. Add it, then start a chat with it from New Session. Whatever
you write comes back; a long message can be stopped half way, and the turn ends cancelled.

Removing the plugin while a chat with Echo is open asks first: wait, or end the chat. Echo stays in Settings, Agents,
marked as from a plugin that is not installed, until you remove it there or install the plugin again.

## Change it

`answer()` in `dist/echo.mjs` is where a prompt is answered. Put your program's answer there, sending each piece as a
`session/update` and ending with the prompt's answer, and the rest stays as it is.
