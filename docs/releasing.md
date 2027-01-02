# Releasing

Astera is released by **pushing a `vX.Y.Z` tag**. That triggers
[`.github/workflows/release.yml`](../.github/workflows/release.yml), which builds the Windows
installer, the macOS universal package and the Linux AppImage/deb, publishes them all to GitHub
Releases, and installed apps then update themselves through `electron-updater`.

## Procedure

1. **Pick the version (semver)**: bump `version` in `package.json`. It **must be higher than the
   previous one**, or electron-updater will not treat it as an update.
   - `patch` (1.0.0 → 1.0.1): bug fixes
   - `minor` (1.0.0 → 1.1.0): backwards-compatible additions
   - `major` (1.0.0 → 2.0.0): breaking changes

2. **Write the release up.** Have an agent do it, in a session with this repository open:

   > Read every commit since the previous tag. Group them into the pieces of work someone using
   > Astera would recognise, and write `docs/release-notes/v1.0.1.md` containing only the
   > `## New features` and `## Fixes` sections. One bullet per piece of work, bold lead, a sentence
   > or two of what is different now. Leave out anything nobody outside the repository would notice.

   That file holds those two sections and nothing else. The commit list, the install caveats and the
   changelog link are wrapped around it at publish time. Review it before committing: it is the
   release page, and it is the last chance to read it before it is public.

   **If `docs/release-notes/next.md` exists, it goes in first.** It holds what someone had to be told
   about the next release while the work was done, before anyone knew which version that would be (a
   `## Before you update` section, say). Put its sections at the top of `<tag>.md` as they are, then
   delete `next.md` in the same commit, so the next release does not carry it again. This applies
   even when step 2 is skipped: in that case `<tag>.md` holds only what `next.md` held, which replaces
   the generated `## New features` and `## Fixes`, so write those two as well.

   **If the release carries work that no one can see yet**, give the file a first line that names it, in words its commits'
   subjects have: `<!-- not out yet: phone|mobile -->`. The line itself is not published, and the collapsed list counts
   those commits without naming them.

   **Skipping this step is allowed.** With no file the notes generate themselves from the branches
   (see below): correct, but named after branches rather than written.

3. **Commit** the version change and the write-up together.
   ```bash
   git commit -am "chore: v1.0.1"
   ```

4. **Tag and push.** The tag must be `v` plus the `package.json` version, **exactly**. GitHub's CI runs on Windows and
   Linux; the macOS part runs on a maintainer's Mac, with `node scripts/mac-check/ci.mjs`, and leaves the status
   `mac check` on the commit ([scripts/mac-check/ci.md](../scripts/mac-check/ci.md), in Korean). Push main first, and the
   tag once CI and `mac check` are green on what is released:
   ```bash
   git push origin main
   git tag v1.0.1
   git push origin v1.0.1
   ```
   Push the tag by its name. `--tags` would push every local tag, a package tag waiting to go too (which publishes
   that package, see [Publishing the SDK packages](#publishing-the-sdk-packages)), and GitHub starts no workflow
   for a push of more than three tags.
   > If the tag and `package.json` disagree the workflow fails immediately, before building; this is
   > what keeps the update feed from advertising the wrong version.

5. **Check** the `Release` run under **Actions**: `validate`, `windows`, `macos`, `linux` (which expands into the
   jobs of [What a release waits for](#what-a-release-waits-for)), `sign-linux`, `check`, `attest` and `publish`. The run
   itself compares the release page with what it checked, so a green run means all seventeen assets are there: three from
   Windows (`astera-<version>-setup.exe`, its `.blockmap`, `latest.yml`), five from macOS
   (`astera-<version>-universal.dmg` and `Astera-<version>-universal-mac.zip`, a `.blockmap` for each, and
   `latest-mac.yml`), seven from Linux (`astera-<version>-x86_64.AppImage`, `astera-<version>-amd64.deb`,
   `latest-linux.yml`, and the Host package's `astera-host-<version>-linux-x64.tar.gz`,
   `astera-host_<version>_amd64.deb`, `astera-host-<version>-linux-x64.spdx.json` and `SHA256SUMS`), its signature
   `SHA256SUMS.asc`, and `policy.json`. The AppImage carries its block map inside the file, so there is no sidecar for it.
   An older app picks the update up on its next check.

### How the workflow publishes

The release is created as a **draft**, and only becomes visible once every asset is attached. This
ordering is deliberate: `latest.yml` *is* the update feed, so a half-finished release would advertise
a version whose installer is not there yet.

The whole body is assembled by `scripts/build-release-notes.cjs`, in this order:

| | Where it comes from |
|---|---|
| `## New features`, `## Fixes` | `docs/release-notes/<tag>.md` if it exists, else generated (below) |
| `▸ Every change (N)` | every commit in the release, grouped by the branch it arrived on |
| `## Installing` | the three install caveats |
| `**Full Changelog**` | the compare link |

gh's own `--generate-notes` is not used: it builds its list out of pull requests, and this repository
commits straight to the branch, which is why every release through v1.0.3 shipped with nothing but a
Full Changelog link.

### The unit is the branch, not the commit

A line per commit is what made v1.3.12 (one feature) read as twenty separate things, and v1.3.10
scroll for a hundred lines. Work already arrives as a branch merged into `develop`, and that branch is
what a reader means by "a feature", so **each branch is one line** and its commits go in the collapsed
section underneath. The `feat/` or `fix/` prefix picks the heading; a branch with no recognised prefix
is placed by what its commits say.

- **A commit pushed straight to `develop` has no branch** and keeps a line of its own. A release made
  entirely that way reads exactly as it used to; the grouping has nothing to work with.
- **`chore: vX.Y.Z` is dropped.** It *is* the release; the tag already says so.
- Among loose commits only, a `fix(scope)` is moved out of *Fixes* when the same release also has a
  `feat(scope)`: that bug existed only in code this release introduces, so nobody on the previous
  version met it. An **unscoped** `fix:` is never moved: there is nothing to match it on, and leaving
  a real fix visible is the safer error.
- A **hand-written merge subject wins over the branch name** as the line's title. Merging with
  `git merge --no-ff -m "..."` is worth it when the branch name would not say much.

### Why the write-up still beats it

Branch names cannot say what changed, and one branch can carry two things a user would call separate:
v1.3.12's `/goal` work and its record titles rode the same one. That is what
`docs/release-notes/<tag>.md` is for (step 2 of the procedure). When it exists it **replaces** both
generated sections rather than sitting next to them, so the same work is never described twice.

### The install caveats

The macOS Gatekeeper note (`xattr -cr`), the Linux `chmod +x` / `apt install ./…deb` note and the
hand-install note for Windows 1.1.0 and earlier live at the **end** of the body, under `## Installing`.
GitHub renders the asset list below the body, so there they sit on the way to the download instead of
in front of the changes. The macOS one drops out on its own once the Apple secrets are configured:
`publish` passes `MAC_SIGNED` to the script, which omits it.

## Update campaigns (policy.json)

Used to notify users on particular versions (the default) or, when it is genuinely necessary, to stop
them from running the app at all.

```json
{ "id": "upgrade-1.0.0", "minVersion": "1.0.0", "maxVersion": "1.0.0", "mode": "notify" }
```

| Field | Meaning |
|---|---|
| `id` | Campaign identifier. When a user dismisses the notice, this id is remembered and it does not come back. `null` means no campaign (the default) |
| `minVersion` / `maxVersion` | **The target version range, bounds inclusive.** Not a blocking floor: only apps inside the range are targeted. To single out one defective build, set both to the same value |
| `mode` | `notify` (default, dismissible) or `block` (a blocking screen over the app) |

- The workflow attaches `policy.json` to every release, and the app reads it from
  `releases/latest/download/policy.json`, which always resolves to the newest release. **To change
  only the policy, edit that file and cut a new release**; the value stays in git, so it gets history
  and review.
- The workflow validates it: no range at all fails (that would target everyone), an inverted range
  fails, and **`block` requires a `maxVersion` that is lower than the release version**. Otherwise
  users on the newest build would be locked out with no update to take. `notify` only warns in the
  same situation.
- The app looks the policy up **once, at startup**. Changing the value does not affect apps that are
  already running.
- Every lookup failure (offline, 404, malformed, a typo in `mode`) falls back to no campaign (or to
  `notify`). A problem with the policy file must never lock a user out.

### Update check and download behaviour (for reference)

- **Checking:** once at startup, then every **24 hours**. On failure it backs off 1h → 2h → 4h → 6h
  (capped), and failures of automatic checks are not surfaced to the user. Only a check the user
  started themselves reports an error.
- **Downloading:** automatic (`autoDownload = true`). A version found by a check starts downloading
  right away, and the user presses `Install now` once it has arrived. A `Download` button is still
  there (in the settings row, the campaign toast and the block gate) for the window before the
  automatic download starts and for one that failed.

### Emergency: changing the policy without a new release

Not the recommended path, since app behaviour then changes outside git history. If you have to:

```bash
gh release upload vX.Y.Z policy.json --clobber
```

Commit the same value to `policy.json` in the repo afterwards, or the next release will revert it.

## Re-releasing and rolling back

- **Never reuse a version.** If a release was wrong, bump `version` again and cut a new tag.
- Deleting a tag (local and remote):
  ```bash
  git tag -d v1.0.1
  git push origin :refs/tags/v1.0.1
  ```
  The GitHub Release is **not** removed with the tag; delete it separately:
  ```bash
  gh release delete v1.0.1
  ```

## Releasing an official plugin

Astera's own plugins (under `plugins/`, see [plugins/README.md](../plugins/README.md)) are released one version at a
time as GitHub releases of this repository, each with the plugin's packed tarball as its asset, by pushing a tag:
`plugin-<folder>-vX.Y.Z`. [plugin-release.yml](../.github/workflows/plugin-release.yml) checks that the tagged commit
is on develop and that the version is the one the plugin's `package.json` holds, runs the plugin's own tests, validates
and packs it with the CLI of the same build, and creates the release with the tarball and its sha256. The install,
build, tests and pack run in a job that can only read; a second job, which checks out and installs nothing, takes the
tarball and alone may write, so no dependency's install script ever runs beside a token that can make releases. Between
them the plugin's [compatibility smoke](#plugin-compatibility) runs, and the release waits for it. The tag
`plugin-sdk-vX.Y.Z` is the SDK's npm publish (below), never a plugin release.

A plugin release is **never marked latest**. Installed apps read this repository's latest release for their updates
(electron-updater's feeds and `policy.json`), so a plugin release marked latest would break every app's update check.
The workflow creates it with `--latest=false` and then fails loudly if the latest release is not a `vX.Y.Z` tag; if
that ever happens, mark the newest app release latest again at once: `gh release edit vX.Y.Z --latest`.

1. Bump `version` in `plugins/<folder>/package.json` (and its `package-lock.json`), and put the new version's entry at
   the top of `plugins/<folder>/CHANGELOG.md`, under a heading that is the version alone (`## X.Y.Z`): the section
   becomes the release notes, and a version without one stops the run.
2. Merge to develop. When the version needs an Astera that is not released yet (its `minAsteraVersion` is the next
   app version), release the app first: the smoke installs the plugin into that release, and fails, "not run", while
   its tag is not there. Then tag the plugin's commit and push the tag:
   ```bash
   git tag plugin-sonarqube-check-v0.1.0
   git push origin plugin-sonarqube-check-v0.1.0
   ```
3. Check the `Release an official plugin` run under **Actions**, and the release: its asset and the sha256 in its notes.
4. List the version in the official catalog with a pull request on `parsingk/astera-plugins`, from the tagged commit:
   ```bash
   astera plugins publish --path plugins/sonarqube-check --publisher astera \
     --artifact-url https://github.com/parsingk/Astera/releases/download/plugin-sonarqube-check-v0.1.0/sonarqube-check-0.1.0.tgz \
     --registry <clone of astera-plugins>
   ```
   It packs the folder again (pack is deterministic) and writes the patch and the pull request's text; check that the
   sha256 in its entry is the one in the release notes before opening the pull request. A different one means the
   bytes differ, and the catalog would refuse the release's tarball on install: find out why before going on.

Run the workflow by hand (**Actions**, **Release an official plugin**, **Run workflow**) to try every step for one
plugin at the version it holds: it uploads the tarball and the notes as an artifact and releases nothing. GitHub offers
that for a workflow on the default branch, main, only, so it becomes available once the workflow reaches main.

## Plugin compatibility

[plugin-compat.yml](../.github/workflows/plugin-compat.yml) shows that each official plugin installs and runs on the
Astera versions it claims. It packs every plugin once from the commit, then on Windows and Ubuntu runs
[scripts/plugin-smoke.mjs](../scripts/plugin-smoke.mjs) with the shipped CLI on a scratch profile: `host start`, the
catalog's automatic check off, then per plugin `plugins install --file`, its placeholder settings when it needs them
(`plugins/<folder>/test/smoke-settings.json`, never a secret), a wait of up to 60 seconds until it runs (a plugin held
back, for a setting or a permission, fails at once with why), the Host's audit for a crash, `plugins test` on the
extracted package (with `plugins/<folder>/test/smoke-fixtures.json` when it needs a Host's answers), and
`plugins remove`; the scratch Host is stopped whatever failed. It reads only and uses no secret, and no plugin reaches a
service.

Each OS runs a **develop** cell and one cell per release a plugin names as its minimum (one while they all share it).
**develop** is the commit's own build; when its `package.json` names a lower version than the
plugins' highest `minAsteraVersion` (it names the last release until the next is cut), the cell builds it as that
version and its summary says `develop built as X.Y.Z`. **vX.Y.Z** is the release a minimum names, checked out and built,
its CLI installing the packages the commit made, for the plugins that name that release or an older one. A release
that does not exist yet fails its cell, "not run: vX.Y.Z is not released", rather than skipping it: a cell that did not
run is never counted as passed. So before a release the
tag cells are red by design, and the develop cells are what tells.

On macOS the same is done by `node scripts/mac-check/ci.mjs`, for every plugin at once: run it on the commit before its
plugin tags are pushed, since `plugin-release.yml` does not wait for it. A minimum that is not released yet is told as
"not run" there, and is no pass: run it again once it is.

It runs inside every CI run started by hand (`ci.yml` calls it, beside the four build jobs develop's ruleset requires;
its jobs are not required), never on a pull request or a push to main, so main's CI before an app release has the four
build jobs and no smoke; and before each plugin release (`plugin-release.yml` waits for it). GitHub starts a
workflow by hand only from the default branch, so `plugin-compat.yml` gets its own **Run workflow** button once it
reaches main.

- **Pass rate:** `gh run list --workflow ci.yml --limit 30 --json databaseId,conclusion` lists the runs, and
  `gh run view <id> --json jobs --jq '.jobs[] | select(.name | test("plugin-compat / smoke .*develop")) | .conclusion'`
  each develop cell's result; count those, not the run's conclusion, which the tag cells turn red before a release.
- **Install and update failures** stay on each computer: `astera plugins audit` lists what the Host recorded for each
  plugin (`installed`, `updated`, `rolled-back`, `activation-failed`, `exited`, `failed`), and Settings, Plugins shows
  the same per plugin. Nothing is sent anywhere.

## Publishing the SDK packages

`@astera-app/client` and `@astera-app/plugin-sdk` (under `packages/`) are published to npm apart from the app, each
at a version of its own, by pushing a tag: `client-vX.Y.Z` or `plugin-sdk-vX.Y.Z`.
[publish-packages.yml](../.github/workflows/publish-packages.yml) checks that the version is the one the package's
`package.json` holds, builds and tests the package, and publishes it with provenance. It holds no npm token: npm's
trusted publishing lets that workflow, in this repository, publish the package.

1. Bump `version` in `packages/<name>/package.json`, and put the new version's entry at the top of
   `packages/<name>/CHANGELOG.md`, under a heading that is the version alone (`## X.Y.Z`). For the client, bump
   `CLIENT_VERSION` in `packages/client/src/client.ts` too: it is the version the client tells the Host, and the
   client's tests, which run before the publish, hold it to the package's.
2. Commit, and push the tag:
   ```bash
   git tag client-v0.1.1
   git push origin client-v0.1.1
   ```
3. Check the `Publish packages` run under **Actions**, and the version on npmjs.com.

Publish the plugin SDK **before** an app release whenever its version changed since the last one. `astera plugins
init` pins the SDK version the app was built with (`packages/plugin-sdk/package.json`), so an app released before that
version is on npm writes plugin folders whose `npm install` fails.

Run the workflow by hand (**Actions**, **Publish packages**, **Run workflow**) to try every step for one package: it
ends with `npm publish --dry-run` and publishes nothing. GitHub offers that for a workflow on the default branch,
main, only, and runs it from the branch you pick there. npm refuses even a dry run of a version it already holds, so
for one (between releases, the version `package.json` holds) the try stops at the tarball, `npm pack --dry-run`, and
says so. To try the publish itself, bump the version on a branch, push it and run the workflow from that branch:

```bash
gh workflow run publish-packages.yml --ref my-branch -f package=client
```

### The first publish, and trusted publishing

npm lets a workflow publish a package only once the package exists, so the first version of each was published by
hand, by an owner of the `astera-app` organization on npm, from a clone with its dependencies installed
(`npm ci --ignore-scripts`). Each `npm publish` builds the packages first (`prepublishOnly`), and asks for the
account's two-factor authentication, in the browser or with a code:

```bash
npm login
cd packages/client
npm publish
cd ../plugin-sdk
npm publish
```

Then, on npmjs.com, in each package's **Settings**, under **Trusted Publisher**, choose GitHub Actions and enter:

| Field | Value |
|---|---|
| Organization or user | `parsingk` |
| Repository | `Astera` |
| Workflow filename | `publish-packages.yml` |
| Environment | none |

The workflow's publish of a package without it is refused. The same page can then require two-factor
authentication and disallow tokens: trusted publishing still works, an owner can still publish by hand with
two-factor authentication, and no token can publish.

## Windows code signing (SignPath)

The workflow has a built-in signing path modelled on how [Orca](https://github.com/stablyai/orca)
signs its Windows releases: artifacts are submitted to [SignPath.io](https://signpath.io), with the
certificate provided by the SignPath Foundation's free open-source program.

**It is fail-open.** With no SignPath configuration present, the signing steps are skipped and the
release ships unsigned, so a fork or a fresh clone builds exactly as before. Once the configuration IS
present, it turns fail-closed: any signing failure fails the release rather than shipping a
half-signed build.

### How it signs

1. The app is built first, and every `.exe`/`.dll`/`.node` in the unpacked directory that does not
   already carry a valid Authenticode signature is zipped and submitted as one signing request.
   Files already signed by their vendor (Microsoft's conpty binaries, for instance) are left alone.
2. The NSIS installer is then assembled **from the signed files** (`--prepackaged`), and submitted as
   a second signing request.
3. Signing changes the installer's bytes, so `scripts/patch-update-feed.cjs` regenerates the
   `.blockmap` and rewrites the sha512/size in `latest.yml`; otherwise electron-updater would
   download the signed installer and reject it against the stale hash.

Step 1 also produces an installer that step 2 throws away, and that waste is deliberate: **do not
add `--dir` to skip it.** electron-builder writes `resources/app-update.yml` from `onAfterPack`, and
only when the build carries an nsis target; a `--dir` build's target is `dir`, and `--prepackaged`
skips packing entirely, so with `--dir` in place neither step ever wrote the file. `electron-updater`
reads it to learn which repository to check, so without it every update check fails with `ENOENT`,
which is exactly what shipped in the Windows builds of v1.0.0 through v1.1.0.

Signing policies usually require a **manual approval per request**: the workflow waits (up to an hour
per request) while you approve it in the SignPath dashboard.

### Enabling it

Apply at [signpath.org](https://signpath.org/apply). The Foundation requires the project to already
be released, so this happens *after* the first public release. Note that the certificate names
**SignPath Foundation** as the publisher, not the repository owner.

Before applying, the Foundation's [conditions](https://signpath.org/terms.html) require a published
code signing policy naming the team roles and the certificate issuer: that is
[code-signing.md](code-signing.md), linked from the README's Install and Documentation sections
under the exact term *Code signing policy*. Multi-factor authentication must be on for every team
member's GitHub and SignPath account. Once approved:

1. Credit the sponsor in the README, as the conditions require: *Windows code signing provided by
   [SignPath.io](https://signpath.io), certificate by [SignPath Foundation](https://signpath.org)*.
   Drop the "is being set up" wording in the Install section at the same time.
2. In SignPath, create a project with two artifact configurations, `windows-binaries-zip` (a zip
   container, deep-signing the PE files inside) and `windows-installer` (a single PE file), and a
   `release-signing` policy. Connect the GitHub repository as the trusted build system.
3. In the GitHub repository settings, add:
   | Kind | Name | Value |
   |---|---|---|
   | Secret | `SIGNPATH_API_TOKEN` | API token from SignPath |
   | Variable | `SIGNPATH_ORGANIZATION_ID` | from the SignPath organization page |
   | Variable | `SIGNPATH_PROJECT_SLUG` | the SignPath project slug |
   | Variable | `SIGNPATH_POLICY_SLUG` | optional; defaults to `release-signing` |
4. Cut a release as usual. The signing steps engage on their own once the secret and the
   organization id are both present.

Known limitation: the uninstaller embedded inside the NSIS installer is generated during packaging
and stays unsigned: signing it would require a certificate on the build machine itself.

## macOS releases

### Code signing and notarization (Apple Developer ID)

Same fail-open shape as the Windows SignPath step: with no secrets present, the build ships without
a Developer ID; once you add them, the workflow turns fail-closed and a signing or notarization
failure fails the release rather than shipping a half-signed build.

**Where it differs from Windows, and why it matters more here:** on macOS, signing is not optional
the way it is on Windows. `electron-updater`'s macOS update path (Squirrel.Mac) refuses to install an
unsigned update onto a running app, so **shipping without a Developer ID means no auto-update at
all**; only a manual dmg download works. Windows SmartScreen is just a first-run speed bump by
comparison.

**The fail-open path is ad-hoc signed, not unsigned.** Apple Silicon refuses to execute arm64 code
carrying no signature at all (a kernel check with no Gatekeeper-style override), so a package with
no signature would fail to open on every arm64 Mac rather than merely warn on first launch. The
workflow passes `-c.mac.identity=-` on that path to get an ad-hoc signature, and verifies it
survived the build. Note that electron-builder signs ad-hoc *only* when the identity is explicitly
`-`; leaving it unset makes it skip signing altogether with nothing but a warning in the log.

Ad-hoc buys a launchable package, not a releasable one. Gatekeeper still blocks the first launch
(**System Settings → Privacy & Security → Open Anyway**; the Control-click → **Open** shortcut was
removed in macOS 15 Sequoia), the signature cannot be notarized, and auto-update stays off. Ship
that path as a pre-release, not as `--latest`.

Required secrets:

| Name | Value |
|---|---|
| `APPLE_CSC_LINK` | base64 of the Developer ID Application `.p12` (`base64 -i cert.p12`) |
| `APPLE_CSC_KEY_PASSWORD` | the password for that `.p12` |
| `APPLE_API_KEY_P8` | the contents of an App Store Connect team API key, the `AuthKey_<id>.p8` file as it is |
| `APPLE_API_KEY_ID` | that key's Key ID |
| `APPLE_API_ISSUER` | the Issuer ID shown above the team keys |

The certificate must be a **Developer ID Application** type. `Apple Development` and `Mac App
Distribution` certificates cannot sign builds distributed outside the App Store.

Notarization signs in with an **App Store Connect API key**, not an Apple ID and app-specific
password. An app-specific password also opens the account's iCloud mail, contacts and calendars to
whoever holds it; a team key with the Developer role reaches only the developer team and can be
revoked on its own. To make one: App Store Connect → **Users and Access** → **Integrations** →
**App Store Connect API** → **Team Keys** (the first time, the Account Holder presses **Request
Access** there) → `+`, any name, Access **Developer**, then **Download API Key**. The `.p8` can be downloaded only once, so keep a copy with the `.p12`. The Key ID is in the
key's row and the Issuer ID above the table. It has to be a team key: electron-builder needs the
Issuer ID, which an individual key does not have.

Setting the secrets from a terminal keeps the values out of shell history and out of any log:

```bash
base64 -i DeveloperID.p12 | gh secret set APPLE_CSC_LINK
gh secret set APPLE_CSC_KEY_PASSWORD          # prompts
gh secret set APPLE_API_KEY_P8 < AuthKey_XXXXXXXXXX.p8
gh secret set APPLE_API_KEY_ID                # prompts
gh secret set APPLE_API_ISSUER                # prompts
```

The workflow writes the key to the runner's temp folder for the build (electron-builder takes it as a
file path, `APPLE_API_KEY`) and deletes it when the step ends. Signing is attempted once
`APPLE_CSC_LINK` and `APPLE_API_KEY_P8` are both set; with either of the other two missing,
electron-builder refuses to notarize and the build fails, as fail-closed should.

Notarization is a round trip to Apple's servers and takes 5-20 minutes; it is normal for the
`macos` job to run long while it waits.

To build a signed and notarized package locally, with the Developer ID certificate in the login
keychain (electron-builder finds it there) and the API key stored once as a notarytool profile so it
is not passed around in the environment:

```bash
xcrun notarytool store-credentials astera-notary \
  --key AuthKey_XXXXXXXXXX.p8 --key-id XXXXXXXXXX --issuer <issuer-id>
npm run build && APPLE_KEYCHAIN_PROFILE=astera-notary npx electron-builder --mac --publish never
```

To verify a build locally:

```bash
spctl -a -vvv -t install dist-installer/mac-universal/Astera.app
```

Expect `accepted` and `source=Notarized Developer ID` in the output.

### Verifying the first macOS release

The first time you push a tag after this workflow change, check the following in order.

1. Bump `version` in `package.json`, commit, push main, then `git tag vX.Y.Z && git push origin vX.Y.Z`
2. In Actions, confirm all five jobs (`validate`, `windows`, `macos`, `linux`, which expands into
   `build` and `verify`, and `publish`) go green. It's normal for `macos` to take 5-20 minutes
   waiting on notarization.
3. On the release page, confirm all 12 assets are attached:
   `astera-X.Y.Z-setup.exe`, its `.blockmap`, `latest.yml`,
   `astera-X.Y.Z-universal.dmg` and `Astera-X.Y.Z-universal-mac.zip`, a `.blockmap` for each,
   `latest-mac.yml`, `astera-X.Y.Z-x86_64.AppImage`, `astera-X.Y.Z-amd64.deb`, `latest-linux.yml`,
   and `policy.json`. (This list read "7 assets" before the Linux job existed, and was already two
   short then: the two macOS `.blockmap` files were missing from it.)
4. **Actually verify auto-update.** With the previous version installed and running on macOS, launch
   it and an update notice should appear; accepting and restarting should land on the new version. If
   this step fails, the cause is almost always signing, because Squirrel.Mac refuses unsigned updates.

   **Except across the switch to a Developer ID.** Squirrel.Mac checks the new build against the
   running app's designated requirement, and an ad-hoc app's requirement is a list of its own
   cdhashes, which no other build can meet, not even a Developer ID one. So the first signed release
   still goes through the manual install (the app offers it once Squirrel refuses,
   `src/main/manualInstall.ts`), and auto-update can be checked from the first signed release to the
   second.

### A locally built dmg cannot tell you whether Gatekeeper is happy

macOS only runs its first-launch check on files carrying `com.apple.quarantine`, and that attribute is
put there by whatever downloaded the file. A dmg you built yourself has never been downloaded, so it
does not have it, and the app installed from it opens straight away no matter how it is signed. **"It
launched on my machine" therefore proves nothing about what a user will see.**

Check the signature itself instead, which is independent of quarantine:

```bash
spctl -a -vvv -t exec /Applications/Astera.app
```

An ad-hoc build (the unsigned release path) is *expected* to report `rejected` here; a notarized one
reports `accepted` with `source=Notarized Developer ID`.

To rehearse the actual first-launch experience, put the attribute on by hand:

```bash
xattr -w com.apple.quarantine "0083;00000000;Safari;" /Applications/Astera.app
open /Applications/Astera.app
```

Note that `xattr -cr`, the workaround the README gives users, strips every extended attribute; it was
measured not to disturb the ad-hoc code signature, and the app still launches and verifies afterwards.

### What a release waits for

Nothing is attached to a release page until every job here is green. A failure stops the whole release, the Windows and
macOS files with it, and there is no switch past one: fix what it found, or take a wrong check out in a commit.

The Linux packages ([linux-package.yml](../.github/workflows/linux-package.yml)), on every CI run as well as at a release.
A CI run also plays the app itself on a remote, from Linux and Windows (`scripts/app-check/flow.mjs`), and from macOS
only when it is asked to (`app-macos`: `gh workflow run ci.yml --ref <branch> -f mac_app=true`); a release does not do that again, since it is built from what CI passed.

| Job | What it holds the packages to |
|---|---|
| `build` | the packages, their feed and their sums against each other, and the Host package's SBOM against what it ships |
| `verify` | both debs install in clean containers, the Host package's by the commands docs/remote-runtime.md gives, which refuse one with a byte changed; every ELF file finds its libraries; and the installed app runs what it holds ([packaged-app.mjs](../scripts/packaged-app.mjs), below) |
| `service` | the Host package under a real systemd, on Ubuntu 22.04 and 24.04: turned on, logged out of, killed, rebooted, changed to a newer version with a Job at work, refused as an older one, gone back from, removed; and the last release's records opened by the next version, and this build's as they will be once it is the last release |
| `windows-client` | a real Windows pairs over SSH with an Ubuntu in WSL2 and works on it: files, Git, a Job, a lost link, a reboot, a changed host key |
| `not-x64` | a real ARM computer is told that the package is for x64 |

The jobs of a release alone ([release.yml](../.github/workflows/release.yml)):

| Job | What it does |
|---|---|
| `windows`, `macos` | build and sign the app, then run what was packaged ([packaged-app.mjs](../scripts/packaged-app.mjs), below) |
| `sign-linux` | signs the Host package's `SHA256SUMS` |
| `check` | every file there and none beside, each feed against the bytes it names, the sums, and the signature by `docs/keys/astera-linux-signing.asc` alone ([release-assets.mjs](../scripts/release-assets.mjs)); the two jobs below take only the files it names by hash |
| `attest` | a public statement, signed through GitHub, of which commit and workflow each file came from, and of what is in the Host package |
| `publish` | makes the draft, compares GitHub's digest of each file with the one that was checked, and only then makes it public |

`packaged-app.mjs` is run by the packaged app's own executable, on all three systems. Every program the build makes must be
in the app, and on Windows every file the Host runtime lists. Then a Host is started from that app and must run from the
program it should, a terminal must open, and the ACP adapter must answer. It uses a profile and a home of its own, so it
can be run on your computer beside your Astera, on a build made with `npm run dist` or on an installed one:

```bash
ELECTRON_RUN_AS_NODE=1 dist-installer/win-unpacked/Astera.exe scripts/packaged-app.mjs                      # Git Bash
ELECTRON_RUN_AS_NODE=1 dist-installer/mac-universal/Astera.app/Contents/MacOS/Astera scripts/packaged-app.mjs
ELECTRON_RUN_AS_NODE=1 /opt/Astera/astera scripts/packaged-app.mjs
```

To run the Linux ones on a branch before there is a tag:

```bash
gh workflow run linux-package.yml --ref <branch>
gh workflow run linux-package.yml --ref <branch> -f app=true   # and the app on a remote
```

A failed scenario prints what it expected, what came, and the logs of the machine it ran on; the logs are also kept with
the run as `check-logs-…`. A line that says `the network step … failed 3 times` is a download, not the product: run the
failed jobs again within a day, and the whole run again later, since the built files are kept for one day. The Jobs in these checks are done by a small program that stands in for Claude
(`scripts/release-check/agent.mjs`), so they sign in nowhere and cost nothing. The scenarios themselves are listed in
`scripts/release-check/service.mjs` and `windows.mjs`; one that does not run counts as failed.

## Linux releases

The `linux` job is a call into
[`.github/workflows/linux-package.yml`](../.github/workflows/linux-package.yml), which builds the
AppImage and the deb and attaches them together with `latest-linux.yml`, and the Host package beside
them. The AppImage and the app's deb are not signed: no Linux counterpart to SignPath or to a
Developer ID exists for this project, and that distribution channel does not expect one. The Host
package's `SHA256SUMS` is, by `release.yml`'s `sign-linux` job with the key in the repository secrets
`LINUX_GPG_PRIVATE_KEY` and `LINUX_GPG_PASSPHRASE`; without them a release ships the sums alone. The
key expires on 2028-12-23, and an expired key signs nothing: a release then stops at `sign-linux`. A
new key goes into both secrets, `docs/keys/`, `SIGNING_KEY` in `scripts/release-assets.mjs` and the
install page (`docs/remote-runtime.md`); `check` refuses a release signed by another than those name.

It is a callable workflow of its own rather than a job inline in `release.yml` because **release.yml
runs only on a tag**: a job written inline there cannot be tried until the release that depends on it
is already being cut. `gh workflow run linux-package.yml --ref <branch>` rehearses the same file the
tagged run calls, and every CI run calls it too.

Three things in it are load-bearing:

- **The glibc floor is pinned by `container: ubuntu:22.04`, not by the runner label.** The build
  host's glibc becomes the artifact's floor, so the pin is what makes the declared floor (Ubuntu
  22.04 / Debian 12) true rather than accidental, and an image pin, unlike `runs-on: ubuntu-22.04`,
  does not expire when GitHub retires a runner image. Never swap it for a bare `ubuntu-latest` host:
  that raises the floor silently, with the build green.
  [ADR-001](../knowledge/decisions/ADR-001-linux-support-floor.md) carries the measurement, the
  `libc6 (>= 2.35)` bound that is the other half of the guarantee, and why moving the pin *up* is not
  an option while Debian 12 is supported.
- **The build and the check are two jobs.** The check is `docker run`, which needs the host's Docker
  daemon, and a job-level `container:` is not given the socket.
- **The freshly built deb is installed into clean `ubuntu:22.04` and `ubuntu:24.04` containers, and
  every ELF object it lays down is checked with `ldd`.** A Linux build that produces something nobody
  can start is otherwise a perfectly green build. That has happened twice here, both times silently:
  the deb installed cleanly and the app died before any JavaScript ran.

## Notes

- Until SignPath is enabled, the installer is unsigned and Windows SmartScreen warns on first run
  (`More info` → `Run anyway`). Auto-update integrity does not depend on signing: it is verified
  against the sha512 in `latest.yml`.
- `build/icon.ico` and `build/icon.icns` are committed rather than generated in CI, because
  `scripts/gen-icon.ps1` uses System.Drawing and only runs on Windows, and `scripts/gen-icon-mac.sh`
  uses `sips`/`iconutil` and only runs on macOS. Since neither script can run on the other platform,
  and CI never runs both, both scripts' output has to be committed by whoever regenerates it.
