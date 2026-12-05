# HTTP API Client

An official Astera plugin: compose HTTP requests, send them through Astera's network broker, and read the answers,
with environments, secrets the panel never sees, a history and collections kept apart per project, and a masked
snapshot of one request you can hand to an agent.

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
- Collections: named, ordered requests. Add the current request, open, rename, reorder, remove one, delete the
  collection; export it to a JSON file in the project and import one back.
- **Copy** puts the last answer's body on the clipboard as it came (not as shown, pretty-printed), right after your
  click. A binary body, a body Astera cut at 20 MiB and a body larger than the clipboard takes at once (10 MiB) are not
  copied: the panel says so and points to the snapshot.
- **Save as snapshot** writes the last request and its answer, masked, as a Markdown file you name in the project.
  That is how an agent gets it: nothing is sent anywhere by itself.
- Opens as a tab (the command "Open HTTP client") and in the sidebar. Both can be open on one project; each shows what
  the other changed (history, collections, environments, secrets) when you come back to it.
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
- It sends nothing by itself. Every request is a click of yours, and a snapshot goes only into the file you name.

## What it asks for, and why

| Permission | Why |
|---|---|
| `panels.register` | its panel, as a tab and in the sidebar |
| `commands.register` | the command "Open HTTP client" |
| `network.request` | to send the requests you compose, through Astera's broker, which asks you about each new address |
| `workspace.read` | to know which project the panel was opened in, so each project keeps its own history, collections and environments |
| `files.read` | to read a collection file you pick on **Import** |
| `files.write` | to write a new file on **Export** and **Save as snapshot**; each is a click of yours |

## Trust level

Restricted UI: the plugin is a web page in Astera's sandbox. It starts no program and has no Node and no network of
its own; every request goes through Astera's broker, which checks it and asks you before the first request to each
address. Its page may not run inline script or load anything from outside itself.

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
the panel's storage. Removing the plugin keeps its data, as Astera keeps every plugin's data for an install from the
same place; removing it with its data (Settings › Plugins, or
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

## License

Apache-2.0
