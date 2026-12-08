# Submitting a plugin

1. Release the package from your plugin's own repository as a GitHub Release asset named by its exact version, made
   with `astera plugins publish --path <folder> --artifact-url <release asset url> --publisher <you>`.
2. Open a pull request that adds the printed entry (or the new version) to `index.json`. A first plugin also adds your
   publisher to `publishers`, with the package names or `@scope/*` you publish.
3. Leave `sequence`, `generatedAt` and `expires` as they are: the signing run sets them, and the check refuses a pull
   request that changes them.
4. The check downloads your package and reads it as Astera will. It never runs your code. Its summary lists what a
   maintainer reviews by hand: a new plugin or publisher, a trust level or permission that grows.
5. A maintainer reviews, merges, and runs the signing workflow. Astera shows the new index on its next refresh.

[docs/plugin-registry.md](https://github.com/parsingk/astera/blob/main/docs/plugin-registry.md) says how the index is
read, signed and revoked.
