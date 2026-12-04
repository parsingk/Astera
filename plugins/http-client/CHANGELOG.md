# Changelog

## 0.1.0

The first version. Compose HTTP requests and send them through Astera's network broker, which asks about each new
address; read the answer with JSON pretty-printed and HTML never rendered; use environments of `{{name}}` variables and
`{{secret:name}}` secrets the panel never sees; keep a history and collections apart per project, masked, with export
and import as JSON; and save one masked request and its answer as a Markdown snapshot for an agent. Needs Astera 1.5.7
or newer. Checked by hand in a development build of Astera on 2026-12-04 against a local test server (see the README).
