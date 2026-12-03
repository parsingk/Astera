# @astera-app/plugin-sdk

Write [Astera](https://github.com/parsingk/Astera) plugins.

The guide, with a quick start and a sample plugin: [docs/plugins.md](https://github.com/parsingk/Astera/blob/main/docs/plugins.md).
Every export, member and error code: [docs/plugin-api.md](https://github.com/parsingk/Astera/blob/main/docs/plugin-api.md),
which this package carries as `dist/plugin-api.md`. It also carries `manifest.schema.json`, a JSON Schema of a plugin's
`package.json` for an editor
([how to use it](https://github.com/parsingk/Astera/blob/main/docs/plugins.md#the-manifest)).

```bash
npm install @astera-app/plugin-sdk
```

npm installs `@astera-app/client` beside it, whose types `ctx.astera` has. The example below imports `definePlugin`
when the plugin runs, so the package is a dependency; a plugin that imports only its types keeps it in
`devDependencies`, as [the guide](https://github.com/parsingk/Astera/blob/main/docs/plugins.md#typescript-and-bundling)
shows.

```ts
import { definePlugin } from '@astera-app/plugin-sdk'

export default definePlugin({
  async activate(ctx) {
    const { items } = await ctx.astera.projects.list()
    ctx.log.info(`${items.length} projects`)
  }
})
```

A plugin is a folder with a `package.json` whose `astera` field names its entry file, the Plugin API it is written for
(`"1"`, or `"2"` for panels and the other contributions) and the permissions it asks for. `ctx.astera` is a client from `@astera-app/client`, answered within the
permissions the person granted. A plugin that names the `event` capability gets each of Astera's events, in order, in
its `onEvent` ([event plugins](https://github.com/parsingk/Astera/blob/main/docs/plugins.md#event-plugins)), and one
that names the `notification` capability gets each notification, worded for a person, in its `send`
([notification plugins](https://github.com/parsingk/Astera/blob/main/docs/plugins.md#notification-plugins)), which
`defineNotificationProvider` types. One that names the `job-source` capability is asked for tickets a Job can be made
from, in its `listItems`, `getItem` and `buildJobContext`
([job source plugins](https://github.com/parsingk/Astera/blob/main/docs/plugins.md#job-source-plugins)), which
`defineJobSourceProvider` types. One that names the `completion-check` capability is asked whether a Task's work
passes, in its `runCheck`
([completion check plugins](https://github.com/parsingk/Astera/blob/main/docs/plugins.md#completion-check-plugins)),
which `defineCompletionCheckProvider` types.

A panel's page, which runs in Astera apart from the plugin's Host code, reaches the network, files, secrets, a lasting
store and its Host code only through `window.astera`
([the panel broker](https://github.com/parsingk/Astera/blob/main/docs/plugins.md#the-panel-broker)). Its types come
from this package's second entry point; add this line to the page's code (with `moduleResolution` `NodeNext` or
`bundler`):

```ts
/// <reference types="@astera-app/plugin-sdk/panel" />
```

Plugins run trusted code on the person's machine: a plugin can do anything they can, and its permissions limit only
what it asks Astera for.
