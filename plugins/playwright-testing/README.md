# Playwright Testing

An official Astera plugin: list, run and read the open project's own Playwright tests. Results per test with their
errors, screenshots and traces, the failed ones run again, every run recorded with the commit it ran on, and Chromium
installed for Playwright only after you approve it.

## What it does

- Finds the project's Playwright config (`playwright.config.ts`, `.js`, `.mjs`, `.cjs`, `.mts` or `.cts`) in the
  project's folder, or in a folder inside it you pick ("Another folder…"), and the project's own `@playwright/test`
  from that folder up. The bar shows the folder, Playwright's version and where it was found, and Node's version.
- **The tests** as a tree: files, then `describe` groups, then tests, each with its status in the run shown and its
  time, the project as a chip when the config has more than one. A search over titles and files, and a filter: All,
  Failed, Passed, Skipped, Flaky.
- **Running**: Run all, **Run failed** (the folder's last run's failed tests again), and ▶ on a file, a group or a test
  to run only those (a test in its own project when the config has several). While a run runs, the line at the bottom
  says how many tests are done, the time and **Cancel**; **Output** shows what Playwright prints. Results arrive when the
  run ends.
- **A test's result**: its error with its place in the project, every attempt when it was retried, its screenshots
  (larger on a click), and **Open trace**, which opens the trace in Playwright's own trace viewer.
- **Every run is recorded**: when it ran, what it ran, the commit and whether the folder had uncommitted changes, and
  its counts. A run made on a commit other than the folder's current one is marked "older code". The last ten runs are
  kept (see Where runs go), and **Runs** shows any of them again.
- A run goes on when you close the panel. Open it again, as a tab or in the sidebar, and it shows the run's progress
  and output so far, and its results when it ends. A run another view of the panel started shows in this one too.
- When Playwright's browser is missing, it says so and offers **Install Chromium** (see The browser install).
- **Where things open**: in the sidebar a click on a test shows its result in a tab, the same tab for the next one; the
  folder, the tests, the runs and the output stay in the sidebar. The whole panel side by side opens as a tab from the
  command "Open Playwright Testing" or the button on the sidebar's title row. On an Astera older than 1.5.12 the sidebar
  draws it all.
- Speaks English, Korean, Japanese and Spanish, following Astera's language.

## What it does not do

- **No completion check of its own.** A Task's check is Astera's own run configuration with a JUnit report, below in
  "The Tests tab and a Task's check": the same tests, the same report, and the place of each failure, without a second
  way to run them that could disagree with the first.
- No codegen, no recording, no editing of the config or the tests, no other test runner.
- No HTML report (Playwright's `html` reporter is not used by its runs) and no upload of results anywhere.
- It never downloads Playwright itself (`npx`): a project without `@playwright/test` is told the command to add it.

## Trust level

Playwright Testing is **trusted code**: it has a host program, which runs the project's own Playwright with the `node`
on your PATH, as you. **Listing tests already runs code**: Playwright loads the config and every test file to list
them, and running starts the config's web server and its tests, all with your permissions. So before the first list
or run in a folder the panel asks once ("Listing and running tests runs this folder's Playwright config and test code
with your permissions"), shows the folder, and keeps your answer for that folder. Cancel lists nothing.

What the host program does: it runs `node <the project's @playwright/test/cli.js> …` with a list of arguments and never
through a shell; checks every value the panel sends before it reaches a command (a folder must lie inside the open
project after following links; a test, a group or a file must be a file and a line Playwright listed for the folder,
and becomes the absolute path of the file, regex-escaped and ended, with an integer line; a project must be one the
config names; a run after the config changed waits for the folder to be listed again); gives every process a time
limit; runs one test run or install at a time; and ends what a run started when it stops one. On Windows that is the
whole process tree (`taskkill /T /F`: Playwright, its workers, its browsers and the config's web server, checked). On
macOS and Linux it first asks Playwright to stop (SIGINT, as Ctrl+C, on which Playwright ends its workers and the web
server it started in a process group of its own), then ends the run's process group 3 and 6 seconds later; that order
is tested, but was not run against a real Playwright on macOS or Linux. The permissions below are what the plugin asks
Astera for, not a limit on what its host program could do.

## What it asks for, and why

| Permission | Why |
|---|---|
| `panels.register` | its panel |
| `commands.register` | the command "Open Playwright Testing" |
| `workspace.read` | the open project's folder, where it looks for the config and the tests |

It asks for no network, file or secret permission.

## Which computer

The plugin runs tests on the computer its Astera Host runs on, with that computer's `node`, the project's own
Playwright and the browsers Playwright installed there. A project whose folder is not on this computer (one on another
Runtime) is said to be elsewhere, and nothing runs.

## Where runs go

Each run writes its report, its screenshots, traces and other artifacts into a folder of the plugin's own:
`<your temporary folder>/astera-playwright-testing/<run id>/`, never into the project (a run leaves no `test-results`
or `playwright-report` behind). The folder also holds the run's record (`run.json`) and a marker file that names it;
the newest ten runs are kept, and an older run's folder is removed only when its marker names it. The
`astera-playwright-testing` folder must be a folder of your own, not a link (and on macOS and Linux one you own); the
plugin makes it, and every run folder, readable only by you there. Cleaning the temporary folder removes the history;
turning the plugin off or removing it does not, so remove that folder by hand if you want them gone.

Screenshots and traces show your application's pages and can hold personal data, cookies or tokens. They stay on this
computer: the panel reads an image a result attaches (Playwright's screenshots, `toHaveScreenshot`'s actual and diff
images) only from inside its run's folder, only as a PNG or JPEG of at most 5 MiB, and a trace only as a `.zip` there;
nothing is sent anywhere.

From the config, only project names, each project's base address when it is `http` or `https` (without a user,
password, query or fragment it may hold), and the config file's name reach the panel. Its `use` (headers,
credentials, storage state) and `metadata` stay in the host program.

## The browser install

When a run fails because Playwright's browser is not installed, the panel names the missing file and offers **Install
Chromium**. It first asks Playwright what it would install (`playwright install --dry-run chromium`) and shows each
download and the folder it goes to, and installs only after you click Install, with the project's own Playwright
(`playwright install chromium`, at most 30 minutes, its output in **Output**). Playwright downloads from its own
servers: measured with Playwright 1.65.2 on Windows, 333 MiB (Chrome for Testing 207.3, its headless shell 123.8,
FFmpeg 1.6, Winldd 0.1), which took 745 MB on disk. Only Chromium is offered; for Firefox or WebKit the panel shows
Playwright's message and the command to run in a terminal.

## Addresses outside this computer

Before a run, the panel looks at each project's base address (`baseURL`). One that is not this computer or its local
network (`localhost`, names ending `.localhost` or `.local`, `127.0.0.0/8`, `::1`, `10.0.0.0/8`, `172.16.0.0/12`,
`192.168.0.0/16`, `169.254.0.0/16`, `fc00::/7`, `fe80::/10`) is named in a question first: the address of the one
project a test runs in, or of every project; "Don't ask again for this folder" keeps those addresses for that folder.
When the config file changed since the tests were listed (an agent or a pull edited it), the run waits and the folder
is listed again, so the question sees the config as it is. A test can still reach any address it names itself, and a
base address moved into a file the config imports is seen only at the next list: the panel sees only the config's base
address.

## The Tests tab and a Task's check

Astera's own run configuration puts the same tests in the **Tests** tab and makes them a Task's check (Playwright's
JUnit report, which Astera reads). In **Run configurations**, add a **Node.js** configuration:

| Field | Value |
|---|---|
| File | `node_modules/@playwright/test/cli.js` |
| Arguments | `test --reporter=junit` (add `--config e2e/playwright.config.ts` for a config in a folder) |
| Environment variables | `PLAYWRIGHT_JUNIT_OUTPUT_FILE=test-results/junit.xml` and `PLAYWRIGHT_JUNIT_INCLUDE_PROJECT_IN_TEST_NAME=1` |
| Test report | JUnit XML, report path `test-results/junit.xml` |

Run it from the Run panel and its results show in the Tests tab, each failure with its place (`tests/basic.spec.ts:13`)
in Problems. `PLAYWRIGHT_JUNIT_INCLUDE_PROJECT_IN_TEST_NAME=1` names a test of each project apart (`[desktop] passes`,
`[mobile] passes`); without it, a config with two projects shows each test twice under one name. Name the configuration
in a Task's checks and a failing test comes back to the Task with its place.

What this does not do: it installs neither `node_modules` nor browsers in a Task's worktree (add a step before it, such
as a `beforeLaunch` configuration running `npm ci` and `npx playwright install chromium`, or the check fails before
any test runs), and it keeps no test out by itself: keep tests that reach a production service out of a Task's check
with `--grep-invert @prod` or a project of their own.

## Limits

- Listing has 2 minutes, a test run 2 hours, the install 30 minutes; Playwright's version, `git` and the install's dry
  run 12 seconds each (an Astera panel call has 15). One test run or install at a time; listing may run beside one.
- A list shows at most 20,000 tests and says so past that. An error is cut at 8,000 characters, the output kept is the
  last 64 KiB.
- A screenshot is shown up to 5 MiB; at most three trace viewers are open at once, and they close when the plugin
  stops. Open trace starts Playwright's trace viewer (`playwright show-trace`), a window of its own with the browser
  Playwright finds: its own Chromium, or the installed Google Chrome when that is missing.
- Results arrive when a run ends, from Playwright's JSON report. A run cancelled on Windows is ended at once
  (`taskkill /T /F`) and has no report, so it shows no result per test.
- Playwright 1.44 or newer (the first with `--last-failed`, which Run failed uses). An older one is said to be too old.
- A test is told apart by its file, its titles and its project; Playwright's `repeatEach` repeats share one result. A
  title is shown up to 1,000 characters.
- A run ends 2 seconds after Playwright's own process exits, even if something it started still holds its output.
- Output shows the end of what Playwright printed, as much as fits one message (up to 64 KiB is kept); a run's record
  in the Runs list carries the first part of its error, the run itself the rest.

## What was verified, and against what

On 2026-12-06, on Windows 11 with Node.js 24.22.1, Playwright 1.65.2 and Chromium 159 (Chrome for Testing
159.0.8154.6), from a development build of Astera on a scratch profile, against a fixture project made for the run (a
local web server on `127.0.0.1:4791`; tests that pass, fail with a screenshot and a trace, time out, are skipped, are
flaky and have a Korean name; a two-project config, a config that throws, a test file that throws and a config whose
base address is `https://staging.example.invalid`), with Playwright's browsers in a folder of the run's own:

- the panel in the sidebar and as a tab, in Korean and in English, in Umbra and Sirius; the folder's question (Cancel
  lists nothing, Allow lists six tests, the next open does not ask);
- Run all (2 passed, 1 failed, 1 timed out, 1 flaky, 1 skipped) leaving `git status` clean; the failed test's error,
  place, two attempts and screenshots; Run failed running exactly the two failed tests; ▶ on a test, a group and a
  file, and on a test of one of two projects (`--project=mobile`);
- Cancel during a run (on Windows): no Playwright, worker, browser or web server process left 5 seconds later, the port free, the
  record cancelled, the next run started; the panel closed during a run and opened again (its progress, output and
  results), and a second view following a run the first started;
- the browser missing, the install's question (Cancel installing nothing), Install downloading into that folder and
  the next run passing; the staging config's question (Cancel running nothing); the broken config's and the broken
  file's errors with their places;
- a run with an uncommitted file saying so, and marked "older code" after a commit; eleven runs leaving ten, an older
  run's folder removed and two folders that were not the plugin's left as they were;
- the run configuration above in the Tests tab (the two projects apart, failures in Problems at
  `tests/basic.spec.ts:13`), and as a Task's check in a Job with a stand-in worker: the Task failed with diagnostics
  `tests/basic.spec.ts:13` and `:18`;
- updating the plugin with its answers kept, and removing it with its data.

Checked only by its command, not on screen: Open trace started `playwright show-trace` with the run folder's trace, and
its viewer was not left open on screen. Checked only in tests: three viewers at most, viewers and runs ended when the
plugin stops, a report that names a file outside its run folder, a report older than its run, Playwright older than 1.44.

## License

Apache-2.0. See [LICENSE](LICENSE).
