# Mock Agent

A plugin that adds an agent on a program of its own (Plugin API 2): `package.json` is the whole plugin. It declares
**Mock Agent**, which a chat starts as `mock-agent acp` and a terminal as `mock-agent`, with each Astera account in a
folder of its own named by `MOCK_AGENT_HOME`. There is no `mock-agent` program: the manifest shows each part of a
declaration, and [the plugin guide](../../../docs/plugins.md#agents) says what each one does.

## Install it

From a clone of the Astera repository, with the Astera app running:

```sh
astera plugins validate --path examples/plugins/mock-agent
astera plugins install --path examples/plugins/mock-agent
```

The install shows each line Astera would run for the agent and where its accounts keep their sign in. Approve it with
`--yes`, or in the app under Settings, Plugins, Install from a folder.

## Use it

Settings, Agents lists **Mock Agent** from the plugin, as not found: nothing named `mock-agent` is on PATH. With a
program of that name that speaks ACP, a chat starts with it; Add account gives it a folder of its own, and the account
signs in with `mock-agent login` in a terminal.

## Change it

Put your program's name in `command`, the arguments each side needs in `acp` and `terminal`, and the variable your
program reads its folder from in `account.homeEnv`. `astera plugins test --path .` then looks for the program, reads its
version, and asks its chat what a chat asks.
