# Changelog

## 0.3.0

A request opens in a tab of its own, with its answer filling the window: **New request** at the top of the sidebar, a click
on one in the history, or on one in a collection. The same request picked again goes back to its tab, and several can be
open side by side. A tab keeps its request over a restart, masked as the history is and without a body too long to keep,
and sends nothing until you press Send. **Add to a collection** in the tab keeps its request under a name, and the sidebar
shows that collection. The environment chosen is kept with the project and is the one every tab sends with; a tab says which. The sidebar keeps the environments,
the history, the collections, the secrets and what agents ask. The whole panel side by side is still there: the command
"Open HTTP client", or the button on the sidebar's title row. On an Astera older than 1.5.12 the panel is drawn as before.

## 0.2.1

The rail button shows a globe icon instead of the puzzle, on an Astera that draws plugin rail icons; an older one keeps the puzzle.

## 0.2.0

The panel draws from Astera's theme, in every theme (needs Astera 1.5.7's theme variables): the environment, history,
collections and secrets as the app's sidebar rows, methods and status codes coloured by kind, the method, body kind,
environment and collection as the app's own lists (no system list), name and value rows aligned, a status badge on the
answer and a JSON body coloured (up to 200,000 characters; a longer one shows as plain text). **Copy** puts the answer's
body on the clipboard as it came; a binary, cut or too large body is not copied, and the panel says why. A collection's
add, import and export are buttons with words, rename and delete icons beside its list. The request tabs move with the
arrow keys, Home and End.

Agent tools (Astera 1.5.7): an agent working in the project can send GET and HEAD through HTTP API Client to an address
you allow for agents (the panel's new AI agents section, a switch per address, kept with the address's grant and ended
when that changes), with the secrets bound to it filled in by Astera and never shown to the agent; `origins` lists those
addresses, `saved` this project's saved requests that land on one (with environment and variable names; a value shows
only in a request as sent),
and `get` sends. `send` asks for a POST, PUT, PATCH, DELETE or OPTIONS on a card at the top of the panel showing the
exact request, sent only once you press Send. In a request an agent composes a secret goes only in a header value.
Answers are masked as history is and cut at 40,000 characters; redirects stay within the allowed addresses. The Agent
activity section lists what agents asked in the project. The plugin now has Host code (`index.mjs`, `lib/`), which
answers agents through Astera's broker: it is trusted code, as Database Explorer and Docker Explorer are, and an update
from a version without it asks with Astera's trusted code warning.

## 0.1.0

The first version. Compose HTTP requests and send them through Astera's network broker, which asks about each new
address; read the answer with JSON pretty-printed and HTML never rendered; use environments of `{{name}}` variables and
`{{secret:name}}` secrets the panel never sees; keep a history and collections apart per project, masked, with export
and import as JSON; and save one masked request and its answer as a Markdown snapshot for an agent. Needs Astera 1.5.7
or newer. Checked by hand in a development build of Astera on 2026-12-04 against a local test server (see the README).
