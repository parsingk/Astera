# Hello tools

An Astera plugin that offers agents two tools ([agent tools](../../../docs/plugins.md#agent-tools)): `greet` reads the
greeting it keeps, and `set_greeting` changes it, but only after you approve the request in the plugin's panel.

## Install it

From a clone of the Astera repository, with the Astera app running:

```sh
astera plugins install --path examples/plugins/hello-tools
```

That shows what the plugin is: trusted code with a panel, whose tools agents may call, `set_greeting` changing things
each time with your approval. Approve it with `--yes`.

## Use it

An agent in an Astera session lists the tools with the MCP tool `list_plugin_tools` and calls one with
`call_plugin_tool`, or from its shell:

```sh
astera plugins tools
astera plugins call --plugin astera-hello-tools --tool greet
astera plugins call --plugin astera-hello-tools --tool set_greeting --input '{"greeting":"Hi"}'
```

`set_greeting` answers that it waits for your approval, with a call id. Astera shows a notice with **Open**, and a dot on
the plugin's button on the left rail. Approve or Decline in the panel; the agent's next call with the same call id gets
the outcome. A request nobody answers is refused after 10 minutes. The panel's **Agent activity** lists what agents
asked of it in this project.

## Change it

`index.mjs` is the plugin's Host code: `callTool` answers each tool, and a change tool resolves once the person decided.
`ui/` is the panel. The tools and their inputs are declared in `package.json` under `astera.agentTools`.
