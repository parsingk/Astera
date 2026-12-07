# Official plugins

Astera's own plugins, published to the official catalog ([parsingk/astera-plugins](https://github.com/parsingk/astera-plugins))
and installed the way any plugin is. Each one takes the path an outside author's plugin takes: it is packed with
`astera plugins pack` and listed through a pull request on the catalog.

- **One folder per plugin**, with its own `package.json` and `package-lock.json` (even with no dependency, for `npm ci`),
  and a `build` script when it has something to build. Its dependencies stay in its folder and never enter the app's.
- **`private: true`**, so npm refuses to publish it: the catalog is where it goes.
- **Ids under `@astera-app/`**, the scope the official catalog keeps for Astera's own plugins.
- **Tests in `test/`**, run by the app's own `npm test`. They import nothing from the plugin's `node_modules`, so they
  run before the plugin is installed. A panel's logic lives in DOM-free modules the tests load in Node; what needs a
  real browser is checked in the app and recorded in the plugin's README.
- **Built files in `ui/vendor/`**, written by the plugin's `build` script and ignored by git.
- **CI** installs each plugin's dependencies (`npm ci --ignore-scripts`), builds it when it has a build script, and
  validates and packs it with the CLI of the same build (`.github/workflows/ci.yml`, "Official plugins").

| Plugin | Id |
|---|---|
| [Mermaid Editor](mermaid-editor) | `@astera-app/mermaid-editor` |
| [HTTP API Client](http-client) | `@astera-app/http-client` |
| [SonarQube Quality Gate](sonarqube-check) | `@astera-app/sonarqube-check` |
| [Docker Explorer](docker-explorer) | `@astera-app/docker-explorer` |
| [Database Explorer](database-explorer) | `@astera-app/database-explorer` |
| [Playwright Testing](playwright-testing) | `@astera-app/playwright-testing` |
| [GitLab Integration](gitlab-integration) | `@astera-app/gitlab-integration` |
| [Jira Integration](jira-integration) | `@astera-app/jira-integration` |
| [Trivy Security Scanner](trivy-check) | `@astera-app/trivy-check` |
