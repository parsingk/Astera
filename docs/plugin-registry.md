# The Astera plugin registry

How a plugin catalog for Astera is laid out, signed, reviewed and revoked, and how its keys are rotated and recovered.
Astera reads one catalog at a time: the **official catalog**, whose address and root keys are compiled into the app,
or a catalog a person sets instead (`astera plugins catalog-configure`). This guide is for whoever runs a catalog, the
official one included.

The official registry is the public repository [parsingk/astera-plugins](https://github.com/parsingk/astera-plugins),
served at `https://parsingk.github.io/astera-plugins/index.json`. Its root keys (`root-2026-a`, `root-2026-b`) were made
offline and are built into Astera; its first index was signed on 2026-12-02. Everything below can also be run as a
private or team catalog, on disk or on any static https host.

## Why a static registry

A catalog is a few static files: an index, its signature, and the packages. There is no server, account, payment or
download counter. A public GitHub repository can hold it, its pull requests are the submissions, and any static host
(GitHub Pages, a release) can serve it, at no running cost within those services' free terms. The cost that remains is
people: reviewing submissions and watching for compromised packages.

## Layout

```text
index.json            the index (below)
index.json.sig        its signature: keyId:base64
keys.json             the official catalog only: the catalog keys that may sign index.json
keys.json.sig         its signature by a root key
artifacts/            packages beside the index, for a catalog that serves them itself
```

`artifactUrl` may be an https address or a path beside the index (`artifacts/x-1.0.0.tgz`), resolved against the
index's own address; a path never leaves the index's folder. Every redirect on the way must stay https and may lead
only to the same host the address names, or to the hosts GitHub serves release files from (`github.com`,
`objects.githubusercontent.com`, `release-assets.githubusercontent.com`) and `astera.run`; a redirect to `localhost` or
to a loopback or private address is refused, on the same host too. The same holds for the index, its signature and the
key list, so a catalog moved by a redirect to any other host is refused until an Astera that names the new address. A
package may take its time as long as it keeps arriving. The official catalog lists GitHub Release assets of each plugin's own
repository, named by exact version and pinned by their sha256.

## The index

```json
{
  "schemaVersion": 1,
  "sequence": 12,
  "generatedAt": "2026-12-01T00:00:00Z",
  "expires": "2027-03-01T00:00:00Z",
  "publishers": [{ "id": "example", "name": "Example", "ids": ["astera-hello-panel", "@example/*"] }],
  "plugins": [
    {
      "id": "astera-hello-panel",
      "publisher": "example",
      "name": "Hello panel",
      "category": "development",
      "trustLevel": "restricted-ui",
      "official": true,
      "tags": ["panel", "sample"],
      "license": "Apache-2.0",
      "sourceUrl": "https://example.invalid/hello",
      "issuesUrl": "https://example.invalid/hello/issues",
      "docsUrl": "https://example.invalid/hello/docs",
      "screenshots": [{ "path": "screenshots/hello-panel.png", "sha256": "<the image's sha256>", "alt": "The Hello panel open beside a project" }],
      "versions": [
        {
          "version": "0.1.0",
          "asteraRange": ">=1.6.0",
          "apiVersion": "2",
          "platforms": [{ "os": "win32", "arch": "x64" }],
          "artifactUrl": "https://example.invalid/hello/releases/download/v0.1.0/astera-hello-panel-0.1.0.tgz",
          "sha256": "<the package's sha256>",
          "sizeBytes": 2048,
          "permissions": ["commands.register", "panels.register", "workspace.read"],
          "releaseNotes": "First release"
        }
      ]
    }
  ],
  "revoked": [{ "id": "astera-bad", "version": "*", "reason": "published from a stolen account" }]
}
```

- `schemaVersion` is 1. `sequence` grows by one with every published index; Astera never takes an older number back,
  nor another index with the same number. `expires` is when the index stops being good to install from: an expired
  index is shown with a warning and installs nothing, so publish a fresh one before then. `generatedAt`, optional, is
  when it was made; one more than a day in the future is refused.
- `id` is the package name, `publisher` lower-case letters, digits and `-`, `category` one of development, agents,
  devops, themes, quality. `tags` are up to 8 short lower-case words for search. `docsUrl`, optional, is the plugin's
  documentation (https). `screenshots`, optional, lists up to 6 PNG or WebP files beside the index, each at most 1 MiB,
  with its sha256 and alt text of at most 200 characters; astera.run shows them, the app does not. `registry-validate`
  checks each file. `icon`, optional, is the icon the plugin's sidebar view names, one of Astera's own (see
  [Sidebar views](plugins.md#sidebar-views)); the catalog's card draws it before the plugin is installed.
  `plugins publish` fills it from the manifest. A name this Astera does not have is left out, and the card draws the
  puzzle; `registry-validate` names it.
- `trustLevel` is the level the package's manifest gives: `trusted` (a host program, native code with the person's
  rights), `restricted-ui` (pages only) or `declarative` (themes only). Astera refuses a package whose manifest says
  otherwise.
- Each version is exact: `artifactUrl`, `sha256` and `sizeBytes` of the package bytes, `asteraRange` (comparators such
  as `>=1.6.0 <2.0.0`), and `permissions`, the most the package may ask for. Astera refuses a package that asks for one
  not listed. `apiVersion`, optional, is the Plugin API the package speaks, and must be its manifest's. `platforms`,
  optional, is where it runs; absent means everywhere. Astera never offers or installs a version for another platform.
- `revoked` names a version, or `*` for all, with a reason. A revoked version is never offered; one installed from the
  catalog is turned off when a verified index names it, cannot be turned on, and is not deleted.
- `publishers` says who may publish which package names: an exact name, or `@scope/*` for a whole scope.
- `deprecated`, optional, says the plugin is no longer maintained: `{ "reason": "...", "replacement": "<id>" }`, a reason
  of at most 200 characters and, optionally, the id of another entry of the same index that replaces it. A maintainer
  sets it when the publisher asks, or when the publisher has not answered for 60 days an issue that breaks the plugin on
  the current Astera, or a security report. Astera marks the plugin in the catalog and on a copy installed from this
  catalog (its row, and the Settings dot), says so before an install is approved, lists it after the others, and
  offers its replacement; nothing is turned off, and it can still be installed after its reason
  is shown. A plugin that is harmful is revoked, not deprecated. An Astera from before this field ignores it. Setting,
  changing or clearing it is a change `registry-validate` lists for review.

**Read one way, by every Astera.** An index that names a key twice in one object is refused, so the app, the CLI and a
website build cannot read one text two ways. A value only a newer Astera knows (a category, trust level, platform or
`apiVersion`) makes just that plugin or version unavailable, shown as needing a newer Astera, while the rest of the
index and its `revoked` still apply; an unknown field is ignored. A structural problem (not JSON, a missing field, a bad
sha256) still refuses the whole index.

**The official catalog's own rules.** Its `expires` may be at most 180 days after `generatedAt`, every plugin's
`publisher` must be listed in `publishers` with ids that cover the plugin, and `official` marks a plugin as official.
These hold for the built-in official catalog only: a catalog a person sets keeps working without `publishers`, and its
`official` is ignored.

`astera plugins publish --path <folder> --artifact-url <url> --publisher <name>` packs a plugin and prints its entry.
With `--registry <clone>`, a local clone of the registry repository, it also writes what a submission needs and nothing
else: `registry.patch`, a diff of the clone's `index.json` with this version added (`git apply` takes it at the clone's
top), and `pull-request.md`, the title on its first line and then the clone's own submission template filled in. A new
plugin brings its publisher (named by `--publisher-name`, else its id); a listed publisher whose ids do not cover the
plugin gets it added, which the draft names as a namespace claim for review. A new version of a listed plugin keeps its
publisher and trust level (a change is refused), takes the new name, description, license and source, and the draft lists
each change and every permission it asks for beyond the version before. The result is held to the official rules
above, so a plugin with no license is refused. It refuses an `index.json` that is not already the registry's own layout
(two-space JSON, LF line ends, a final newline), whose patch would rewrite unrelated lines, and an `--artifact-url` that
is not https. The drafts go to `--out-dir` (default: beside the package), never into the clone, which it does not write, nor into
the plugin folder, whose next package would carry them;
`--dry-run` answers both and writes nothing, the package included. It uploads and submits nothing.
`astera plugins registry-validate --path index.json` checks the index as Astera reads it, and opens every package
beside it as an install would: its sha256 and size, the archive's limits, and that its manifest is the entry (the same
id, version and trust level, asking for no more than listed). With `--fetch-artifacts` it downloads https packages and
checks them the same way. A version asking for more than the one before it is named for a maintainer to review.
`registry-sign` signs only an index that validates.

## The official catalog's keys

Two roles keep one stolen online key from taking the catalog over:

- **Root keys** (two): made offline on the maintainer's computer with `astera plugins registry-keygen --role root` and
  never put on GitHub. Their public halves are compiled into Astera with a small number, `rootEpoch`. Either one signs
  the key list.
- **The catalog key**: made with `--role catalog`; its private half is the only secret of the registry's protected
  `catalog-signing` environment, and it signs `index.json`.
- **`keys.json`** names the catalog keys that may sign the index, signed by a root key into `keys.json.sig` with
  `astera plugins registry-keys-sign`:

```json
{ "schemaVersion": 1, "version": 3, "expires": "2027-12-01T00:00:00Z", "minIndexSequence": 40, "catalogKeys": [{ "id": "catalog-2026", "publicKey": "<base64 SPKI>" }] }
```

Astera reads keys.json first and checks it with its root keys. The key list's `version` only grows, and another list
with the same `version` is refused. A key list past its `expires` is shown and installs nothing, as an expired index
is. Then the index must be signed by a key keys.json names, and its `sequence` must be at least the list's
`minIndexSequence`. Astera releases built with test root keys exist only during development: the release workflow
refuses a build whose root key ids start with `test-` (`scripts/check-trust-root.mjs`).

## The floor

Astera keeps, for each catalog address, the number below which it takes no index (the floor), apart from the copy it
keeps for showing offline. The copy is verified again before it is used; the floor is not dropped when a key is.

- **A catalog a person sets:** the last index taken, by `sequence` and sha256. Removing a key no longer resets it; only
  `astera plugins catalog-configure --clear` forgets that catalog, its copy and its floor, and goes back to the official
  catalog.
- **The official catalog:** the key list's `version` too, under the `rootEpoch` it was read with. Rotating catalog keys
  inside one key list never moves the floor. A key list with a higher `version` restarts the index floor at its
  `minIndexSequence`, and only then; an Astera release with a higher `rootEpoch` restarts the key-list floor. Switching
  to another catalog and back never resets the official floor.

**Moving a catalog:** the floor belongs to the address it was read from. Pointing a catalog at a new address (a mirror)
starts again from that address's index, so an older index still before its `expires` could be taken there; keep
`expires` short enough that this window is small, and raise `sequence` past the old address's when you move.

## Signing and keys

The signature is Ed25519 over a file's exact bytes, written `keyId:base64` in its `.sig`. The index's is the registry
maintainers' signature: it says the maintainers published this index, not that a publisher signed a package. A package
is trusted for its sha256 in a signed index, never for where it was downloaded from.

- `astera plugins registry-keygen --out <folder> --key-id <id> [--role root|catalog]` writes a private key (named
  `<id>.<role>.pem` with a role) and prints its public half. It never writes over a key.
- `astera plugins registry-keys-sign --path keys.json --key-file <root pem> --key-id <id> [--previous <keys.json>]`
  writes `keys.json.sig`, refusing a list Astera would not read, a catalog key that is not Ed25519, a list already
  expired, and a `version` not above the previous one.
- `astera plugins registry-stamp --path index.json [--previous <deployed index.json>] [--days <n>]` sets `sequence` to
  one above the deployed index's, `generatedAt` to now and `expires` to 180 days ahead, the most the official catalog
  may say (or `--days`, fewer).
- `astera plugins registry-validate --path index.json [--official] [--previous <index.json>] [--key <id=publicKey>]
  [--same-stamp] [--fetch-artifacts]`: `--official` holds the official rules and needs a `license` on every plugin.
  `--previous` checks the deployed index's signature (with the key list beside it, checked with the root keys, or with
  `--key` for a catalog signed directly), requires `sequence` to grow, and lists for a maintainer every new plugin or
  publisher, publisher, trust level or `official` change, permission a version asks for beyond the previous index, and
  deprecation set, changed or cleared. A package that carries `@astera-app/plugin-sdk` with no script of it loading it
  is a warning (`SDK_UNUSED`).
  `--same-stamp` instead requires `sequence`, `generatedAt` and `expires` to be unchanged, as a pull request leaves
  them. `--key-list <keys.json>` checks the key list that will be deployed: signed by a root key, readable, unexpired,
  and, beside `--previous`, not behind the deployed one (a rotation brings a higher `version`).
- `astera plugins registry-sign --path index.json --key-file <pem> --key-id <id> [--reviewed <index.json>]` writes
  `index.json.sig` after validating with the same flags. `--reviewed` refuses unless the index is that one with only the
  three stamped fields changed; with `--key-list` it refuses to sign with a key the key list does not name. Sign last: any byte changed after signing makes Astera refuse the index.
- People set a catalog of their own with its public keys: `astera plugins catalog-configure --url <index>
  --key main=<publicKey>`. Its keys sign the index directly; it needs no keys.json.

**Rotating a key of your own catalog:** publish the new public key beside the old one (people set both, `--key
old=…,new=…`), sign with the new key, and drop the old one once people have moved. The floor stays where it was, so the
new key's indexes continue from the same `sequence`.

## Compromise and recovery

- **Official catalog key stolen:** with a root key, sign a new keys.json with a higher `version`, without the stolen key
  and with a new catalog key, and a `minIndexSequence` at or below the next real index's `sequence`. Rotate the
  `catalog-signing` secret, then run the signing workflow. Astera takes it on its next refresh, even if the thief pushed
  `sequence` far up, with no app update. Revoke anything the stolen key published.
- **A root key stolen:** the other root key signs key lists meanwhile. An Astera release removes the stolen root key and
  raises `rootEpoch`, which also undoes a key-list `version` the thief pushed up. Until people update, the thief could
  sign a key list; that is why root keys stay offline, and why two are compiled in.
- **A bad package published:** add it to `revoked` with a reason and run the signing workflow. When it is actively
  harmful (it steals data, runs code it should not, or tricks people into permissions), revoke first and review after:
  the reason goes in `revoked`, the publisher is told, and a fixed version is reviewed like a first submission. Astera turns installed
  copies off on its next check and never offers it again: a Host checks at its start and every 6 hours while a plugin is
  installed, so a revocation reaches running installs within 6 hours, unless the person turned the automatic check off.
- **The key of a catalog you run stolen:** sign an index with your next key that revokes what the stolen key published,
  and tell people to set the catalog again with only the new key (`--clear`, then `catalog-configure`), which also
  starts their floor over.
- **What needs an app update:** only losing both root keys, or a root key whose thief signs before people update.
  Meanwhile people keep the last index they verified, and revocations they already have stay in force.

## Review

Automatic checks never make a package safe. A maintainer reads every first submission and every version that asks
for a new permission or another trust level, and looks harder at `trusted` plugins, which run native code with the
person's rights. Packages are installed without running any install script.

The official catalog promises a first reply within 7 days, best effort, to a submission, a version that asks for more,
a publisher change and a deprecation; a security report within a week. Official plugins are supported by Astera's
maintainers, community plugins by their publisher at the entry's `issuesUrl`. Its pages say the rest:
[CONTRIBUTING.md](https://github.com/parsingk/astera-plugins/blob/main/CONTRIBUTING.md) (submitting, review, support),
[PUBLISHERS.md](https://github.com/parsingk/astera-plugins/blob/main/PUBLISHERS.md) (registering, names, transfers,
deprecation) and [SECURITY.md](https://github.com/parsingk/astera-plugins/blob/main/SECURITY.md) (reporting, the
emergency path).

**Moving a plugin to another publisher:** its current publisher agrees in the pull request, or, for an abandoned plugin
(below), a maintainer hands it on after reading what the new publisher will maintain. A transfer is always reviewed by
hand, and `registry-validate --previous` lists the publisher change. Auto-update never installs a version from another
publisher: each person approves the first one.

**Abandoned plugins:** when a publisher has not answered for 60 days an issue that breaks the plugin on the current
Astera, or a security report, a maintainer may set `deprecated` on its entry (above). It is marked, not turned off; a
harmful plugin is revoked instead. A publisher who comes back can ask for the mark to be cleared with a version that
fixes what was reported.

People can let a plugin installed from your catalog update by itself. A version that asks for a new permission or a new
or wider network address, changes the trust level, or comes from another publisher is not installed by auto-update: it
waits until a person approves it, as does a version a person went back from.

## The registry repository and its workflows

- **Validation** (`validate.yml`) runs on every pull request with read-only permissions and no secret. It builds the
  Astera tooling from a commit of parsingk/astera pinned in the workflow, never from the pull request, fetches the
  deployed signed index, and runs `registry-validate --key-list keys.json --official --previous … --same-stamp
  --fetch-artifacts`, so a key list a pull request brings must be root-signed and not behind the deployed one. The items
  for review go to the job summary. No code from a submitted package runs.
- **Signing** (`sign.yml`) is started by hand by the maintainer on main and runs in the `catalog-signing` environment,
  whose required reviewer is the maintainer. It checks out the merged commit, stamps `sequence`, `generatedAt` and
  `expires` with `registry-stamp`, signs with `astera plugins registry-sign` and its `--reviewed` flag, so nothing but
  those three may differ from the reviewed commit, commits the index with its signature, and deploys. Actions are pinned
  by commit SHA.
- **Pages** (`pages.yml`) deploys `index.json`, `keys.json` and their signatures, nothing else.
- **Cadence:** sign at least every six months (the 180-day `expires`); a re-sign with no content change raises
  `sequence` too. Renew keys.json yearly with a root key, setting its `minIndexSequence` to the current `sequence`.
  `expiry-reminder.yml` reads both `expires` once a day and opens an issue 30 days before either.
- **Deploy after signing, not before.** `pages.yml` run by hand after a content merge but before the signing run
  deploys an index that no longer matches its signature. Astera refuses it and keeps the copy it had, so the catalog
  looks stale until the next signing run deploys. Let `sign.yml` deploy.

### Setting up the repository

1. Settings, Pages: Source is GitHub Actions.
2. An environment named `catalog-signing`, with the maintainer as required reviewer and `main` as its only deployment
   branch. Its secret `CATALOG_SIGNING_KEY` holds the catalog private key (the PEM from `registry-keygen --role
   catalog`); its variable `CATALOG_KEY_ID` names that key as keys.json does.
3. A ruleset on `main` that requires a pull request and the validate check, with a bypass that lets the signing run
   push its commit of `index.json` and `index.json.sig`.
4. The commit of parsingk/astera whose tooling the registry trusts, set in both `validate.yml` and `sign.yml` in place
   of the placeholder.
5. keys.json signed by a root key, and the first index signed by the signing run. A `sequence` is counted from both the
   deployed index and the one committed on main, so a deployed index that cannot be read never makes the run sign
   number 1.

[examples/plugin-registry](../examples/plugin-registry) is a template of that repository: the layout, the three
workflows, the submission templates and the security policy. It is not operated.

## Submitting a plugin

1. Release the package from the plugin's own repository, made with `astera plugins publish`, at the address its
   `artifactUrl` names.
2. Open a pull request adding the entry, or the new version, to `index.json`, with the submission template filled in. A
   first plugin adds its publisher to `publishers`. Leave `sequence`, `generatedAt` and `expires` as they are.
   `astera plugins publish --registry <clone>` writes both: the patch to apply in the clone and the filled template.
3. A maintainer reviews it, merges it, and runs the signing workflow.

## The snapshot for astera.run

The plugin pages on astera.run are built from a snapshot of the official catalog, never from the signed index itself.
`astera plugins registry-snapshot --out content/plugins/snapshot.json`, run in a clone of astera-web with an Astera that
has the command, verifies the catalog with the trust root built into Astera as the Host does on a first read (the key
list with the root keys, the index with a key the list names, the official rules; no floor is kept between runs), refuses an index past its `expires`, downloads
each screenshot beside the index and checks its sha256, and writes the snapshot: where the index came from, its
`sequence`, `generatedAt`, `expires` and sha256, every entry this Astera can read with every version (a revoked one
marked with why) and the newest version not revoked, and the app's English and Korean words for trust levels,
permissions and categories. The screenshots go in the `screenshots` folder beside the snapshot, which the command
marks and replaces each time (it refuses a `screenshots` folder it did not write); when anything fails, the previous
snapshot and screenshots stay as they were.

Run it after every signing run (at least every 180 days, before the index expires) and right after a revocation is
signed, then build, check and publish the site as [astera-web's README](https://github.com/parsingk/astera-web#plugin-pages)
says. A site built from a snapshot past its
`expires` leaves the plugin pages out, and a published page read after it hides its install steps.
