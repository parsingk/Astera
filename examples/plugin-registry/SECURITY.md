# Security

Report a plugin that steals data, runs code it should not, or tricks people into granting it permissions privately,
through this repository's private vulnerability reporting (Security, Report a vulnerability), not in an issue.

What happens next:

- A maintainer confirms the report and adds the affected versions to `revoked` in `index.json` with a reason, then runs
  the signing workflow. Astera turns off installed copies of a revoked version on its next refresh and never offers it
  again.
- A stolen catalog signing key is retired with a new key list signed by a root key, as
  [docs/plugin-registry.md](https://github.com/parsingk/astera/blob/main/docs/plugin-registry.md#compromise-and-recovery)
  describes.

Automatic checks never make a package safe. A maintainer reads every first submission, every new permission or trust
level, and every `trusted` plugin, which runs native code with the person's rights.
