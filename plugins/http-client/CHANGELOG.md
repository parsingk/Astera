# Changelog

## 0.2.0

The panel draws from Astera's theme, in every theme (needs Astera 1.5.7's theme variables): the environment, history,
collections and secrets as the app's sidebar rows, methods and status codes coloured by kind, the method, body kind,
environment and collection as the app's own lists (no system list), name and value rows aligned, a status badge on the
answer and a JSON body coloured (up to 200,000 characters; a longer one shows as plain text). **Copy** puts the answer's
body on the clipboard as it came; a binary, cut or too large body is not copied, and the panel says why. A collection's
add, import and export are buttons with words, rename and delete icons beside its list. The request tabs move with the
arrow keys, Home and End.

## 0.1.0

The first version. Compose HTTP requests and send them through Astera's network broker, which asks about each new
address; read the answer with JSON pretty-printed and HTML never rendered; use environments of `{{name}}` variables and
`{{secret:name}}` secrets the panel never sees; keep a history and collections apart per project, masked, with export
and import as JSON; and save one masked request and its answer as a Markdown snapshot for an agent. Needs Astera 1.5.7
or newer. Checked by hand in a development build of Astera on 2026-12-04 against a local test server (see the README).
