# Trivy Security Scanner

An official Astera plugin: a completion check that scans a Task's folder for vulnerable dependencies with your own
Trivy and fails the Task only on the vulnerabilities the Task brought, against a vulnerability database you update on a
press. A panel shows Trivy, its database, a scan of the project and its ignore entries.

## What it does

- **The completion check.** Add `plugin:@astera-app/trivy-check` to a Task's checks. The check scans the Task's folder
  with `trivy fs --scanners vuln` and never downloads anything (`--skip-db-update`, `--skip-java-db-update`,
  `--offline-scan`). It asks Trivy for every severity and judges the threshold itself, reads no Trivy configuration
  file (`--config=`) and passes on none of your `TRIVY_` variables but `TRIVY_CACHE_DIR`. When Astera recorded the
  Task's base commit, that commit's files are written from git's objects to a temporary folder (`git ls-tree` and
  `git cat-file`, so the repository is never changed; a file kept with Git LFS stays its pointer, links and submodules
  are left out) and scanned the same way, and a finding counts only when the base had no finding of the same
  vulnerability, package and file. Findings the base already had never fail the Task; the summary counts them and names
  up to five. Without a base the whole folder is judged, and the summary says so.

  | Trivy says | The check |
  |---|---|
  | nothing counted at or above the threshold (HIGH by default) | passed |
  | something counted at or above it | failed, with up to 20 findings, the worst first: id, package, installed and fixed version, the file |
  | Trivy not found, or a version it refuses (below) | unknown |
  | no database, or one older than your limit (7 days by default, 1 to 30) | unknown: press Update in the panel |
  | a dependency file in the folder it could not read (a package-lock.json, Pipfile.lock or poetry.lock that does not parse) | unknown, naming the file |
  | a scan that failed, timed out (10 minutes a scan) or was cancelled, a base that could not be exported (5 minutes) | unknown |
  | the folder cannot be read | error |

  The summary names the Trivy version, the database's version and update time, the commit and whether the folder had
  changes in no commit, the threshold and the ignore entries used and not used. A dependency file the base's copy could
  not be read from is named, and its findings count as the Task's. An unreadable file under `node_modules` is not
  counted: packages ship broken files as test data, and Trivy reads a project's packages from its lockfile.
- **Ignore entries are yours, not the Task's.** Only `.trivyignore.yaml` as committed in the Task's base counts, read
  with git from that commit and handed to both scans as a temporary file. An entry counts only with a `statement` (why
  the risk is accepted) and an `expired_at` later than today (an entry expiring today no longer counts); one missing
  either is not honoured and is named. Entries the Task added or changed in its folder are named and never honoured.
  Without a base no entry is honoured. The plain `.trivyignore` file is never read. The file is read as the part of
  Trivy's format for vulnerabilities (a list with `id`, `paths`, `purls`, `statement` and `expired_at`); its sections for
  misconfigurations, secrets and licenses are passed over. A file with any other section, or larger than 256 KiB, is
  not read, and the summary says so.
- **The panel.** Trivy's version and where it is; the database's age, with **Update database**, which says first how
  much it downloads and from where, then runs `trivy fs --download-db-only` with Trivy's own cache (one at a time, and
  it can be cancelled); **Scan now**, the check's scan of the project, compared with the last commit when the folder has
  changes in no commit, its findings by severity; the ignore entries with why each is or is not honoured. In the sidebar
  it shows the counts and the verdict, and **Show results** opens the findings and the ignore entries in a tab; the whole
  panel in one opens as a tab from its command or the button on the sidebar's title row. On an Astera older than 1.5.12
  the sidebar draws it all. Four languages, the app's look.

## The Trivy it needs

Your own Trivy: `trivy` on PATH, or the absolute path you set in the plugin's **Trivy** setting (a path that is not a
program finds nothing, rather than another Trivy). It runs Trivy **0.77.0** or newer. **0.69.4** is refused by name: its
release binaries were replaced with malicious ones on 2026-03-19 ([GHSA-69fq-xp46-6x23](https://github.com/aquasecurity/trivy/security/advisories/GHSA-69fq-xp46-6x23),
CVE-2026-33634). Install Trivy from its own release page and check the file against the release's checksums.

## The database

Trivy keeps its vulnerability database in its own cache (`TRIVY_CACHE_DIR`, or Trivy's default). It is updated only
when you press Update in the panel: about 151 MB downloaded from `mirror.gcr.io/aquasec/trivy-db`
(`ghcr.io/aquasecurity/trivy-db` when that fails), about 2 GB once unpacked. A check never updates it, so a check can
answer that it cannot tell when the database is older than your limit.

## What a clean result does not mean

It means Trivy found no known vulnerability at or above your threshold in the dependencies it read, against a database
of a given day. It says nothing about your own code, secrets, configuration, licenses, container images or anything
Trivy does not read. A vulnerability published after the database's date is not known to it.

## What it asks for, and why

| Permission | Why |
|---|---|
| `panels.register`, `commands.register` | The panel, its sidebar view and the command that opens it |
| `workspace.read` | The panel knows its project, to scan it |

No network permission: the plugin itself reaches nothing. Trivy downloads its database, and only on Update.

## Trust level

Trusted: it has Host code, which runs on your computer with your rights, as every plugin with Host code does. It runs
trivy and git with argument lists and no shell, with none of Astera's own variables, a time limit, and the whole
process tree ended on timeout or cancel.

## Data it keeps

Your three settings. The last scan of a project lives only while the plugin runs. The temporary folders of a check or
a scan (the base's export and the ignore file) are removed after it, also on failure and cancel; one left by a plugin
that stopped mid-way is removed the next time the plugin starts, once it is a day old.

## What was verified, and against what

- Unit tests with fakes of Trivy and git, and real git repositories for the export (86).
- A real run on 2026-12-07 with Trivy 0.77.0 for Windows (the release's zip, its sha256 checked against the release's
  checksums file), a scratch cache, and fixture repositories:
  - Update database from the panel on a hidden desktop: done in 44 seconds; the only address Trivy reached was
    `mirror.gcr.io:443`, recorded by a local proxy; `trivy fs --download-db-only` takes no folder.
  - The check, through the plugin's own `runCheck` in a harness with real Trivy and git, every connection refused by
    a local proxy (none was tried): a Task that added minimist 1.2.5 over a base with lodash 4.17.20 failed on
    minimist's CRITICAL only, the base's three findings named and not counted; the same with the lockfile in a folder
    with a Korean name; an ignore entry with a statement and an expiry honoured, one without both named, one the Task
    added named; without a base the whole folder judged; a clean repository passed; a database dated ten days back
    answered unknown; a package-lock.json, Pipfile.lock or poetry.lock that does not parse answered unknown naming it
    (Trivy itself skips such a file and passes, saying so only in a debug line); a package.json under `node_modules`
    that does not parse did not.
  - Scan now in the panel, Korean and English, Umbra and Sirius: findings by severity, those of the uncommitted change
    marked new, the ignore entries with their reasons.
- Not run: Trivy on macOS or Linux, the ghcr.io fallback, a large repository's scan time.
- Known limits: Trivy reads some lockfiles leniently (a Gemfile.lock that does not parse gives no
  error), so the check cannot name them and passes. A jar is identified only from the `pom.properties` inside it,
  since the Java database that would look it up by its digest is never downloaded; a jar without one is not checked,
  and the check does not say so.

## License

Apache-2.0
