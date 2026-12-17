# HTTP API Client

An official Astera plugin: compose HTTP requests, send them through Astera's network broker, and read the answers,
with environments, secrets the panel never sees, a history and collections kept apart per project, a masked snapshot of
one request you can hand to an agent, and tools agents call to send requests to the addresses you allow for them.

## What it does

- Composes a request: method (GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS), URL, query parameters, headers (each can
  be turned off), a JSON or text body, and a timeout from 1 to 120 seconds (30 by default). **Send**, or Ctrl+Enter in
  the URL or the body; **Cancel** while it runs.
- Shows the answer: status, time, size, headers and the body. JSON is pretty-printed, other text is shown as text, HTML
  is shown as its source and never rendered, and a binary body as its size. An error status such as 500 is an answer,
  shown as one.
- Asks before a POST, PUT, PATCH or DELETE ("Send POST to https://api.example.com?"), unless you ticked "Don't ask
  again for this origin" for this panel's session.
- Environments: named sets of `{{name}}` variables (spaces inside the braces allowed), filled in by the panel when you
  send. A name it does not know, or braces holding neither a variable nor a secret, is refused and named.
- Secrets: `{{secret:name}}`, filled in by Astera, never by the panel (see How secrets work).
- History: the last 50 requests of this project. Click one to open it again. A value that was masked when it was kept
  comes back as `••••`: the panel says so and will not send it until you type it again.
- Collections: named, ordered requests. Add a request from its tab (**Add to a collection**), open, rename, reorder, remove one, delete the
  collection; export it to a JSON file in the project and import one back.
- **Copy** puts the last answer's body on the clipboard as it came (not as shown, pretty-printed), right after your
  click. A binary body, a body Astera cut at 20 MiB and a body larger than the clipboard takes at once (10 MiB) are not
  copied: the panel says so and points to the snapshot.
- **Save as snapshot** writes the last request and its answer, masked, as a Markdown file you name in the project.
  That is how an agent gets it: nothing is sent anywhere by itself.
- **Where things open**: the sidebar holds the environments, the history, the collections, the secrets and what agents
  ask. **New request**, a request in the history and one in a collection each open in a tab of their own, with the answer
  below. A tab keeps its request over a restart (masked as the history is, a body past about 15 KB left out and said) and
  sends nothing until you press Send. It sends with the environment chosen in the sidebar, which it names. The whole panel
  side by side opens as a tab from the command "Open HTTP client" or the button on the sidebar's title row. Each page shows
  what another changed. On an Astera older than 1.5.12 the sidebar draws it all.
- Agents: an AI agent working in the project can send GET and HEAD to an address you allowed for agents, with your
  secrets filled in by Astera, and ask you to send any other request on a card in the panel
  ([What agents can do](#what-agents-can-do)).
- Speaks English, Korean, Japanese and Spanish, following Astera's language.

## What it does not do

- It keeps no cookies. Astera's broker has no cookie jar, so a `Set-Cookie` answer is shown (masked in history and
  snapshots) and never sent back by itself. Add a `Cookie` header yourself when you need one.
- It has no client certificates and no proxy settings. The broker refuses `Proxy-*` headers.
- TLS is always checked. A self-signed or otherwise untrusted certificate is refused, and there is no way to skip the
  check.
- It uploads no files: a body is JSON or text you type, and there is no multipart form.
- It reads and writes no Postman, Insomnia or OpenAPI files. Its collections have their own JSON format
  (`astera-http-collection`, version 1).
- It sends nothing by itself. Every request from the panel is a click of yours, a snapshot goes only into the file you
  name, and an agent's request goes only to an address you allowed for agents: a GET or HEAD at once, any other method
  once you press Send on its card.

## What it asks for, and why

| Permission | Why |
|---|---|
| `panels.register` | its panel, as a tab and in the sidebar |
| `commands.register` | the command "Open HTTP client" |
| `network.request` | to send the requests you compose, through Astera's broker, which asks you about each new address; and, from its Host code, agents' requests to the addresses you allowed for them, through the same broker |
| `workspace.read` | to know which project the panel was opened in, so each project keeps its own history, collections and environments |
| `files.read` | to read a collection file you pick on **Import** |
| `files.write` | to write a new file on **Export** and **Save as snapshot**; each is a click of yours |

It also offers agents tools (the `agent-tool` capability): installing it shows them, and that one of them, `send`,
changes things.

## Trust level

Trusted code: the plugin has Host code (`index.mjs` and `lib/`), which Astera runs as a program of its own, as it runs
Database Explorer and Docker Explorer, so an update from a version without it asks with Astera's trusted code warning.
That code answers agents' tools and reaches the network only through Astera's broker, with the addresses you granted the
plugin and the secrets Astera keeps for it, whose values it never gets. The panel is still a web page in Astera's
sandbox: it starts no program and has no network of its own, every request it sends goes through the broker, which
checks it and asks you before the first request to each address, and its page may not run inline script or load
anything from outside itself.

## How Astera checks each request

- The first request to an address (scheme, host and port) asks you whether this plugin may reach it. Your computer
  (localhost) and your local network need that question's own consent. A POST, PUT, PATCH, DELETE or OPTIONS needs
  "send" access, asked for once per address.
- A redirect is followed, at most 5 times, only to an address this plugin may already reach and only when the request
  carries no secret; `Authorization` and `Cookie` are dropped on a redirect to another address. Otherwise the request
  stops at the redirect, and the panel says where it led.
- Whatever the broker refuses is shown with its reason, in the panel's language.

## How secrets work

- Write `{{secret:name}}` in a header, a query parameter or the body (Astera refuses one in the URL's path). The panel
  sends the reference as written;
  Astera fills in the value, only for the addresses the secret is bound to, and the panel never sees it.
- The first send to an address is what lets a secret be bound to it. A request naming a secret not yet set for its
  address says so and offers to set it; Astera's own prompt takes the value, then you send again. Setting a secret for
  one more address keeps the addresses it was bound to.
- An answer that echoes a secret back shows `[redacted]` in its place.
- The panel lists its secrets with their addresses; **Delete** removes one, and a request naming it asks again.
- A variable in an environment whose name looks like a secret's (`api_token`, `password` and the like) is refused, and
  the panel tells you to keep it as `{{secret:api_token}}` instead.

## What agents can do

- **You choose the addresses.** The panel's **AI agents** section lists every address the plugin may reach, each with an
  **Allow AI agents** switch, off by default. An allowance keeps the grant it was given under: when Settings removes the
  address and it is granted again, or it may now reach this computer or the local network when it could not, the
  allowance switches off and the panel says so. An agent never sees or changes the switch, and cannot reach an address
  the plugin does not hold yet: send it a request from the panel first.
- **Four tools**, through Astera's `list_plugin_tools` and `call_plugin_tool`, or `astera plugins tools` and
  `astera plugins call` in the session's shell: `origins` (the allowed addresses, their access and the names of the
  secrets bound to each), `saved` (this project's saved requests that land on an allowed address, and its environments'
  and variables' names, not their values), `get` (a GET or HEAD, composed by the agent or a saved one, answered within
  25 seconds) and `send` (a POST, PUT, PATCH, DELETE or OPTIONS, which waits for you). The values of the variables a
  request uses come back in the request as sent (masked by name only), and a refusal can name an address built from one.
- **Anything but GET and HEAD waits for you.** It shows on a card at the top of the panel with the exact request as it
  will go (its URL as the broker reads it, secrets as references, a character that reads as nothing shown by its code):
  **Send** sends it, **Decline** refuses it, and after 10 minutes it is refused. While one waits, Astera shows a notice
  and a dot on the plugin's rail button. A request whose address was switched off, or whose grant changed, while it
  waited is not sent; one the broker would refuse (an address the plugin may only read, a secret not bound to it, a
  header Astera sets itself) is refused before it reaches a card.
- **Secrets stay Astera's.** Astera fills `{{secret:name}}` into an agent's request for an address the secret is bound
  to. In a request the agent composes, a secret may stand only in a header value; a saved request you wrote keeps its
  references where you put them. The agent never gets a value: an answer that echoes one shows `[redacted]`, whether as
  it is, URL-encoded, JSON-escaped (with `\/` or `\u` escapes) or base64. An endpoint that hands a value back changed
  another way (split, hashed, cut down) can still reveal it, so allow an address only when you trust what it echoes.
- **What agents read goes to their model provider.** The request as sent and the answer are masked as history is
  (credentials by name), a text body is cut at 40,000 characters and a binary body is given as its size. An agent's GET
  follows redirects only within the allowed addresses, and a request you sent for it only within its own address.
- **A record.** Agents' requests are not kept in history; the **Agent activity** section lists what agents asked of the
  plugin in this project, as Astera recorded each call. A sandboxed agent session cannot call the tools, as the sandbox
  keeps it off the network.

## What is masked

Before a request is kept in history or a collection, exported, or saved as a snapshot: `Authorization`, `Cookie`,
`Set-Cookie`, `X-Api-Key`, and any header, query parameter, form field (`name=value&…`) or `"name": value` field whose
name contains `token`, `secret`, `password`, `key` or `auth`, become `••••`, in a body of any kind and an answer of any
content type, as does such a value in the query of a redirect's `Location`. A `{{secret:…}}` reference stays as
written, and so does a leading `Basic`, `Bearer`, `Digest` or `Token` word. Everything else in a body is kept as
written, numbers included. Masking goes by name: a credential under another name (`sig`, a token in the URL's path)
is not masked, so keep credentials as secrets. Environment values are kept as typed. The panel's own view of the
answer is not masked, apart from secrets Astera redacts.

## Limits

- Astera's broker: a request body up to 10 MiB, an answer body up to 20 MiB (a larger one is cut, and the panel says
  so), a timeout up to 120 seconds, at most 6 requests at once.
- History keeps the 50 newest requests of each project. An entry over 60,000 characters (as stored) is kept without its
  request body, and says so; past that, only its method and URL.
- A collection over 60,000 characters (as stored) cannot be kept in the panel: export it to a file instead.
- A snapshot keeps up to 64 KiB of each body and says how many bytes it left out.
- The panel's storage holds up to 5 MiB for every project together. When it is full, this project's oldest history
  entries go, as many as a new one needs; when all of them together would not make room (other projects hold the
  space), none go and the panel says the request was not kept.

## Data it keeps

History, collections and environments, in the panel's own storage in this Astera profile, apart per project (by the
project the panel was opened in; a panel opened with no project keeps its own set). Secrets are kept by Astera, not in
the panel's storage. The addresses allowed for agents are kept in the plugin's storage too, for the whole plugin rather
than per project, as the grants and secrets they go with. Removing the plugin keeps its data, as Astera keeps every
plugin's data for an install from the same place; removing it with its data (Settings › Plugins, or
`astera plugins remove --id @astera-app/http-client --delete-data`) deletes it, its secrets included.

## What was verified, and against what

- The panel's logic (composing a request, variables and secret references, masking, history and collections in
  storage, export and import, the answer view, snapshots, its text in four languages) is tested in Node with the app's
  own test suite (`test/`).
- What only the app shows was checked by hand on 2026-12-04 in a development build of Astera (1.5.6, from its
  development branch), installed from the plugin's package as a person installs it, against a local test server on
  this computer (HTTP, and HTTPS with a self-signed certificate). No outside service was used. Checked: the tab and the
  sidebar in Korean; Astera's question for this computer and for a new address; a GET with pretty JSON; a POST asked
  first, and not again once "Don't ask again" was ticked; a secret set through Astera's prompt, sent for real and shown
  as `[redacted]`; a typed `X-Api-Key` and the secret's value found in no file on disk (history, an exported
  collection, a snapshot); HTML shown as text, a binary body as its size, a 25 MiB answer cut at 20 MiB, a redirect to
  another address stopped, a 500 shown as an answer; Cancel and a timeout; the self-signed certificate refused; an
  environment variable, an unknown one and a secret-like one; history kept apart in two projects; collections made,
  renamed, reordered, exported, imported back, and a broken file refused; the tab and the sidebar changing one project
  without losing each other's changes; Clear on a full history; deleting a secret; an update keeping history; and
  removal with its data leaving nothing behind.
- Not exercised against the test server: the broker sending no cookie back, which follows from its having no cookie
  jar; and the 10 MiB request and 120 second limits and the methods other than GET and POST, which the tests in Node
  cover.
- The agent tools (the Host code's tools, the allow list, the requests held for the card) are tested in Node too. They
  were checked by hand on 2026-12-06 in a development build of Astera (1.5.6, from its development branch, the plugin
  installed from its package with its version floor lowered to that build), against a local test server on this
  computer. Checked: updating from the version without Host code asked again for the trust level and the four tools;
  a secret set through Astera's prompt; Allow AI agents turned on for one address; then, from `astera plugins call`
  naming the project: `origins` naming that address and its secrets; `get` with the secret in a header, its echo coming
  back `[redacted]` as it is, base64, base64url, as PHP writes it (`\/`) and as .NET does (`+`); a redirect to
  another address the plugin holds stopped there; a secret in a composed query or body refused, and an address not
  allowed refused, with nothing reaching the server; `send` shown on the card with its secret as a reference and nothing
  sent before Send, the answer once sent, and a declined one never sent; Astera's notice and the rail's dot while one
  waited; the outcome on the card and the Agent activity list; the secret's value in no file of the profile but
  Astera's own secret store; in Korean with Umbra and in English with Sirius. On 2026-12-07, after the final review: a
  collection the panel wrote, read by `saved` with its secret reference, its GET sent by `get` and its POST by `send`
  once Send was pressed; a URL with line breaks and dot segments shown on the card as the broker reads it, then
  declined, the card saying so and nothing sent; a bidi control in a body shown by its code; a header Astera sets
  refused before any card.
- Not exercised by hand: an allowance switched off by a grant changed in Settings, a request not approved in 10
  minutes, and HEAD, which the tests in Node cover.

## License

Apache-2.0
