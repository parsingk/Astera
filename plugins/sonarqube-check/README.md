# SonarQube Quality Gate

An official Astera plugin: a completion check that passes a Task when SonarQube's quality gate passes for the analysis
of the Task's commit. Add `plugin:@astera-app/sonarqube-check` to a Task's checks, and Astera asks it when the Task is
done.

## What it does

- Finds the project: `sonar.projectKey` in the `sonar-project.properties` at the top of the Task's folder, so each
  project is judged against its own SonarQube project; the **Project key** setting when that file names none.
- Waits for SonarQube's analysis of the Task's commit (`git` HEAD of the folder the checks run in), looking through the
  project's 20 newest analyses. Until one is there it answers "pending", asking again after 15 seconds, then twice as
  long each time, up to 2 minutes.
- Judges that analysis, not the newest one: a later push that was analysed since does not stand in for the Task's
  commit.
- Answers from that analysis's quality gate, with a link to the project's dashboard. A failing gate lists each
  condition it failed (the metric, its value and what the gate needs), which Astera hands the Task's worker in its
  repair request.
- On Developer edition and above, looks for analyses of the Task's branch (the branch Astera names, else the one git
  has checked out). On Community edition, which analyses the main branch only, it looks there.

## What it does not do

- It never scans. The project's CI, or you, run the SonarQube scanner on the pushed commit; this check only waits for
  that analysis.
- It never changes anything in SonarQube: no quality profile, gate, project or token. It only sends GET requests.
- Pull requests are not handled: nothing in a Task names one, and Community edition has none.
- Branch analyses (Developer edition and above) were checked against a test server only, not a real one.

## Who analyses

The scanner must run in the git checkout of the commit the Task ends on, so SonarQube records that commit as the
analysis's revision (the scanner does so on its own when it finds the `.git` folder). On Community edition this means
a Task that works on the main branch, as only main branch analyses exist there. Run the scanner outside the Task's own
folder (in CI, or a separate checkout): its `.scannerwork/` folder would otherwise leave the Task's folder unclean.

## Settings

| Setting | |
|---|---|
| **Server URL** (required) | Your SonarQube server, with its context path if it has one (`https://ci.example/sonar`). https, or http for a server on this computer only. A URL with a user name, a password, a query or a fragment is refused. |
| **Token** (secret) | A SonarQube token that may browse the project. SonarQube asks for one unless an admin let anyone browse, so leave it empty only then. Kept by Astera as a secret: it never shows in an answer, a log or `astera plugins settings`. |
| **Project key** | Used when the project's `sonar-project.properties` names no `sonar.projectKey`. |
| **Fail on WARN** | Older SonarQube servers can answer WARN. Off (the default), WARN passes with a note; on, it fails. |

## Trust level

Trusted code: it runs on this computer, as you, in Astera's plugin host, and asks Astera for no permission. It reaches
only the server URL you set, sends the token there alone (as Basic authentication), and follows no redirect, so the
token never goes anywhere else. It runs `git rev-parse --abbrev-ref HEAD` in the Task's folder to learn the branch.

## The answers it gives

| Answer | When |
|---|---|
| passed | The quality gate of the Task's commit is OK (or WARN, with a note, unless **Fail on WARN** is on). |
| failed | The gate is ERROR, with each failed condition as a finding (the first 20, and how many there are). |
| pending | No analysis of the Task's commit yet; or SonarQube answered 429 or 503, asked again after its `Retry-After` (kept within 5 seconds and 2 minutes). |
| unknown | The gate is NONE (the project has none) or a status this plugin does not know; the project's analyses name no commit; Astera could not read the folder's commit; still no analysis of the commit after 30 minutes. |
| error | The server cannot be reached, a call takes over 20 seconds, the token is refused (401) or may not browse (403), the project is not found, no project key is known, the server URL setting is unusable, a redirect came back, or SonarQube answered another error or an answer this plugin cannot read. |

Every passed and failed answer names the commit it judged, so Astera's own rule applies: a result for other code
never lets a Task pass. Each sentence is written by the plugin; the server's own words (from an error answer) are kept
only as text, cut at 300 characters, with the token replaced by `••••` if the server echoed it.

## Limits

- Each call to SonarQube may take 20 seconds.
- It looks at the project's 20 newest analyses (of the branch, where branches are analysed).
- A round of asks lasts 30 minutes, as Astera allows any check; after that, a commit still not analysed is unknown.
- It needs Astera 1.5.7 or newer.

## What was verified, and against what

- Its logic (the server URL rules, the project key, the waits, the SonarQube client and every way a call can fail, the
  answers, and that no answer ever holds the token) is tested in Node with the app's own test suite (`test/`), against
  a test SonarQube on this computer; and once through Astera's real plugin runtime (`astera plugins test`'s contract).
- On 2026-12-05 it was run against a real SonarQube Community Build 26.12.0.136340 in a container on this computer,
  judging a small Python project in a temporary git repository analysed by the SonarQube scanner container. Checked:
  the analysed commit passed, with its revision and dashboard link; a newer commit not yet analysed was pending; once
  analysed, the default gate (Sonar way) failed it on its new issues, named as a finding; the older commit still
  passed while the newer analysis existed; a wrong token and no token were errors, the token in no answer; an unknown
  project key was an error; the stopped server was an error. `astera plugins test` passed all its checks against it,
  and the plugin was installed, configured and removed with its secret on a development build of Astera (1.5.6, from
  its development branch, with a copy whose minimum version was lowered to it).
- Branch analyses, WARN, NONE, a server behind a context path, 429 and 503 were checked against the test server only.

## License

Apache-2.0
