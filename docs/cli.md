# The `astera` command

`astera` is Astera's command line interface. It reads and drives the same Jobs, runs, tasks and
questions the app shows, from an ordinary shell or from CI.

It is the same program as the app. The command is a small shuttle script that runs the installed
Astera binary in Node mode, so the CLI and the app can never be different versions of each other.

## Install

1. Open **Settings → CLI**, and under **Command line tool (astera)** click **Install the astera
   command**.
2. The panel names the folder it wrote to: `%LOCALAPPDATA%\astera\bin` on Windows,
   `~/.local/bin` on macOS and Linux.
3. **On Windows**, leave **Add this folder to my user PATH** on and the button puts the folder on
   your user `PATH` itself. Shells opened after that have the command; one already open does not.
   **Uninstall** takes that one entry out again, and nothing else on your `PATH` changes: the value
   is written back as it was found, of the same registry kind, with its `%VARIABLE%` entries
   unexpanded.
4. On macOS and Linux, or with that box off, a folder that is not on your `PATH` gets one line to add
   it and a **Copy** button. Run that line once, then open a new shell.

Astera never edits your shell profile. On Windows the only change is the one `PATH` entry above,
and only when you leave the box on. Elsewhere the line is shown for you to run, so that the change is
one you made and can find again.

Astera offers this once: the first time it holds an account and the command is not installed, a
notice says so and opens this panel. Closing the notice or opening the panel settles it.

On Windows, when Astera is installed in a folder whose name has characters outside ASCII and that is
not inside your user folder, the install also makes the directory junction `%LOCALAPPDATA%\astera\app`
pointing at that folder, and `astera.cmd` reaches Astera through it, because cmd.exe cannot read such
a name from a script (see Troubleshooting). A junction needs no administrator rights. The command
Astera gives its own sessions goes through the same junction, which Astera makes when it starts.

Check the install:

```bash
astera version
```

Sessions that Astera itself starts already have the command on their `PATH`. The install button is
for shells the app did not start.

On a Linux server with no desktop, where the app does not run, install the Host package instead: it puts `astera` on
`PATH` with its own Node ([remote-runtime.md](remote-runtime.md#install-on-a-server-with-no-desktop)).

### Uninstall

Once the command is installed, the same panel has an **Uninstall** button. It removes only the files
Astera wrote into the folder: `astera.cmd` and `astera` on Windows, `astera` on macOS and Linux. A
file there is removed only when its content is exactly what Astera writes, so a file of the same name
that you or another tool put there stays. The folder itself is never removed, and neither is anything
else in it. The `PATH` line you ran is yours to take out again. On Windows the `%LOCALAPPDATA%\astera\app`
junction goes too, as a link only: the Astera folder it points at is never entered, and a real folder
at that path is left alone. It stays while the running Astera itself needs it, because the sessions
Astera starts reach it through the same junction.

On Windows, uninstalling Astera from the system does the same thing: the uninstaller removes those
two files from `%LOCALAPPDATA%\astera\bin` under the same rule, and the `app` junction as a link only,
and leaves the folder. An update does
not count as an uninstall, so the command keeps working across updates.

### Staying current

The command is a small script that names the Astera binary it runs. When Astera starts, it checks
the installed script. If the script is Astera's and names a different binary (after an update, a
reinstall into another folder, or a moved AppImage), Astera rewrites it to name the one that is
running, and on Windows points the `%LOCALAPPDATA%\astera\app` junction at the new folder when the
script goes through it. If the command was never installed, nothing is written. If a file of that name is not
Astera's, it is left alone. `PATH` and your shell profile are never touched. Development builds skip
this check, so running Astera from source never repoints the command you installed.

### Linux AppImage

An AppImage runs from a temporary mount under `/tmp/.mount_*` that disappears when the app quits and
gets a new name on the next start. The command therefore calls the AppImage file itself (the path in
`$APPIMAGE`) and finds the CLI inside whatever mount that run creates. Keep the AppImage where it was
when you installed the command, or start Astera once from its new place so that the script follows
it.

## The Host

Commands are answered by the **Astera Host**, a background process that owns the orchestration
state. The Host outlives the app: quit Astera and your workers keep running, and `astera` keeps
answering. The Host also rolls the sessions it started to another account at a usage limit, and once
Astera has quit it takes over Astera's own sessions and rolls them too (see "Workers with Astera
closed").

```bash
astera host status     # is a Host running, and on which profile
astera host start      # start one if none is running
astera host stop       # ask the running Host to retire
```

`astera host start` is idempotent. A Host that is already running is success, not an error.

`astera host start` does not start a second Host while a Host of another protocol serves the same
profile, which is what an update that moves the protocol leaves behind: the older Host outlives the
app and the new `astera` cannot talk to it. It exits 9 and says so. `astera host start --replace`
asks an older Host to leave first and then starts one. **The sessions that Host holds end with it**,
which is why this is a flag you choose and not what happens on its own. Opening Astera does the
same. A Host of a newer protocol is never replaced.

`astera host start --after 4242` first waits, at most two minutes, for the process of that number to end. A Host that
changes to a newly installed version with no `astera runtime serve` over it starts the next one this way ([Upgrading and
going back](remote-runtime.md#upgrading-and-going-back)).

`astera host stop` refuses while the Host still holds sessions or running **runs**, and says how many.
That refusal is the Host protecting work in progress. Stop the work first, then stop the Host. The
refusal is exit 6 (`CONFLICT`), and the counts are in `error.details.sessions` and
`error.details.runs`.

A Host that accepts the stop first lets any worker or coordinator start it is in the middle of
finish, for up to 20 seconds, and takes no new one. `host stop` therefore waits up to 35 seconds for
it to go: those 20 seconds, then the 15 seconds of silence after which a Host is called stuck. A
Host that is still there after that is exit 7 (`TIMEOUT`), with the wait in `error.details.waitedMs`.

**The three `host` commands fail the way every other command does**, with `"ok": false`, an
`error.code` and `error.nextSteps`, and with the `error:` sentence under `--human`. Until 2026-09-24
their failures printed `"ok": true` with the details under `data` and only the exit code saying
otherwise. A script that read `.data.stopped` or `.data.sessions` off a refused `host stop` reads
`.error.details` now. `host stop` with no Host running is still a success: nothing was running, and
nothing is.

A run, not a Job: a Job with two runs going at once counts as two, because two things are running.
A run is running while it has work in flight: a worker session open on one of its tasks, a task
being validated or reviewed, or its coordinator attached while the run is neither paused nor finished
(a coordinator planning a run that has no tasks yet counts). A run whose tasks have not started yet,
and that has no coordinator, is not. Neither is one whose
workers were all stopped, unless one of its tasks is still being validated or reviewed. `runs stop`
closes the run's worker sessions and pauses it, but it does not end a validation or a review, and a
paused run with such a task still counts. The Host finishes that task itself (with a Host that does
not announce `dispatch`, Astera does, when it is next open). Until then `host stop` refuses over that
run. `astera status` reports the same count as `runsRunning`.

A Host with no client connected leaves by itself after a minute, but only when it holds no sessions
and no running run, by that same count. A worker the Host started is one of its sessions, so the Host
stays while that worker runs (see "Workers with Astera closed" below). So is an open chat, an external agent's
(`sessions create --agent`) included, until it is ended. A Host that `astera host start`
started and that has started no worker holds nothing, and leaves a minute after its last client.
That includes a run that is waiting on a question: an open question does not keep the Host up. A task that waits for
another computer to answer does, since the run goes on by itself when it does.
**So with Astera closed, run `astera host start` before `astera questions answer`**; without a Host,
`questions answer` exits 3.

`astera host status` reports `jobsInProfile`, which is a different number: how many Jobs the
profile's file holds, running or not.

**Some commands still answer with no Host running**, by reading the state file on disk, which is
accurate precisely because no Host is writing it. It is a fixed list, and it is per verb, not per
noun:

```text
status
projects list | get | find
jobs     list | get
runs     list | get
tasks    list
questions list | get
```

Everything else needs a Host and exits 3 without one. That includes every command that changes
something (`jobs create`, `jobs run`, `tasks add`, `runs stop`, `runs resume`, `questions answer`,
`sessions send`)
and both waiting commands (`jobs wait`, `runs wait`), which a static file cannot answer however long
they wait. Three plugin commands are the exception, for when the Host is what does not start: `plugins safe-mode`,
`plugins disable` and `plugins remove` change the profile with no Host running (see Plugins below).

**`astera status` is on that list, so its exit code does not say whether a Host is running.** With
no Host it answers 0 with `"running": false`, read from the file, and 3 only when the profile has no
state file yet. A script that needs to know reads `.data.running`, or the exit code of
`astera host status`: 0 when a Host is running, 3 when none is. With no Host, `host status` puts what
it looked at (`profile`, `jobsInProfile`) in `error.details`. When a Host of another protocol serves
the profile, both `status` and `host status` answer 9 (see Exit codes).

**From a Host that announces `dispatch`, `astera status` also says who places the work.**
`data.driver` is `host` when the Host places workers and runs checks itself. It is `app` when an older
Astera is open and does that work itself. It is `parked` when the Host waits for Astera to be opened
once: the profile's settings still carry work that the old orchestration switch paused, and only
Astera can release it. A damaged `app-settings.json` parks the Host too, until Astera is restarted and
repairs the file. Astera's Jobs sidebar says so too, once it has read a Host's first report, with one
line naming why: the settings file cannot be read, or the settings migration has not finished yet.
`data.appAttached` says whether Astera is connected. A Host that does not announce `dispatch` leaves
both fields out. Astera counts as connected only once it has proved it is the app (see "Security"
below): a connection that names no role, or names the app without that proof, is a CLI to the Host.
An Astera 1.3.25 or older speaks an older protocol at another address and never reaches this Host.
`astera host status` shows `data.legacyApp` and `data.warning` ("Astera 1.3.25 or older is attached;
update it") only for an older Host that still counted such an app as attached.

`skills list` and `skills install` are outside both lists: they never contact a Host and never need
one. So are `ext list` and `ext sync`, which read the profile's shared extensions the same way. They read the profile's `accounts.json` and `app-settings.json` and work on files in each
account's config folder, so they answer the same with Astera and the Host running or not.

**The account list works with the app closed.** `accounts list`, `tasks add` (it checks every
`--account`) and `jobs create --coordinator-account` ask the app for its accounts when it is open.
When it is closed, the Host reads the profile's `accounts.json` instead, which is the file the app
keeps them in. The Host only reads that file and never changes it. If the file is damaged, those
three commands exit 6 and the message says to open Astera, which repairs it. `error.details.repair`
names the file.

**The run configurations work with the app closed too.** `run-configs list` and `tasks add
--validate` (it checks every id) ask the app when it is open, and the app answers for the Job's own
folder even when no session has run there yet. When it is closed, the Host builds the same list the
app would: the configurations saved in the profile's `run-configs.json` for the Job's folder, and the
ones that folder's `package.json`, Gradle, Maven, `Cargo.toml` or `go.mod` gives. It only reads. A
damaged `run-configs.json` is a 6 with the same "open Astera" message.

**The sessions commands work with the app closed, and need a Host.** `sessions list`, `sessions read`
and `sessions send` are answered by the Host out of the sessions it holds, because the Host is the
process that runs them. That is true with Astera open as well, with two exceptions for chat sessions:
while Astera is open, `sessions read` asks it which card a chat session is waiting on, and
`sessions send` hands a chat turn to it to deliver. With no Host there are no sessions to answer
about, so they exit 3.

### Workers with Astera closed

**With Astera closed, the Host starts and stops workers itself.** These coordinator commands work from a
shell with only a Host running: `worker-start`, `worker-start --worktree new`, `worker-stop`,
`worker-release` and `worker-read`. So does `run-start`, which starts a Job's coordinator again, or,
given a run id instead of a Job id, restarts that one run's coordinator without touching the Job's gate.
On a finished run, or while a start of that run's coordinator is already in flight, it does nothing
and exits 0.
So does `jobs run` of a Job with a coordinator account, scheduled or not, which starts the new run's
coordinator, for the first run and for every later one. If a later run's coordinator fails to start,
that run stays without one, and the error names `astera run-start --run <runId>`, which starts it.
Running `jobs run` again does not help: that run has no coordinator, so it does not count as running,
and `jobs run` would start another run beside it. Either way, the
Host makes the run's worktree itself if it does not have one yet. If the coordinator then fails to
start, the Host removes that worktree again, and the failed start still answers the same way it always
did. A `worker-start --worktree new` whose worker then fails to start has its new worktree removed the
same way. A failed start that leaves nothing behind keeps no receipt: no agent started, and any new
worktree it made was removed by the Host itself. Once the cause is fixed, such as a damaged
`app-settings.json`, the same command with the same `--request-id` really starts. A failed start that
left its worktree in place, because something was still using it, keeps its receipt and replays its
answer. So does one whose worktree an older Astera removed, one that still makes and removes worktrees
itself: the worktree is gone, but the receipt is kept, so use a new `--request-id` for the retry. They
are the commands a coordinator session uses, and `astera help` describes them. The Host starts the agent
in a session it holds, keeps its output, and ends it when asked. When such a worker ends on its own, its
Dispatch is closed all the same: by the Host while Astera is closed, and by Astera once it has taken the session
back. Open Astera later and it shows those workers as tabs. With Astera open, a worker the Host starts
gets its tab at once.

**The Host also merges and removes worktrees itself.** `run-merge`, and `run-delete --merge` or
`--remove-worktrees`, all work the same way with only a Host running. A merge into the project folder
follows the same checks whoever runs it. The Host writes down each merge it makes, so one made while
Astera is closed does not show on the Work Unit screen as a change from outside. `run-delete` on a Job
that fires on a schedule closes its open workers and merges before a folder removal can be refused:
after that refusal, nothing about the Job or its runs is deleted, but the workers are already closed and
the merge has already happened.

**`runs delete --id <jobId|runId>` is the person's delete**, from their shell or a paired controller with full control
(`astera --runtime <id> runs delete`). A Job id deletes the Job with all its runs; a run id deletes that run. Its
worktree folders go with it, as `run-delete --remove-worktrees` removes them: a folder with uncommitted changes, or one
that could not be checked, stays and is listed in `worktreesKept`, and a branch whose commits were never merged stays
and is listed in `branchesKept`. `--keep-folders` deletes the record only. `--merge` merges the work into the project
first, and a failed merge deletes nothing (6). A run with a worker still open is refused (6): stop it first. An agent
session is refused (5); it is not an MCP tool.

**`run-delete --remove-worktrees` never deletes changes that were not committed**, with or without
`--merge`. A merge moves commits only, so a change left uncommitted in a worker's worktree exists in that
folder and nowhere else. Before a folder is removed, its status is read. A folder that holds uncommitted
changes is kept, and so is one whose status git could not report or that could not be reached (an
offline network drive, for example). The rest are removed and the Job or run is deleted as usual. There
is no flag that removes them anyway: look at a kept folder, then delete it from the worktree panel. The
reply gains these fields, each present only when it applies:

- `uncommitted`: how many uncommitted changes were counted, as `run-merge` reports it. With `--merge` it
  covers the merged worktrees; without it, the worktrees that were about to be removed.
- `uncommittedUnchecked`: the worktrees whose status could not be checked.
- `worktreesKept`: the worktree folders that were not removed for any of these reasons. A kept folder is not
  listed in `worktreesFailed`.
- `notMerged`: with `--merge`, the worktrees that were not merged because their folder could not be
  reached. Their work stays on their branch, and their folders are kept too.
- `redone`: with `--merge`, the worktrees left out of the merge because the attempt in each was done again elsewhere: it
  failed, or was retried, and a later attempt at the same task succeeded. What it committed stays on its branch.

`run-merge` reports `notMerged` and `redone` the same way.

**Videos and images outlive the folder they were made in.** A render usually goes where `.gitignore` says it may, so no
commit has it and it is not counted as uncommitted. Before Astera removes a worktree, it moves up to twenty of the videos
and images written there that no commit holds to `.outputs/<folder>` beside it, and a folder whose files could not be moved
is not removed. They are deleted with the Run, or 30 days after it ended.

A merge that fails is refused with the code `MERGE_FAILED`. When it stopped at a conflict, `files` names the conflicting
files, and `computer` the other computer the commits came from, if they came from one.

**`astera host status` says whether this Host can do this.** `spawn` in `data.features` means it can
start and stop workers, and `worktrees` in `data.features` means it can make, merge and remove them
itself. `dispatch` means it also places the workers of a Job with no coordinator and runs their checks
(see below), and `rolling` means it moves its sessions to another account at a usage limit and takes
over Astera's sessions once Astera has quit (see below). A Host started by an older Astera does not have these, and neither does one whose starter
could not name the files a worker needs. With such a Host, these commands need the app as they did
before.

**With no app that proved itself attached, a command that needs the app is refused at once**, exit 6,
with a message that starts `APP_REQUIRED`: "needs the Astera app running". A connection that only says
it is the app is not asked.

The Host reads the permission setting, **Run agents without permission checks**, from the profile's
`app-settings.json` at every start. With no such file it uses the app's default, which is on. A
damaged file refuses the start with exit 6 and `error.details.repair`, rather than guessing. A start
that reaches a Host that is stopping is refused with 6 and `error.details.retry` (see Output).

A damaged `worktrees.json` refuses the commands that make or remove a worktree the same way, with exit
6 and `error.details.repair` naming the file. Quit and reopen Astera, or restart the Host, to repair
it. A copy of the damaged file is kept as `worktrees.json.bak`. Merging does not read that file, so
`run-merge` still works while it is damaged.

**What still needs the app.** Each of these is exit 6 with a message that says the app is needed,
and nothing is started or changed:

- `worker-read` of a worker Astera started. Astera keeps that output, not the Host. The Host reads
  only the workers it started.
- `worker-stop` and `worker-release` of a worker that ran inside Astera itself, which Astera does only
  when it could not reach the Host. Only Astera can end it. Its Dispatch is not marked stopped.

With an older Astera open, one that does not yet make and merge worktrees itself, worktree work is
still that Astera's. It, not the Host, makes and merges the worktrees these commands need.

**Removing a worktree folder is refused while an Astera that writes `app.pid` is running somewhere but
not connected to this Host.** The Host cannot see what a session, a terminal or a run that app is
driving on its own is doing in that folder, so it will not delete the folder out from under it. The
command ends with exit 6, and the message says to remove the worktree from the app instead, or to quit
Astera and try again. This refusal happens before anything is touched, so it leaves no receipt behind:
quitting Astera and running the same command with the same `--request-id` then really removes the
folder. A refusal that comes after some folders were already removed does leave a receipt, since the
command has acted by then. A crashed Astera does not count as running, so this only happens while
Astera is genuinely still open somewhere. Only this version of Astera and newer write `app.pid`; an
older Astera running unattached is invisible to this check (see "Known limits after S3" in the design
doc).

A worker Astera started in a Host session is the Host's to end, so with Astera closed `worker-stop`
and `worker-release` still work on it.

**Jobs run with Astera closed.** With a Host that announces `dispatch`, a Job with no coordinator
runs with Astera closed. The Host places its workers, merges their worktrees, and runs the `--validate`
checks, the `--review` reviews and, in a `--convergence` Job, the repairs. So `runs wait` ends
`completed`, or `waiting` (8) when a question needs a person, or `limited` (8) when every worker is
waiting for a usage limit to reset (see below). With a Host that does not announce `dispatch`, no worker
is placed while Astera is closed, and a `runs wait` holds until its deadline and ends with 7.

**A schedule's fire runs a Job exactly the way `jobs run` does.** A Job with a coordinator account gets
a fresh coordinator for every run its schedule fires, at the cost of one coordinator's usage per fire. A
Job with none has each fired run placed the same way `jobs run` places one: by the Host when it
announces `dispatch`, or by Astera otherwise. The Host fires whenever it drives, whether or not Astera
is attached, so with Astera closed a schedule keeps firing as long as some Host is up; a Host with no
client and no work still leaves a minute after the last one, so an armed schedule by itself does not
keep a Host running. A fire is skipped, and logged once, while the Job's latest run is still running,
the same rule that makes `jobs run` refuse a Job that is already going (see "the still running rule"
below). A fire is skipped the same way, logged once per fire time, while the Job uses an archived agent
profile, as its own `--agent-profile` or a planned task's: the whole fire waits, not only the tasks that
name the profile, and while the Job is not paused `jobs list` and `jobs get` name each archived profile in
`archivedProfiles` (the list shows `archived profile: <name>`). Nothing about the schedule changes, so once
the profile is restored the next fire time runs as usual. A person's own `jobs run` still runs the Job,
since work that holds a profile keeps using it.

**A finished run does not keep its sessions.** When a run finishes, which means every one of its tasks
is done, the process that drives stops that run's coordinator and releases its idle workers (a worker
whose dispatch has closed; one held with `worker-retain` is kept). A run of a scheduled Job is cleaned
up at once, so a schedule does not pile up coordinators. Any other run gets 10 minutes, counted from
the later of the run finishing and the last time a person typed into that session, so you can read the
coordinator's closing summary or ask it a follow-up; each input starts the 10 minutes again. A
person's input is typing in an Astera tab, and a reply from Slack only while the Host drives. Nothing
else counts: not `sessions send` (agents use it too), and not the Host's or Astera's own writes into a
session (a nudge, a prompt). A session that is busy, in the middle of a turn, is not ended mid-turn,
for up to an hour: it is ended once it is idle again with the 10 minutes over, or an hour after the
10 minutes ran out if it still shows busy then, since a busy sign still up after that is read as
hung. When whether it is busy cannot be told, the 10 minutes alone decide. The time of the last
input is kept in memory, so after a restart the 10 minutes count from the run finishing.
`run-coordinator-stop --run <runId>` ends the coordinator now.
For the coordinator, the process keeps asking
until the session is confirmed gone, backing off from 30 seconds up to 10 minutes rather than asking
once, so a run whose coordinator resists stopping can still show that coordinator, paused, for a while
after the run itself finished. A stop that keeps failing or keeps being refused at the 10 minute cap is
asked six times there, then the process gives up and logs one line, since nothing tells it the refusal
is permanent; a session confirmed gone in the meantime is still released at once. Giving up lasts only
for that process: a Host restart or a new driving process asks the same coordinator to stop again from
30 seconds. A worker release whose session lives on is sent again on the same backoff. That stop once
the session is gone
(`run-coordinator-stop --gone`) and the sweep that clears a stale coordinator start mark
(`run-start-marks-clear`) are the driving loop's own commands: called from inside an agent session they
are refused with exit 5, and only the app, the Host or a shell reaches them, so a coordinator can never
empty its own slot or sweep marks itself.
At a fire, a latest run whose coordinator is the only thing left is replaced: it has no open worker, no
open question, no check under way and no task its coordinator can still start, as with a run made from
an objective alone. It is replaced only while its coordinator is parked in `check --wait`, which is the
one sure sign that the coordinator is waiting rather than doing the work itself; the Host sees that
wait, because every CLI call reaches the Host. Then its coordinator is stopped, the run is paused the
way `runs stop` pauses one, and the new run starts. `runs resume` takes the old run back. When Astera
drives the fire itself, it asks the Host whether that coordinator is parked. When the coordinator is
busy, or the answer cannot be had (a Host too old to answer, or one that does not answer in time), the
fire is skipped and logged as before. A run that is still working is skipped as well.

**The Host runs the checks itself.** A task added with `--validate` or `--review` moves on after its
worker reports done, with Astera open or closed. A validation run the Host starts appears in Astera's
run panel when Astera opens, and stopping it there stops it in the Host. A Host that is stopped or
replaced while a check runs does not count that check as failed. The next Host starts it again in a
`--convergence` Job or for work another computer handed over, and otherwise opens a question about it.

**A review can be done by an external reviewer.** When the person chose one in Settings (a third-party ACP agent such as
Gemini CLI), every `--review` goes to it instead of the other provider's model, and the Host runs it too, with Astera closed.
It never falls back to the other provider: a review it cannot finish opens a question. When the Host runs Jobs (the normal
case), closing Astera does not touch a running external review. A review in flight is lost when the process that runs it
goes away (the Host restarting or being replaced, or Astera quitting where Astera itself runs Jobs): a `--convergence` Job,
or a computer that was handed the work by another, runs it again, and otherwise a question is opened. `worker-read` on such a review answers that it has no terminal output
and that its transcript is in the `review-logs` folder of the profile.

**A plugin's completion check that could not be made opens a question.** A `plugin:<id>` check is asked
of the plugin rather than run in a terminal. A failure goes to the repair loop with the plugin's findings,
as a run configuration's does. A check the plugin could not make (`error`: a service down, a token
missing, the plugin stopped) is asked again at once, and a second one spends no repair: the task waits
on a question of kind `check-unavailable`, and `runs wait` ends with 8. Its `options` are the answers:
`retry` runs the task's checks again, `skip-check` lets this round go on without that check, which the
task's record keeps as skipped, and `mark-failed` fails the task, as in
`astera questions answer --id <questionId> --answer retry`. Any other answer is a 2. When the check that
could not be made is GitHub CI, `skip-check` is not offered: a round never passes with CI unproven. A
check that ran but could not tell whether the work passes (its result was for another commit or for
changes in no commit, or it was still pending after 30 minutes) asks the same question at once, and its
result keeps `status: "error"` with `unknown: true`.

**A GitHub lifecycle round asks with questions of its own.** Where the Host must stop a round it carries
to GitHub, the task waits on a question whose `kind` says why: `github-no-ci` (no CI appeared on the pushed
head in 3 minutes), `github-ci-cap` (no verdict within the Job's `ciWaitMinutes`), `github-external-head`
(GitHub has a commit on the branch Astera did not push), `github-pr-ambiguous` (several open pull requests
for the branch), `github-pr-closed` (the bound pull request was closed or merged), `github-ci-outside`
(CI failed for a reason outside the code, such as a runner lost or a permission missing, GitHub refused this
account's reads, CI failed again for a reason Astera could not classify after one repair, or a repair reported
it fixed nothing) or `github-carry` (the round could not be taken to GitHub: no origin, a HEAD off the
branch, a lookup or a record that failed). The question keeps the round's wait, and its `options` act on it:
`wait` waits again on the same head, `no-ci` lets the round pass without CI and records that a person chose
it, `continue` brings GitHub's commits into the Run's branch by fast-forward and runs the checks again from
the first (a history that cannot fast-forward is refused with git's reason, and the question stays open),
`retry` runs the round again from the first check, `rerun` reruns the failed jobs of the CI run on GitHub and
waits for its new attempt (offered for a failure outside the code a rerun can cure, once Astera's own reruns are
spent or turned off, or GitHub refused one), `pr-<n>` binds pull request n, and `mark-failed` fails the task. Any
answer it does not list is a 2. `continue` and `retry` start the round afresh with its failures reset, so from inside an
agent session they are refused with 5 when its repairs would run as a bypass agent profile, unless **Run agents without
permission checks** is on; the coordinator Astera started for the run is not asked.

**A worker lost while Astera is closed opens a question.** When a worker ends without reporting while
Astera is closed, in a run with no coordinator session, the Host opens a question on its task, and
`runs wait` ends with 8. That includes a worker Astera saw before it closed, which Astera might
otherwise have started again by itself when it next opened. A run with a coordinator leaves the lost
worker to the coordinator.

**A worker that hits its usage limit moves on, with Astera open or closed.** The Host rolls the
sessions it started (every worker, reviewer, repair worker and coordinator) for as long as they live:
at a usage limit it moves the session to the next usable account the task lists, and when none is
usable it waits, and resumes the session on whichever of its accounts resets first. A
task can list several accounts, in the order to move through: `tasks add --account a,b`. The Dispatch
follows the session, so the task stays in progress and `runs wait` goes on waiting. When a run is
still running and every open worker of it, and its coordinator when that is stopped, is waiting for a
reset, `runs wait` ends with 8 and `error.details.state` `limited`, naming the reset time in
`error.details.resetsAt` (see Exit codes). A coordinator that is still working does not hold this back,
and a stopped coordinator with no open worker is enough on its own. A run whose tasks have all finished
ends with its own outcome, even if its coordinator then waits for a reset.
The workers and the coordinator still resume by themselves then, so waiting again after that time can
still end `completed`.

**Once Astera has quit, the Host takes over Astera's own sessions too**, tabs and chat sessions alike:
every session Astera itself was rolling, such as a tab with account rolling turned on, and every open
conversation window. The Host waits about five seconds after Astera's last connection closes and takes
nothing while Astera is still running, so a dropped connection that Astera reconnects keeps its sessions
with Astera. **A session the Host has taken stays the Host's**, even after Astera opens again. Astera
shows it as it shows any session the Host started: the same tab, the same banner while it waits, the
same history. A tab the Host moves to another account restarts under the Host's environment (see
Security), with its name and its permission choice kept. **A chat session the Host takes keeps
working**: its current turn and the messages queued behind it run on, and at a usage limit it moves to
the next account or waits for a reset, the same as a tab. Its permission prompts can still be answered
from the CLI, with `astera chats answer` (see below); a session set to deny after 60 seconds is answered
deny by the Host once 60 seconds pass with nobody able to answer from Astera. Two kinds of session are
not taken over: the sessions of an Astera older than this version, and sessions Astera ran inside itself
because it could not reach the Host (those end with Astera). The Host sends every Slack notice itself,
whether Astera is open or closed, for a tab and a chat session alike: turn notices, rolling notices, and
permission cards. A reply typed into a session's Slack thread becomes the tab's next keystrokes or the
chat's next turn, and a card posted there can be answered from Slack. A Host started with no Astera open
takes Slack about ten seconds after it starts. If Slack refuses the app token (a regenerated token, or the
Slack app removed), the Host stops reconnecting until the Slack settings are saved again or Astera is opened, and says so in
`slack.log`. The desktop notice still comes only while Astera is open. An Astera older than this version keeps its own Slack instead of yielding it to the
Host, and a Host too old to own Slack leaves Slack to Astera, as before. With an older Astera open, that
Astera moves the sessions it has open, and the Host leaves those alone until it closes.

**Chat prompts with Astera closed.** `astera chats pending` lists the permission prompts and questions
every chat session is waiting on, from whichever process writes to it, the Host or Astera: each with its
session, its prompt id, its kind (approval or question), the tool it asks about and a one-line summary;
`--session` narrows it to one session. Its `complete` field is false when Astera is open but could not be
asked, so the list may be short. `astera chats answer --id <promptId> --allow` answers one of them and the
turn goes on, whichever process holds it; `--deny` refuses it instead, and exactly one of the two is
required. A question is not a permission prompt, and answering one needs Astera open, refused with 6. A prompt id is unique
only within its own session, so an id open in more than one at once needs `--session`, or the call is
refused with 2. A prompt that is no longer open, because it was already answered or the session has moved
on, is refused with 6 and nothing is answered. Answering is for a person: called from inside an agent
session, terminal or chat, where `ASTERA_SESSION` is set, it is refused with 5. The check reads that
variable from the caller's environment, so it keeps an agent from answering by accident but is not a
boundary: an agent that clears its own environment reads as a shell and gets past it, as with every role
check in this CLI. `chats pending` takes any caller and works
from a shell alone, with Astera closed.

**While Astera shows the Host as not answering, Jobs wait.** Astera does not take over from a Host
that announced `dispatch`, even while that Host is not answering, because the Host may still be
working. So nothing is placed until the Host answers again or stops. The status bar says **Host not
answering**, and the Jobs sidebar says so too, with one line at the top: "The Host is not answering, so
Jobs do not move. You can restart it from Settings, Info". If it stays that way, restart the Host
from **Settings → Info**.

**Stopping a worker.** `worker-stop --dispatch <id>` ends the worker's session and marks its Dispatch
stopped. `runs stop --id <runId>` does the same for every open worker of a run, stops its
coordinator, and pauses the run. `runs resume --id <runId>` lets it go again. On a run Astera places
itself, with no coordinator, the tasks the stop left go back to `ready`, so they are placed again; a
coordinator retries its own stopped tasks.
Both refuse with 6, and end nothing, while a worker is still starting: the message is `the worker is
still starting; try again in a moment`, and the answer is to run the same command a few seconds later.
That refusal lasts only two minutes from the start. A start older than that is taken as one that died,
and the stop closes its Dispatch without ending anything. Both also refuse a Dispatch held by
`worker-retain`. A worker that only Astera can end (the list above) is found only as `runs stop`
reaches it, so `runs stop` can end the workers before it and then refuse. Run it again with Astera
open.

In Astera, **Stop** on a worker the Host started ends it in the Host, and counts only once the Host
confirms the session ended. If the Host does not confirm, Astera says it could not stop the worker,
and the task stays open.

Stop your workers before `astera host stop`. The Host refuses to stop while it holds sessions, and
each worker it started is one.

What a worker the Host starts inherits from the Host's environment is under Security.

### Which Host, and which profile

Three environment variables decide this. Inside a session Astera starts, the app sets the first one
and you should leave all three alone.

| Variable | What it does |
|---|---|
| `ASTERA_PROFILE_DIR` | Absolute path to the Astera profile folder. The Host's address, the state file and the queue of undelivered reports all come from it. |
| `ASTERA_HOST` | Points at one specific Host by address. It overrides the address and nothing else. |
| `ASTERA_PROFILE` | Set it to `dev` to select the development profile when neither of the other two is set. |

The order is: the profile is `ASTERA_PROFILE_DIR` when set, otherwise the platform's folder for the
app name `ASTERA_PROFILE` selects. The address is `ASTERA_HOST` when set, otherwise the address
derived from that profile.

The profile travels rather than the address alone, because an address does not say which profile the
Host behind it uses, and the report queue and the state file are both properties of the profile.

The Host's address is derived from the text of the profile path, so two spellings of one folder would
name two Hosts. Separators are normalised for you before that happens: on Windows a forward slash
becomes a backslash, and a trailing separator is dropped on every platform, so `C:/Users/…/astera`,
`C:\Users\…\astera\` and `C:\Users\…\astera` all reach the same Host.

**Letter case is not normalised**, and on Windows it is the one spelling that still matters:
`c:\users\…` and `C:\Users\…` are the same folder to Windows but different Hosts to Astera. If you
set `ASTERA_PROFILE_DIR` by hand, copy the path rather than typing it. `astera host status` prints
the profile it resolved, which is how to check.

Two more variables exist inside sessions Astera starts: `ASTERA_CLI` is the absolute path to this
command, and `ASTERA_SKILLS` is the folder `astera help` reads its guide from. Outside a session
`astera help`, `astera browser help` and `astera app help` read the guides that ship with the
installed Astera instead.

A session can also carry `ASTERA_GATEWAY_TOKEN`, its own token, and `ASTERA_LOOPBACK`, the address of
the Host's endpoint on this machine (`http://127.0.0.1:<port>`). Inside a sandbox that cannot open the
Host's pipe or socket but can reach `127.0.0.1`, the command tries the pipe first, and when nothing can
be reached there it sends the same command to that address with the token. The Host knows the session
from the token, not from anything the call says. The token goes only to the session's own Host, the
Host of the profile whose `astera` the session runs (`ASTERA_CLI`), else of its `ASTERA_PROFILE_DIR`:
a call pointed at another profile's Host, or at another address with `ASTERA_HOST`, carries none and
is answered as a shell's call is. Outside a session neither variable is set and nothing changes. The
endpoint accepts only the token of a session the Host is running, and only from the machine itself.

### Remote Runtime

Another machine can run Jobs on this one through Remote Runtime ([remote-runtime.md](remote-runtime.md) covers both
sides). On the machine that does the work:

```text
astera runtime start --listen 100.64.0.5     listen on that address (default 127.0.0.1, port 47831)
astera runtime pair --full-control --name laptop   a one-time pairing string, valid 10 minutes
astera runtime clients                       who is paired
astera runtime revoke --id <clientId>        unpair one and close its connections now
astera runtime stop                          stop listening; the Host and its Jobs keep running
astera runtime shutdown [--force]            turn this Runtime off until the next `runtime start`
astera runtime limits [--job-workers 4]      show or change what it keeps free and how many Job agents run at once
astera runtime update [--now]                change to the newer version installed here, when its work is done
astera runtime restore                       the copies from before each new version; --copy puts one back
astera runtime logs --human                  the last lines of the Host's log; --list names the others, --follow goes on
astera runtime diagnose                      one zip with the checks and the logs, for whoever helps with a problem
astera runtime serve                         for an OS service: keep a Host running while Remote is on
```

`start` writes `remote-runtime.json` in the profile, makes this machine's identity the first time (a key and a
certificate kept owner-only under `remote/`), starts a Host if none runs, and waits until the Gateway listens.
Every later Host start, by the app, `astera host start` or an MCP client, starts the Gateway again while Remote is on,
and the Host does not leave idle while it is on.

`shutdown` turns the Runtime off where `stop` only closes the door. It marks the Runtime shut down in
`remote-runtime.json` and asks the Host to leave, so its sessions, runs and terminals end with it. Remote stays on and
the address and port are kept: `runtime start` clears the mark and brings the Runtime back as it was, and nothing else
does. Until then no Gateway opens from any Host, a Host started on that computer (by the app, `astera host start` or an
MCP client) is not held from leaving idle by Remote, and `runtime serve` starts no Host and looks at the settings every
2 seconds. It is refused in an agent session (5), while the Astera app is open on that computer with or without
`--force` (6), and without `--force` while anything is still running, saying how many (6). A Host that does not leave
within 35 seconds is a timeout (7) with the mark already written. `runtime status` says `shutDown: true` and one line
for it. When the `astera-runtime` service is active and no Host answers, `runtime start` waits up to 20 seconds for the
service to start the Host, so that it runs inside the unit, and starts one itself only after that. The answer says
`startedByService: true` when the service did.

`update` changes this Runtime to the newer Host package installed on it. The Runtime waits for Jobs, for sessions making
an answer and for runs, holds new Job work meanwhile and changes by itself; the command prints what it waits for and what
ends. `--now` changes at once and waits up to two minutes for the new version to answer; `--cancel` calls a waiting change
off. It is refused in an agent session (5), and with 6 when no newer version is installed, while the Astera app is open on
that computer, and, without `--now`, when the running Host is from before this command. What is waited for and what ends:
[Upgrading and going back](remote-runtime.md#upgrading-and-going-back).

`restore` with no flag lists the copies of the Job records and settings that were made before each new version, with the
version that wrote them. `--copy <name>` puts one back while no Host runs, keeping what was there as a copy too. An older
version that refuses a newer one's records answers `CONFLICT` (6) with `details.code` `RECORDS_NEWER`, `details.installed`
and `details.writtenBy`, from `host start`, `runtime start`, `runtime update` and `restore` alike.

`logs` reads this computer's Astera logs from their files and asks no Host, so it answers when the Host is what died.
With `--human` it prints the last 200 lines of the Host's own log, `--lines <n>` as many as you ask for, `--name <log>`
another one, and `--list` the names there are. `--follow` prints the last lines and then each new one until Ctrl+C.
Without `--human` the answer is `{ name, text, lines }`. `--page` gives one page of a log with the cursors `start` and
`end`: `--before <start>` is the page ahead of it and `--after <end>` what came since, over a rotation too, which is how
the app reads a log over SSH. Secrets are taken out before anything is printed. Refused (5) in an agent session.

`diagnose` writes one zip with the checks, versions and logs into this folder, or where `--out` says; a file that is
there is not replaced (6). The running Host makes it; with none, an older one, or one that does not answer in 40 seconds,
this command makes it, and `why` in the answer and in the file says so. `leftOut` lists what is not in it, or not whole:
what other programs wrote is left out unless `--all-logs`. `--stdout` writes no file and answers its bytes as base64 with
their `sha256`. It tries the internet addresses this computer's agents need. What goes in, what is hidden and which
addresses is in [remote-runtime.md](remote-runtime.md#logs-and-diagnosis). Refused (5) in an agent session.

`limits` shows or changes what this Runtime keeps for itself: `--job-workers <n>` is how many of the Jobs' work agents
run at once (1 to 32, 6 by default), `--free-disk <gb>` how much disk it keeps free (0 to 1000 GiB, 5 by default) and
`--free-memory <percent>` how much memory it keeps available (0 to 50, 5 by default). Under any of them a Job's next
work agent waits to start and starts by itself when there is room; `0` for the disk or the memory never waits. With no
flag it prints the three values, `waiting now` with how many wait and why when a Host answers, and whether Remote is
on, since the limits apply only then. With a flag it writes `remote-runtime.json`, a running Host takes the change at
once, and the output says whether one did. A value out of its range is a usage error (2) naming the flag and the
range, and a change is refused in an agent session (5). When the file was written and a running Host could not be told,
the command fails and says the limits were saved: that Host goes on with its earlier limits until the command is run
again or it restarts. A start this Runtime holds back answers `CONFLICT` with `details.code` `RUNTIME_HOLDS_WORK`. What
waits, what never does and where the app shows it:
[When a Runtime runs short](remote-runtime.md#when-a-runtime-runs-short).

The pairing string carries a secret code and this machine's fingerprint. Give it to the other machine directly, not
through a chat or a ticket. The other machine checks the fingerprint before it sends anything, so a different machine
answering at that address is refused. Five wrong codes burn the code.

Listen on a private network, a VPN or Tailscale. Do not forward the port to the internet. A pairing is read-only
unless `--full-control` is given; a read-only controller can read Jobs, Runs and Tasks but not change them.

On a computer you already reach with `ssh`, `astera runtimes add --ssh <destination>` pairs over SSH instead: it runs
`astera` there to fetch the pairing itself, nothing listens on the network, and every later connection goes through
`ssh -W` ([remote-runtime.md, Connect over SSH](remote-runtime.md#connect-over-ssh)). `--host-key SHA256:...` confirms a
server key this computer does not know yet, `--remote-command <path>` names `astera` there when SSH's PATH does not have
it, `--start` turns Remote on there on its own 127.0.0.1, and `--full-control` asks for full control. A failure carries
`details.reason` (`ssh-host-key-unknown`, `ssh-auth`, `remote-off` and the rest, listed there).

On the controller, the machine that paired with it:

```text
astera runtimes ping   --id office                  does it answer now, and with which Astera and OS
astera runtimes get    --id office                  its setup, read now and compared with this computer
astera runtimes expect --id office --add skill-a    expect this computer's skill-a there too
astera runtimes disconnect --id office              stop reaching it from this computer; nothing there stops
astera runtimes reconnect  --id office              reach it again
```

`disconnect` marks the pairing on this computer and dials nothing. From then the app, `astera --runtime office ...`,
`runtimes ping` and the MCP server answer `RUNTIME_DISCONNECTED` (exit 6) for it without connecting, and the app ends
its preview forwards and downloads; `runtimes get` shows the last report kept, with that code as the reason nothing newer
was read, and exits 0. Jobs, sessions and terminals on the Runtime go on, and the pairing stays there: this is not
`runtimes remove`, and it revokes nothing. `runtimes list` shows `disconnected: true` for it. The mark survives a
restart of the app and of this computer. `reconnect` clears it and dials nothing itself: the next command, or the app,
connects. Pairing again clears it too. Both are a person's commands, refused in an agent session (5), and Disconnect
and Reconnect in the app do the same.

Disconnecting, stopping everything on a Runtime and turning its Astera off end three different things:
[remote-runtime.md](remote-runtime.md#disconnect-stop-everything-turn-off) sets them side by side, with how each is
undone.

`get` reads the Runtime's report: its extensions, agent profiles, permission setting, policy, sandbox, credential
names, secret store and findings counts. These are names, states and counts; no secret value, path, command line or
Rule text leaves that computer. `get` keeps the report as the last one read, with when it was read, and compares it with
this computer's extensions. The Runtime answers only a person's own shell. An agent session is refused there, as an MCP
client is. A Runtime on an older Astera cannot report, and `get` says to update Astera there.

When the Runtime does not answer, or does not answer in time, `get` shows the last report kept with its read time, says
it does not answer, and still exits 0. A Runtime too old to report also exits 0, with the last report kept and the line to update Astera there.
Any other refusal is an error with a non-zero exit, and no report is shown: `RUNTIME_PERMISSION_DENIED` when the Runtime
refused the asker (an agent session), `FAILED` when it sent a report this computer cannot read. Neither changes the
report kept. `--json` gives the same as data (`RuntimeDetail`): `runtimeId`, `name`, `fingerprint`, `permission`,
`createdAt`, `lastSeenAt`, `facts` (what its last sign-in said: `asteraVersion`, `platform`, `hostProtocol`,
`capabilities`, `readAt`), `here` (this Astera's version), `older`, `answering`, `snapshot` (`readAt` and `report`),
`refusal` (`code` and `message`, when no fresh report came) and `comparison`, a row per extension here and per one only
there.

On a Runtime where the app does not run, its own shell sets it up (see [remote-runtime.md](remote-runtime.md)):

```text
astera accounts add    --provider claude --label work      register an account; the answer gives the line to sign it in
astera accounts remove --id <accountId>                    forget one
astera settings get                                        the permission mode, Job Continuity, and whether work is placed
astera settings set    --permission-mode ask               ask or skip; --job-continuity on or off
```

`runtime start` writes the profile's settings the first time, when there is no settings file, and says
`settingsCreated: true`: ask mode, Job Continuity on, and a Host already running reads Job Continuity again. A file the
app wrote when it opened on the profile is left as it is, with the app's own defaults (skip, Job Continuity off): check
with `settings get`. `settings` and `accounts add` and `remove` are this machine's profile only, so `--runtime` never
reaches them. `settings set`, `accounts add` and `accounts remove` are refused in an agent session (5), on a profile the
app is running on (6), since the app owns these files then, and when the profile's Host is running but does not answer
(7, or 9 for a Host of another build). `settings set` tells a running Host to read Job Continuity again.
`accounts add` without `--config-dir` uses the provider's own folder (`~/.claude`, `~/.codex`) and refuses a folder that
another account already has. Setting `skip` adds a `note`: a Claude account that has never accepted Claude's consent for
skipping permissions stops at it.

`runtime status` also answers `install` and `checks`. `install` says what runs this CLI: `kind` (`host-package` for the
Linux Host package, `app`, or `source`), `version`, `node` and `arch`. `checks` is what a new server still needs, in
this order, each `{ id, status, message, fix?, code?, params? }` with `status` `ok`, `warn`, `fail` or `skipped`: `terminal` (node-pty
loads), `settings` (the file, the permission mode and Job Continuity), `accounts` (at least one, each folder there and
owner-only), `login` (each account signed in, one that signs in with a key or through another provider left out: `warn` with
code `login.none` and their names in `ids`), `agents` (`git`, and `claude` or `codex` when an account uses it, on the PATH the Runtime uses: the
installed `astera-runtime` unit's, else the running Host's, else the shell's), `service` (the unit installed, enabled,
running, and lingering), `port` (another program holds the port other computers connect to: `warn` with code `port.inUse`;
`skipped` with Remote off), `sandbox` (`bwrap`, `socat` and `rg` there and user namespaces not restricted, on Linux),
`version` (the running Host is this install's), `disk` (free space on the tightest of the disks the projects and
Astera's own folders are on: `warn` below 20 GiB, `fail` below 5 GiB), `memory` (how much is in use, as the running
Host reads it), `worktrees` (the Job worktrees the Runtime gave up removing: `warn` with code `worktrees.leftover`,
how many in `n` and up to five of their paths in `paths`), `media` (`ffprobe` on the Host's PATH, which a
video's length and size are read with) and `desk`. On a computer other computers connect to, `disk` fails below the
amount the Runtime keeps free instead of below 5 GiB, with code `disk.holding`, and `memory` fails with
`memory.holding` below the share it keeps available. Either message ends "so new Job work waits": both are where a
Job's new work agents wait to start (see `astera runtime limits`). With no Host running, `disk` reads the profile folder's disk
alone and `media` the shell's PATH, each message says so, and `memory` is `skipped`. A `warn` or `fail` carries `fix`, the line that mends it, and
`code`, a stable name for which case it is (`disk.low`, `service.noLinger`), with `params` when the case has values
(`{ "free": 12 }`): a script reads those instead of the sentence.
`--human` prints the Runtime's own lines (what Remote listens on, its identity, the Host and its Gateway with the reason
it failed, the paired clients) and then a line per check. Status still exits 0 whatever the checks say: a script reads `checks`. Never a credential: `accounts` reads
each folder's mode, and `login` whether the login file is there and the expiry written in Claude's, nothing more. It
tries no address on the internet; `runtime diagnose` does.

`ping` exits 0 whether the Runtime answers or not, and `answers` says which, with the code when it does not. When the
Runtime no longer accepts this pairing, a different computer answers at that address, or the two Astera versions
cannot talk to each other, `ping` is an error with a non-zero exit, as `get` is: `RUNTIME_AUTH_FAILED`,
`RUNTIME_IDENTITY_CHANGED` or `RUNTIME_PROTOCOL_MISMATCH`, with the sentence Settings › Remote Runtimes says for it.

`expect` names the extensions of this computer, by their ids from `astera ext list`, that should be on the Runtime too.
`--add` and `--remove` take comma separated ids, and with neither it lists them. `--add` refuses an id that is not on
this computer; `--remove` also takes an id that is still in the stored list. `get` then says of each expected one
whether it is not there, different there, off there, missing a secret there, or the same. Nothing installs there
from here: install, update or turn it on in that computer's own Settings › MCP & Skills. An agent session can list the
ids but not change them: taking one off the list hides what `get` would say of it, as ignoring a finding does.

### Plugins

A plugin is a folder with a `package.json` whose `astera` field names its entry file, the Plugin API it is written
for, and the permissions it asks for. Install one from its folder, or from npm when it is published there. To write
one, see [the plugin guide](plugins.md).

```text
astera plugins install --path ./my-plugin            shows what it is and asks for, installs nothing
astera plugins install --path ./my-plugin --yes      approves what it asks for and installs it
astera plugins install --path ./my-plugin --grant jobs.read   approves only jobs.read
astera plugins install --npm @acme/astera-jira --yes            the same, for a plugin published on npm
astera plugins install --file ./my-plugin-0.1.0.tgz --yes        the same, for a package plugins pack made
astera plugins list                                  what is installed, its status, what it was granted and what it offers
astera plugins disable --id <pluginId>               keep it installed but do not run it
astera plugins remove --id <pluginId>                uninstall it, keeping its settings and data for an install from the same place
astera plugins logs --id <pluginId>                  the last lines of its log
astera plugins tools                                 the tools the running plugins offer agents
astera plugins call --plugin <id> --tool <name> --input <json>   call one, as an agent does
astera plugins audit [--id <pluginId>]               what happened to plugins, a removed one too
astera plugins doctor --id <pluginId>                what could keep it from running; exit 1 if anything does
astera plugins grants --id <pluginId>                what its panels were allowed: addresses, secrets by name, stored state
astera plugins grants --id <pluginId> --revoke-origin https://api.example.com   takes that address back
astera plugins settings --id <pluginId>              its settings; a secret one only as set or not
astera plugins configure --id <pluginId> --set baseUrl=https://jira.example.com
printf %s "$TOKEN" | astera plugins configure --id <pluginId> --stdin token   a secret, off the command line
astera plugins validate --path ./my-plugin           checks the folder as an install would; exit 1 naming each problem
astera plugins init my-plugin --template ui          writes ./my-plugin: ui, host, check, source, tools, agent or adapter
astera plugins pack --path ./my-plugin               writes my-plugin-0.1.0.tgz beside it, with its sha256
astera plugins dev --path ./my-plugin --yes          installs it, then again each time it changes; Ctrl+C stops
astera plugins test --path ./my-plugin               runs it against a fake Host; exit 1 naming each failed check
```

`plugins test` runs a copy of the folder in Astera's plugin runtime against a fake Host, without the app, and checks that
it starts, answers its capability (a job source lists, reads and builds a Job; a completion check answers; an event or
notification plugin keeps running after one), starts again after its process is ended from outside (`crash`), keeps
running when the calls it was not granted are refused, and stops within 5 seconds of being asked. A completion check is
also asked about two commits of a git repository the test makes (`stale`): an answer naming another commit than the one
it was asked about fails, as Astera counts it as could not tell; without git that check is skipped. A restricted UI plugin's page is checked against what a panel allows, and a themes
only plugin's themes are said to keep the theme rules. Each agent a plugin adds is checked last: a program of its own is
looked for on PATH (`<agent> program`; not found, nothing of it starts), its declared version read (`<agent> version`) and
its terminal line said (`<agent> terminal`); its chat is asked, through Astera's own ACP client, initialize, a new
session, one prompt, a cancel and the close, each a check of its own (`<agent> initialize` and so on), the first that fails
ending that agent's checks with every process it started. `--set
key=value` gives the settings it needs, and `--fixtures <file>` the Host's answers: a JSON file
`{ "host": { "<command>": <body> or { "status": <n>, "body": <v> } }, "check": { "input": { ... } } }`, answered only for a
call the plugin was granted, with `check.input` merged over the input a completion check is asked with. It runs the
plugin's code on this machine, as an install would.

`plugins dev` installs a folder as `install` does, with your approval, then watches it: once a change has settled it
checks the folder as `validate` does and installs it again with the same grant, and an open panel of the plugin takes the
new page by itself. A folder with problems is not installed. One that asks for a new permission, capability or trust
level is asked about in the terminal dev runs in: it prints what changed and `Install with these? [y/N]`, and `y` installs
with the new permissions granted, which then become the approval; anything else leaves it not installed while dev keeps
watching. With no console to ask in (or `--quiet`) it waits for you to run `dev` again; in `--json` output the
`needsApproval` event is the question. dev will not start over an install of the same id it did not make (it names
where that came from and `astera plugins remove`); a folder install from the very folder it watches it takes over as its
own. Every install it makes is marked as in development. Its install goes when dev ends, keeping the plugin's settings
and secrets for the next `dev` of the same id: on Ctrl+C dev removes it itself, and because dev holds it by a connection
to the Host, the Host removes it when that connection goes for any other reason too (Ctrl+C on Windows, a closed terminal,
a killed process). An install that is not a dev install starts with none, and `astera plugins remove --id <id>` deletes
what was kept for an id no longer installed. When the Host does not answer dev's removal within 10 seconds, dev says the
install is still there and how to remove it. Like every install, it is refused inside an agent session.

`plugins guide` prints the guide to writing a plugin that ships with this Astera, for a person or their coding agent:
choosing a trust level, the manifest, the loop from `init` to `publish`, and what an agent must not do. `--api` prints
the reference of the plugin SDK this Astera ships beside instead, the same page as [the API reference](plugin-api.md).
Neither needs a Host. An agent session started by Astera finds it through the `astera-plugin-authoring` skill.

`plugins validate`, `plugins init` and `plugins pack` are for whoever writes a plugin: they start no Host and change
nothing in Astera, so they work without the app and inside an agent session.

`validate` names each problem by a code (`MANIFEST_INVALID`, `ENTRY_MISSING`, `UI_MISSING`, `SCRIPT_MISSING`,
`COPY_REFUSED`, `LAYOUT_REFUSED`, `MANIFEST_UNREADABLE`), the manifest field it is about when there is one, and the sentence an install
would give. What an install still takes is a warning, not a problem: a plugin this Astera would not run
(`INCOMPATIBLE`), no license named (`LICENSE_MISSING`), one Astera does not know (`LICENSE_UNKNOWN`), no LICENSE file at
the top (`LICENSE_FILE_MISSING`), a name the official registry keeps for Astera's own plugins (`NAME_RESERVED`), and
`@astera-app/plugin-sdk` carried in `bundleDependencies` with no script of the plugin importing it (`SDK_UNUSED`: its types
are for an editor, so it belongs in `devDependencies`). `pack` passes the same warnings on, and `registry-validate` names
an `SDK_UNUSED` package for the maintainer.

`init` writes a new folder from a template (`ui`, a panel; `host`, a plugin Astera runs; `check`, a completion check;
`source`, a job source; `tools`, tools for agents; `agent`, an agent on a program of yours; `adapter`, an agent whose
program is a script in the plugin) and refuses a folder that already holds files. Its package.json names the license, Apache-2.0
unless `--license MIT` says otherwise, with the LICENSE file beside it, and pins the plugin SDK this Astera ships beside
as a devDependency, for an editor's types only. An MIT license names its copyright holder: `--author`, else git's
`user.name` where the folder goes; with neither, nothing is written.

`pack` makes a package of a folder that validates: the same bytes each time the same Astera packs it (npm's layout,
entries in order, one fixed time). What goes in follows npm: `files` in package.json chooses the files (package.json, a
README, a LICENSE and the entry and ui always go in), and `node_modules` stays out but for what `bundleDependencies`
names. A dependency the package would not carry is refused (`DEPENDENCIES_NOT_PACKED`), since `install --file` fetches
nothing. `package-lock.json` goes in only beside bundled dependencies, whose versions it records; with bundled
dependencies and no lockfile, the package is made and the answer warns (`LOCKFILE_MISSING`). It reads the package back as `install --file` will before writing it, leaves out and names `.git`, OS junk and
credentials anywhere (`.env` but `.env.example`, `.npmrc`, `.netrc`, SSH keys and the like) and, outside bundled
packages, keys and certificates, and answers its sha256 and npm integrity.

**A plugin with a host entry runs trusted code on this machine.** It can do anything you can, and its permissions
limit only what it asks Astera for: they are not a sandbox. Install plugins you trust, as you would any program. A
restricted UI plugin (Plugin API 2, a `ui` page and no entry) starts no program, and its install says so instead; a
themes only plugin (neither) runs no code and shows no page.

Without --yes or --grant, `install` installs nothing and exits 2, printing what the plugin is, what it asks for and
what it would replace. `--grant ""` grants no permission at all.

The folder is copied into the profile (`<profile>/plugins/installed`), so later edits to it do nothing until you
install it again. Installing the same plugin again replaces the copy and asks for your approval again. Installing it
from another place than the installed copy's (another folder, npm, a package file, another catalog or publisher)
also says where the installed copy came from, and `--yes` approves that with the rest; an install whose approval does
not name it is refused with exit 6.

Each install of a plugin with a host entry is checked: the new copy passes once it has run for 30 seconds with no
crash. The install answers at once, with its `operationId` and `activation: "checking"`, and until the check ends
`plugins list` and `plugins get` say `checking that it starts`; while a disabled plugin, Safe Mode or a missing setting
holds the start, they say nothing of it, and the install’s answer says `checked once it starts`. An update that fails
its check puts the last copy that passed back by
itself, with its version, source and permissions and none of its settings or secrets touched, and `plugins list` says
`rolled back from <version> to <version>: <reason>` until the plugin is next installed. A previous version this Astera
no longer runs, or one the catalog revoked, is not restored, and an install `plugins dev` made never rolls back. One
change to a plugin runs at a time: an install of a plugin while another is running or waiting is refused with exit 6,
naming that change's operation id.

The Host checks the plugin catalog by itself: at its start from the index it kept (no network), then every 6 hours
while a plugin is installed, turning off what the catalog that is set revokes ([the plugin guide](plugins.md#catalog)
says what else it does and never does). `plugins catalog-configure --auto-check off` stops the network checks and
`--auto-check on` checks at once; `plugins catalog` says when revocations are not checked automatically. `plugins list`
and `plugins get` say what the catalog says about each plugin: `update available: <version>`, `revoked: <reason>` with
`install <version> instead` when a newer version is there, `the catalog revoked this version: <reason>` for an
install from somewhere else, which keeps running, and `deprecated: <reason> (replaced by <name>)` for an install from
this catalog that its catalog no longer maintains. `plugins catalog-install` says the same before it is approved, and
`plugins catalog` names the deprecation in a plugin's last column.

An update's approval says what the new version newly asks for (`New: ...`), what it no longer asks for, and a trust
level or publisher it changes. On an update, `--yes` grants only what the installed copy was granted and the new
version still asks for, and is refused with exit 2, naming what is new, when the update asks for any new permission or
network address or changes the trust level or publisher: approve that with `--grant <list>`. An update backs up the
plugin's settings and panel data first (`plugins get` lists the backups). Going back to an older version also needs
`--restore-data`, which puts back the data backed up from that version (recommended; secrets stay as they are, and
today's data is backed up first), or `--keep-data`, which keeps today's data; without one the command shows what each
does and exits 2. `plugins rollback --id <id>` goes back to the newest older version the catalog that is set offers
(`--version` names another) for a plugin installed from it. `plugins auto-update --id <id> --on` lets a plugin installed
from that catalog update by itself after the Host's checks when an update asks for nothing new; `plugins list` and
`plugins get` then say `auto-update on`, `auto-update waits for <version>: <reason>`, `<version> skipped` after going
back, `auto-update skips <version>: you cancelled it`, and `auto-updated from <version> to <version>`.

`plugins progress` lists what is being installed: each install and catalog download with its stage (`downloading`, with
its bytes and, from the catalog, its size; `installing dependencies of`; `copying`; `placing`). `plugins cancel --id <id>`
cancels it before it is placed: nothing is installed, the plugin stays as it was, and the install answers that it was
cancelled (exit 6, `details.cancelled`, no next step); `plugins progress` says `(cancelling)` until it has stopped. Once it
is placing the copy it can no longer be cancelled, and a second cancel of one already cancelling is refused (both exit 6,
with `details.reason` `committing` or `cancelling`). A cancelled auto-update does not install that
version again by itself. A version that names platforms is never offered or installed on another platform.

`plugins registry-snapshot --out <snapshot.json>` is a maintainer's command for astera.run: it verifies the official
catalog with the trust root built into this Astera, as the Host does, refuses an expired index, checks every screenshot
against its sha256 and writes a snapshot the site's build renders, with the screenshots in the `screenshots` folder
beside it, which it replaces each time (a `screenshots` folder it did not write is refused, never replaced). A failure
leaves the previous snapshot and screenshots as they were. `--index <url or path> --key <id=publicKey>`
snapshots another index instead, checked with that key. It also prints how much the snapshot lists: packages and their
versions, official and community, deprecated, and the versions the index revokes (`counts` in its JSON).
[The registry guide](plugin-registry.md#the-snapshot-for-asterarun) says when to run it.

`plugins remove` keeps the plugin's settings, panel data and backups for an install from the same place, deletes its
secrets and what its panels were given, and says both: `kept its settings and panel data (...) in <folder>`, how to delete
them, and `deleted its secrets: ...; a token you gave it may still work at its service: revoke it there`. `--delete-data`
deletes everything. An install of the same id from another place deletes what was kept, and its approval says so; the
install's answer says `used the settings and panel data kept from the earlier install` or that it deleted them. `plugins
list` lists the kept data under `kept data of removed plugins:`, and `plugins remove --id <id>` for an id that is not
installed deletes it.

An update, a turn off or a removal of a plugin whose agents are in use waits for them: while a chat or terminal of one of
its agents is open it is refused with exit 6, naming them (`error.details.sessions`), and `--end-sessions` ends them first
and goes on (their conversation history stays). While one of its agents works on a Task it is refused even with
`--end-sessions`, naming the Tasks (`error.details.busy`): work is never ended, so it waits until that work ends. Auto-update waits the same way, and `plugins list` says
what uses them. Safe Mode and a revoked version end the sessions of its agents at once, and `plugins audit` records each.

`plugins disable`, `plugins remove` and `plugins safe-mode` also work with no Host running, for when the Host is what does
not start: they change the profile under a lock a starting Host waits for, answer with `(with no Host running; the Host
reads it when it starts)`, and are recorded in `plugins audit`. A Host that starts between the command's first try and its
lock makes the command ask to be run again, and the Host answers it then. A command a Host took and did not answer (it
stopped first) is not done again with no Host: it ends with the request id to check once a Host answers.

A link inside
the folder that leads outside it stops the install; bundle the plugin or replace the link with a copy. A copy holds
plain files and folders, so dependencies installed with pnpm's isolated layout (`node_modules/.pnpm`) or npm's linked
strategy (`node_modules/.store`) cannot work from it and stop the install too: bundle the plugin, or install its
dependencies hoisted. A dependency in its `package.json` that is not in the folder's own `node_modules` stops it as
well, naming it: run `npm ci` or `npm install` in the folder first. A plugin written for a
newer Astera, or for a kind of plugin this Astera does not run yet, installs but does not run, and `plugins list`
says why.

From npm, Astera runs your own `npm` when Node.js is installed, so the registries, scopes and tokens in your
`.npmrc` apply. On a computer without it, Astera fetches npm 11.21.0 from registry.npmjs.org once, through the proxy
`HTTPS_PROXY` names if there is one (as npm does, `NO_PROXY` too), checks it against the hash it ships with, keeps it in
`<profile>/plugins/npm` and runs it on its own Node; a copy that lost a file is fetched again, and deleting the folder
is safe. Node.js installed while Astera runs is found on the next install, with no restart. When the fetch cannot
reach registry.npmjs.org or is refused (a company network, a firewall or a proxy may block it), or what comes back is
not that npm, the answer says so with the reason; install Node.js or install the plugin from a folder instead.
`--npm` takes a package name, with `@version`, `@tag` or a `^` or `~` range if you like; a URL, a git
or file source, or an alias is refused. `npm pack` fetches the package and Astera unpacks it itself, refusing a
package that holds a link or a path outside it, or a file name Windows cannot keep. Its dependencies, when it has
any, are installed with `--omit=dev` in a folder of Astera's and moved into its own `node_modules`: npm never runs
inside the package, so nothing in it (an `.npmrc`, a program named like npm or git) is read or run. No install script
runs, from the package or its dependencies, and the version installed is exactly the one shown. When npm fails, the answer carries its last lines, with registry tokens taken
out.

Only the app and a person at their own shell manage plugins: inside an agent session (`ASTERA_SESSION` is set) the
changes are refused with exit 5, and MCP clients and remote controllers cannot reach them.

An enabled plugin runs while the Host runs, as a process of its own on the Node inside Astera; no Node install is
needed. A native addon loads there only if it was built for that Node, as N-API addons are; `plugins doctor` warns
about any it finds. Its `ctx.astera` reaches Astera
only within the permissions you granted. What it prints, and when it starts, stops or crashes, goes to its log
(`<profile>/plugins/logs`, read with `plugins logs`). A plugin that crashes is started again after 1, then 2
seconds; the third crash without 30 seconds of steady running marks it `failed`, and it stays stopped until
`plugins enable` starts it again or the Host restarts. Plugins do not keep the Host running.

A plugin's manifest may declare settings (`astera.settingsSchema`). `plugins configure` sets them, one `--set` or
`--unset` each, and a running plugin starts again with the new values; a plugin missing a required setting waits,
and `plugins list` says which. The answer ends with how the plugin stands: a plugin that `failed` stays stopped after
`plugins configure` until `plugins enable` starts it again. A secret setting, and any secret a plugin keeps itself, is
kept in that plugin's own store under the profile: it is never shown back (`plugins settings` says only whether it is
set), no other plugin can read it through Astera, and it is replaced by `[redacted]` in the plugin's log and in the
reason `plugins list` gives, each line of one that runs over several lines too; a value shorter than 4 characters is
not hidden, as it would take ordinary words out of every line. Give a secret with `--stdin <key>` so it stays off the command line.
Removing a plugin deletes its settings and secrets, and says so if it could not.

The app's Settings → Plugins does the same: it lists each plugin with its status and permissions, installs a folder
after showing what the plugin asks for (uncheck a permission to withhold it), and configures, enables, disables,
removes and shows the log of each.

### Job sources

A Job can start from a ticket: an issue of a project's GitHub repository, or an item of a job-source plugin (a Linear
issue with [the Linear sample](../examples/plugins/linear-source), say). `sources list` names the sources, each ready
or with why not; `sources items` lists a page of a source's items and `sources show` reads one whole; `jobs
create-from-source` makes a Job from one.

```text
astera sources list                                                GitHub issues and the job-source plugins
astera sources items --source github --project <projectId>         the open issues of the project's repository
astera sources items --source astera-linear-source --query login   a search; --cursor <nextCursor> for the next page
astera sources show --source astera-linear-source --item ENG-123   one item, read whole
astera jobs create-from-source --source github --item 12 --project <projectId> --coordinator-account <accountId>
```

GitHub issues need `--project` (its `needsProject` is true): they are the open issues, not pull requests, of the
repository the project folder's remote names, read with your `gh`. An issue a non-member wrote is listed with
`selectable: false` and the reason, and cannot become a Job. A plugin source ignores `--project`. Each item carries
`jobs`, the ids of the Jobs already made from it; a second Job from the same item is allowed.

`jobs create-from-source` returns the Job, with no run yet, as `jobs create` does, and takes its flags but `--objective`
and `--cwd`: Astera writes the objective, and the Job works in the project's folder. The objective names the item and
quotes its text as data inside a block the text cannot close, since someone else wrote it. The Job keeps the item as its
`source` (`{ id, itemId, label, title, url }`), which `jobs get` shows; the app and `jobs list --human` name the Job by
its `title`, the ticket's own, and the app links to the ticket. The same `--request-id` never makes two Jobs.

What a refusal means: `INVALID_ARGUMENTS` (exit 2) a flag missing, or an item id no source gives (longer than 200
characters, or with a control character); `PERMISSION_DENIED` (exit 5) an item that cannot be picked (a GitHub issue a
non-member wrote, or a closed one); `NOT_FOUND` (exit 4) an unknown source, project or GitHub issue, or a pull
request's number; `CONFLICT` (exit 6) `gh` missing or logged out. A plugin source that does not run, one that throws
and one that takes more than 15 seconds are `FAILED` (exit 1), the message saying which: the source's status and
reason, what it threw, or the time it had. `jobs-create-from-issue`, which agents used before job sources, still
answers `CONFLICT` for a closed issue or a pull request.

The commands reach this machine's Host only: a paired Runtime's sources are not listed, plugins cannot call them, and
an agent session may make a Job from a source as it may with `jobs create`. Writing a job source:
[the plugin guide](plugins.md#job-source-plugins).

## Command reference

Every command is a noun and a verb. A noun with no verb is rejected with the list of its verbs, so
`astera jobs` tells you what `jobs` can do.

**A flag that a command does not take is refused with exit 2.** The message names the flag and lists
the flags the command does take, and `nextSteps` is that command's `--help`. Nothing is mapped to a
flag it resembles, so `--timeout 30m` is refused rather than read as `--timeout-ms`. The global flags
(`--json`, `--human`, `--quiet`, `--no-keepalive`, `--verbose`, `--request-id`, `--retry`) are never refused as unknown,
though a command can still refuse one for its own reason, as the `host` and `skills` commands do
with `--request-id` (below). The
commands agents use inside sessions (see the end of this section) are not checked this way: the guide
and sessions started by older builds pass them flags they ignore, and refusing those would break a
running coordinator over a flag that never did anything.

A flag's value may be written `--name value` or `--name=value`. A flag that takes no value, such as `--dry-run`, refuses an inline value (`--dry-run=true`) with exit 2.

```text
astera version                           CLI, app and protocol versions
astera status                            is the orchestrator there, and what is running

astera host    status | stop
astera host    start  [--replace] [--after <n>]

astera runtime status | stop | clients | serve
astera runtime start   [--listen <addr>] [--port <n>]
astera runtime shutdown [--force]
astera runtime limits  [--job-workers <n>] [--free-disk <gb>] [--free-memory <percent>]
astera runtime update  [--now] [--cancel]
astera runtime restore [--copy <name>]
astera runtime logs    [--list | --name <log>] [--lines <n>] [--follow] [--page] [--before <cursor>] [--after <cursor>]
astera runtime diagnose [--out <file>] [--all-logs] [--stdout]
astera runtime pair    [--full-control | --read-only] [--name <n>]
astera runtime revoke  --id <clientId>

astera settings get
astera settings set    [--permission-mode <ask|skip>] [--job-continuity <on|off>]

astera runtimes list
astera runtimes add    [--ssh <destination>] [--host-key <SHA256:…>] [--remote-command <path>] [--start] [--full-control] [--pair <string>] [--address <host>] [--port <n>] [--code <code>] [--fingerprint <fp>] [--name <n>] [--replace]
astera runtimes remove --id <runtimeId|name>
astera runtimes get    --id <runtimeId|name>
astera runtimes ping   --id <runtimeId|name>
astera runtimes expect --id <runtimeId|name> [--add <ids>] [--remove <ids>]
astera runtimes disconnect --id <runtimeId|name>
astera runtimes reconnect  --id <runtimeId|name>

astera plugins list
astera plugins get     --id <pluginId>
astera plugins install [--path <folder>] [--npm <package>] [--file <package.tgz>] [--yes] [--grant <list>] [--restore-data] [--keep-data] [--end-sessions]
astera plugins enable  --id <pluginId>
astera plugins disable [--id <pluginId>] [--all] [--end-sessions]
astera plugins remove  --id <pluginId> [--delete-data] [--end-sessions]
astera plugins logs    --id <pluginId> [--lines <n>]
astera plugins audit   [--id <pluginId>] [--lines <n>]
astera plugins doctor  --id <pluginId>
astera plugins grants  --id <pluginId> [--revoke-origin <origin>] [--delete-secret <name>]
astera plugins settings  --id <pluginId>
astera plugins configure --id <pluginId> [--set <key=value>] [--unset <key>] [--stdin <key>]
astera plugins validate --path <folder>
astera plugins init <name> --template <kind> [--license <id>] [--author <name>]
astera plugins pack --path <folder> [--out <file>]
astera plugins dev --path <folder> [--yes] [--grant <list>]
astera plugins test --path <folder> [--set <key=value>] [--fixtures <file>]
astera plugins guide [--api]
astera plugins tools
astera plugins call --plugin <pluginId> --tool <name> [--input <json>] [--project <project>] [--call-id <id>]
astera plugins catalog [--refresh]
astera plugins catalog-configure [--url <index>] [--key <id=publicKey>] [--clear] [--auto-check <on|off>]
astera plugins catalog-install --id <pluginId> [--version <version>] [--yes] [--grant <list>] [--restore-data] [--keep-data] [--end-sessions]
astera plugins rollback --id <pluginId> [--version <version>] [--yes] [--grant <list>] [--restore-data] [--keep-data] [--end-sessions]
astera plugins auto-update --id <pluginId> [--on] [--off]
astera plugins progress
astera plugins cancel --id <pluginId>
astera plugins safe-mode [--on] [--off]
astera plugins publish --path <folder> --artifact-url <url> --publisher <name> [--category <category>] [--out <file>] [--registry <folder>] [--out-dir <folder>] [--publisher-name <name>] [--dry-run]
astera plugins registry-validate --path <index.json> [--official] [--previous <index.json>] [--key <id=publicKey>] [--same-stamp] [--fetch-artifacts] [--key-list <keys.json>]
astera plugins registry-sign --path <index.json> --key-file <pem> --key-id <id> [--reviewed <index.json>] [--official] [--previous <index.json>] [--key <id=publicKey>] [--fetch-artifacts] [--key-list <keys.json>]
astera plugins registry-keygen --out <folder> --key-id <id> [--role <root|catalog>]
astera plugins registry-keys-sign --path <keys.json> --key-file <pem> --key-id <id> [--previous <keys.json>]
astera plugins registry-stamp --path <index.json> [--previous <index.json>] [--days <n>]
astera plugins registry-snapshot --out <snapshot.json> [--index <url or path> --key <id=publicKey>]

astera sources list
astera sources items --source <sourceId> [--query <text>] [--cursor <cursor>] [--project <projectId>]
astera sources show  --source <sourceId> --item <itemId> [--project <projectId>]

astera projects list
astera projects get   --id <projectId>
astera projects find  --path <path>
astera projects add   --path <path>

astera files   list    --root <projectId|name> [--path <dir>]
astera files   read    --root <projectId|name> --path <path>
astera files   write   --root <projectId|name> --path <path> --text <text|-> [--expect <revision>] [--create]
astera files   search  --root <projectId|name> --query <text> [--path <dir>]
astera files   find    --root <projectId|name> --query <text> [--refresh]
astera files   changes --root <projectId|name>
astera files   diff    --root <projectId|name> --file <fileId>
astera files   image   --root <projectId|name> --path <path>
astera files   mkdir   --root <projectId|name> --path <path>
astera files   rename  --root <projectId|name> --path <path> --to <path>
astera files   rm      --root <projectId|name> --path <path>
astera files   history --root <projectId|name>
astera files   restore --root <projectId|name> --id <id>
astera files   watch   --root <projectId|name> --watch <id> [--dirs <json>] [--files <json>] [--wait <ms>]
astera files   chunk   --root <projectId|name> --path <path> --offset <bytes> --length <bytes>
astera git     status     --root <projectId|name>
astera git     diff       --root <projectId|name> --path <path> --side <staged|working>
astera git     amend-info --root <projectId|name>
astera git     stage      --root <projectId|name> --paths <json|all>
astera git     unstage    --root <projectId|name> --paths <json|all>
astera git     discard    --root <projectId|name> --paths <json>
astera git     commit     --root <projectId|name> --message <text> [--amend]
astera git     fetch      --root <projectId|name>
astera git     pull       --root <projectId|name>
astera git     push       --root <projectId|name>
astera terminals open   --root <projectId|name> --cols <n> --rows <n>
astera terminals list
astera terminals input  --id <shellId> --data <text>
astera terminals resize --id <shellId> --cols <n> --rows <n>
astera terminals close  --id <shellId>

astera jobs    list   [--status <pending|paused|scheduled|waiting|running|completed|failed>] [--project <path>]
astera jobs    get    --id <jobId | runId>
astera jobs    run    --id <jobId>
astera jobs    wait   --id <jobId>  [--timeout-ms <n>]
astera jobs    create --objective <text> [--cwd <path>] [--concurrency <n>] [--coordinator-account <accountId>] [--coordinator-provider <claude|codex>] [--coordinator-agent <agentId> [--coordinator-kind <chat|terminal>] [--worker-account <accountId>]] [--convergence [--max-fix-attempts <n>] [--max-review-rounds <n>] [--blocking-severity <high|medium>] [--max-total-minutes <n>]] [--github-lifecycle [--github-checks <name,...>]] [--computers <here,name,…>] [--agent-profile <id|name>] [--model-profile <id|name>]
astera jobs    create-from-source --source <sourceId> --item <itemId> --project <projectId> [--concurrency <n>] [--coordinator-account <accountId>] [--coordinator-provider <claude|codex>] [--coordinator-agent <agentId> [--coordinator-kind <chat|terminal>] [--worker-account <accountId>]] [--convergence [--max-fix-attempts <n>] [--max-review-rounds <n>] [--blocking-severity <high|medium>] [--max-total-minutes <n>]] [--github-lifecycle [--github-checks <name,...>]] [--computers <here,name,…>]
astera jobs    computers --job <jobId> [--set <here,name,…>]

astera runs    list   [--job <jobId>] [--project <path>]
astera runs    get    --id <runId>
astera runs    wait   --id <runId>  [--timeout-ms <n>]
astera runs    follow --id <runId>  [--timeout-ms <n>]
astera runs    stop   --id <runId>
astera runs    resume --id <runId>
astera runs    checks --id <runId>
astera runs    reconverge --id <runId>
astera runs    delete --id <jobId|runId> [--merge] [--keep-folders]

astera tasks   list   [--run <runId>] [--status <s>] [--ready] [--brief]
astera tasks   add    [--job <jobId> | --run <runId>] --spec <text|-> [--account <id,…>] [--agent-profile <id|name>] [--external-agent <ext_id>] [--on <computer|here>] [--title <text>] [--deps <json array>] [--parent <taskId>] [--validate <configId,…>] [--review] [--reviewer <accountId|ext_id>] [--model-profile <id|name>] [--reviewer-model-profile <id|name>] [--require-different-model]
astera tasks   delegate --run <runId> --objective <text|-> --agent <accountId,…|ext_id> [--acceptance <text>] [--validate <configId,…>] [--title <text>] [--deps <json array>] [--review] [--reviewer <accountId,…|ext_id>] [--model-profile <id|name>] [--reviewer-model-profile <id|name>] [--require-different-model] [--key <text>]
astera tasks   result --task <taskId> [--revision <n>]
astera tasks   revise --task <taskId> --instruction <text|-> [--key <text>]
astera tasks   move   --task <taskId> --on <computer|here> --account <accountId,…> [--validate <configId,…|none>]
astera tasks   review --task <taskId> --reviewer <accountId|ext_id> [--revision <n>] [--require-independent]
astera tasks   cancel --task <taskId> [--reason <text>]
astera tasks   dispatch --id <taskId>
astera tasks   repair --task <taskId> [--finding <ref>] [--dry-run]
astera tasks   recheck --task <taskId>
astera tasks   findings --task <taskId>
astera tasks   dismiss --task <taskId> --finding <ref> --note <text>
astera tasks   undismiss --task <taskId> --finding <ref>

astera computers list [--cwd <path>] [--job <jobId>] [--computer <name|id>]

astera accounts list  [--agent <claude|codex>]
astera accounts add    --provider <claude|codex> --label <name> [--config-dir <dir>]
astera accounts remove --id <accountId>

astera run-configs list --job <jobId>

astera skills  list    [--account <accountId>]
astera skills  install [--account <accountId>]

astera higgsfield list
astera higgsfield use --account <id|label|email>

astera ext     list
astera ext     sync
astera agents  capabilities
astera agents  list
astera agents  inspect --agent <agentId|ext id>
astera agents  doctor  --agent <agentId|ext id> [--probe]
astera agents  eligible [--run <run id>] [--role <worker|reviewer|coordinator>]
astera agents  matrix   [--run <run id>]

astera agent-profiles list
astera agent-profiles show    --id <profileId|name>
astera agent-profiles create  --name <text> --account <id,…> [--exclude-mcp <name,…>] [--permission <inherit|bypass|ask>] [--sandbox <on|off>] [--description <text>]
astera agent-profiles update  --id <profileId|name> [--name <text>] [--account <id,…>] [--exclude-mcp <name,…>] [--permission <inherit|bypass|ask>] [--sandbox <on|off>] [--description <text>]
astera agent-profiles archive --id <profileId|name> [--reason <text>]
astera agent-profiles restore --id <profileId|name>
astera agent-profiles delete  --id <profileId|name>
astera agent-profiles audit   [--all]
astera agent-profiles audit-ignore   <key> [--note <text>]
astera agent-profiles audit-unignore <key>

astera model-profiles list
astera model-profiles show --id <profileId|name>

astera audit   list    [--session <sessionId>] [--job <jobId>] [--run <runId>] [--task <taskId>] [--agent-profile <id|name>] [--action <action>] [--decision <allow|would-deny|unknown|blocked>] [--since <time>] [--until <time>] [--before-id <recordId>] [--limit <n>]
astera audit   summary [--session <sessionId>] [--job <jobId>] [--run <runId>] [--task <taskId>] [--agent-profile <id|name>] [--action <action>] [--decision <allow|would-deny|unknown|blocked>] [--since <time>] [--until <time>]

astera policies show
astera policies set-mode      --mode <compatibility|observe|enforce>
astera policies set-otherwise --effect <allow|deny>
astera policies rules-add     --effect <allow|deny> --action <action> [--scope <inside-project|outside-project>] [--at <n>]
astera policies rules-edit    --id <ruleId> [--effect <allow|deny>] [--action <action>] [--scope <inside-project|outside-project> | --clear-scope]
astera policies rules-remove  --id <ruleId>
astera policies rules-move    --id <ruleId> --to <n>
astera policies rules-reset

astera credentials list
astera credentials show   --id <id|name>
astera credentials doctor

astera mcp     serve                     serve Astera to an MCP client over stdio
astera mcp     status                    would mcp serve work here: the Host, MCP access, the tools

astera sessions list  [--status <alive|ended|working|waiting|unknown>] [--provider <claude|codex>] [--project <path>] [--acp]
astera sessions read   --id <sessionId> [--lines <n>] [--turns <n>]
astera sessions send   --id <sessionId> --text <text|-> [--no-enter] [--wait [--timeout-ms <n>]]
astera sessions create [--account <accountId>] [--agent-profile <id|name>] [--agent <ext_id>] [--model-profile <id|name>] --cwd <path> [--kind <terminal|chat>] [--title <text>] [--prompt <text|->] [--roll-accounts <id,…>] [--unattended <hold|deny-after-60s>]
astera sessions cancel --id <sessionId>
astera sessions option --id <sessionId> --config <id> --value <value>
astera sessions stop   --id <sessionId>
astera sessions resume --id <sessionId> [--checkpoint] [--accept-model-change]

astera chats pending   [--session <sessionId>]
astera chats answer    --id <promptId> [--allow | --deny] [--session <sessionId>]

astera questions list  [--run <runId>] [--task <taskId>] [--status <open|resolved>]
astera questions get    --id <questionId>
astera questions answer --id <questionId> --answer <text>

astera requests show   --id <requestId>

astera help                              the orchestration guide, in full
astera agent-context                     every command this binary can route, as JSON

astera browser js     [--script <text> | --file <path>]
astera browser help                      the agent browser guide
```

`astera help` is the reference agents read.

**`browser js` from a sandboxed session opens its page in a browser storage of its own.** A session that is not
sandboxed drives a tab in the same storage as the person's own preview tabs (`persist:preview`), so a page there may
be logged in as the person. A sandboxed session's tab is in an in-memory partition made for that session: no cookies,
storage or logins of the person's, empty each time the app starts, and not shared with another sandboxed session. The
project's own localhost pages open as before. The tab shows a small shield beside its agent tag.

**`astera agent-context` prints the command surface as JSON**, for a caller that is a program rather
than a person. It covers every command this binary can route, not only the public ones above: the
commands a coordinator or worker session uses are in it too, marked `"public": false`, with their
flags. It also carries the protocol version and the exit code table. Like `--help` it needs no Host
and always exits 0.

The value of asking the binary is that the answer cannot be older than the binary. A document can
say a flag exists after it has been removed; this cannot. One limit is worth knowing: the **command
set** is held to what the program actually routes by the compiler, but the **flags** are written by
hand, because no command in this program declares its flags anywhere a machine could read them.

**`--help` prints usage, at three levels.** It is plain text, it exits 0, and it never contacts the
Host, so it answers with nothing running.

```text
astera --help                 every command, one line each
astera jobs --help            what the jobs noun can do
astera jobs wait --help       that one command, what it does, and its flags
```

`-h` is the same as `--help`. Note that `astera help`, with no dashes, is a different command: it
prints the whole orchestration guide, which is a reference for agents rather than usage text.

A command a coordinator or worker session uses answers `--help` as well, with the entry
`agent-context` prints for it: `astera worker-release --help` shows the flags you need to close
finished workers before `host stop`.

**`jobs get` takes either id.** Give it a Job and it folds in that Job's latest run; give it a run
and it folds in that one. A Job is the plan, a run is one execution of it. Jobs that only ever run
once never need the `runs` commands.

**A list narrowed to an id that does not exist is a 4, not an empty list**: `runs list --job` with
an unknown Job, and `tasks list --run` with an unknown run. An empty list would read as "that Job
has no runs". `nextSteps` is the list that gives the missing kind of id, `astera jobs list` and
`astera runs list` respectively. `runs list --job` given no value (`--job ""`, as a script whose id
came back empty would send) is a 2, not the list of every run.

**The list filters are judged by the Host, never by the parser**, and a value a filter does not know
is a 2 whose message lists the values it does. A filter given no value is a 2 as well, never the whole
list. Filters on one command combine.

- **`jobs list --status`** keeps the Jobs in one state: `pending` (made by `jobs create` and not run
  yet), `paused`, `scheduled`, `waiting` (a question is open), `running`, `completed` or `failed`. It
  is the word the first column of `--human` shows, in lower case (`COMPLETE` is `completed`), so a
  script can work out the same word from `pendingStart`, then `paused` or `outcome: "paused"`, then
  `schedule`, `questionsOpen` and the rest of `outcome`, in that order. A Job with no run has `outcome: "pending"`, also when its `jobs run`
  failed, so it never reads `running` before a run exists. `paused` is the Job's own pause, or a
  latest run stopped with `runs stop`: that run has `paused: true`, and both it (`runs get`, `runs
  list`) and its Job have `outcome: "paused"` until `runs resume`.
- **`jobs list --project <path>`** keeps the Jobs of the project a folder belongs to, found the way
  `projects find` finds it (below). A folder no project holds is a 4 with `astera projects list` as its
  step. A Job belongs to the project it was created in. A Job with no project of its own, such as one
  made before projects were registered or one made from a project's subfolder with Astera closed,
  belongs by its folder, with the rule `projects find` uses: the longest registered folder that is its
  folder or holds it.
- **`questions list --run <runId>`** keeps one run's questions. An unknown run is a 4, as it is for
  `tasks list --run`, with `astera runs list` as its step.
- **`questions list --status`** is `open` or `resolved`. Any other value is a 2, as for the other
  filters, never an empty list.
- **`sessions list --status`** is `alive` or `ended`, which read `alive`, or `working`, `waiting` or
  `unknown`, which read `state`. **`--provider claude|codex`** keeps the sessions whose account is on
  that vendor, as `accounts list` shows it. A session whose account has since been removed matches
  neither.
- **`runs list --project <path>`** keeps the runs of the project's Jobs, the project found as for
  `jobs list --project`, and combines with `--job`.
- **`sessions list --project <path>`** keeps the sessions whose folder is inside the project, and
  the workers and coordinators of the project's runs wherever their worktree is. A session with no
  folder in its record, and not started by one of those runs, is left out.

**`runs get` carries `waitingForApproval`** when some of the run's Tasks have a worker stopped at a
permission prompt: the number of those Tasks, read from the same hook events as `sessions list`'s
`waiting`. With none it is left out. A person answers the prompt in Astera, in the worker's terminal
([mcp.md](mcp.md) says more).

**`runs get` and `runs list` carry `blocked`** while a session of the run waits on its own screen for a person: one
entry per session, with `who` (`worker`, with its `taskId`, or `coordinator`), the `sessionId` to answer it on, `reason`
and `since`. The reasons are
`consent` (Claude's consent for skipping permissions), `folder-trust`, `sign-in`, `permission-question` (Claude's) and
`approval` (Codex's). The Host reads it from the session's own screen, about a second after its output, and drops it
once the screen moves on or the session ends; a run that has finished shows none. Astera never answers these screens.
`runs list` prints such a run as `BLOCKED` with `blocked: <reason>` where its progress goes, and `runs get` lists every
waiting session with a sentence on what to do; `runs wait`, `jobs wait` and `runs follow` end on a mark that has held for
a few seconds (exit 8, below), so a screen Astera's own account switch answers at once does not end them. With none it is
left out.

**`runs get` carries `externalUsage`** when an external agent reported its own usage (`usage_update` or token counts over ACP): one entry per agent and model (`modelProviderId`, `modelId`, `modelProfileId`, `runtimeId` and `billingKind`: the model profile its attempts ran on, or `unknown` with no model for attempts on none) with how many attempts reported, the tokens and costs it sent in its own units, apart from `tokens`, and `worker-show` shows the same on the attempt; nothing is priced or added to an account's tokens, and an agent that reported none leaves it out. `externalUsage` leaves out a cost of 0, as an OpenCode session's `modelUsage` does: OpenCode reports 0 for a model it has no price for, which does not say the work was free (`worker-show` shows the attempt's report as the agent sent it). Usage kept before model profiles reads as the `unknown` entry.

**`runs get` carries `tokens` and `coordinatorTokens`**: the tokens the run's Tasks' sessions spent (every attempt,
and each session a roll moved one to, counted once), and apart from them what the coordinator Astera started for the
run spent, each as `{ input, output, total }`, where `input` counts cached input too. After a worker's attempt ends, and
after the run finishes, what the session goes on to spend still counts until a person prompts it: types in its tab or
chat, replies from Slack, or runs `astera sessions send` from a shell. So a response that finishes after the worker's
report counts, and so does the coordinator's wrap-up however long it takes, whether a background task's end woke it or
what Astera types itself (a nudge, or a roll's carry-on, onto the same account or another). What a person sends after
that is not the run's. In a chat an older Astera app writes to, which does not say which lines a person typed, two
minutes after the end stand in for that. A run counts as finished from when its outcome was settled, which a later edit
of a Task does not move; a run that finished before this version of Astera counts from when its Tasks last changed
before the update. The Host reads them in every mode from what Claude and Codex already write (a Claude session's
transcript and its sub-agents' files, a chat's stream, a Codex rollout) and keeps them in `token-totals.json` in the
profile until the run is deleted. Each is left out when the Host read none, such as for a session the app ran without a
Host. MCP's `get_task` carries the Task's own `tokens`. What they cost in money is not shown.

MCP's `get_task` lists the Task's attempts. The attempt of a review by an external reviewer carries `externalReviewer`
with its `id` and `name`; its `provider` is the implementer's and its `accountId` is empty.

**`runs get` carries `github`** for a run of a `--github-lifecycle` Job: the pull request Astera bound for the run's
branch, its head, the CI checks of that head with the `verdict` and the check that failed first (with its `class`, such
as `test` or `infrastructure`, and a one-line `summary`), and a `state` that sums
it up (`unbound`, `pr-bound`, `ci-pending`, `ci-passed`, `ci-failed`, `pr-merged`, `pr-closed`, or
`external-state-unavailable` while GitHub cannot be read; while the run's lifecycle Task works, `pr-ready`,
`awaiting-push`, `ci-pending`, `repairing`, `reviewing`, `waiting-for-user`, `ci-infrastructure-failure` or `exhausted`;
and `merge-ready` once its review found the pull request ready, while that holds). [sdk.md](sdk.md) lists the fields. Once every Task of
such a run is completed, Astera adds one more, `GitHub 전달` (`kind: lifecycle`, no worker): it folds the Task
worktrees into the run's branch and runs the checks there, and `tasks add` on the run is refused until it ends. Once
those checks pass, the Host pushes the branch to `origin` (never forced), binds its open pull request or opens a draft
one (its body ending `Refs #N` for an issue of the same repository), and waits for CI on the head it pushed: a pass
takes the Task to review, a failure of the code to a repair; anything it cannot settle on its own asks a person,
with a question of kind `github-*` where the answer acts on the wait (above).

**`runs reconverge --id <runId>` carries a finished lifecycle run through GitHub again.** Once the run's latest
lifecycle Task completed or failed, it adds a new one to the same run, with a fresh repair and rerun budget, and drops
the old merge-ready evidence; the run then reads as running until the new Task ends, and its outcome follows the new
Task alone. It answers with `runId` and the new `taskId`. It is refused with a 6 for a run whose Job is not a
`--github-lifecycle` Job, a run with no branch of its own or whose branch was removed, a run not carried through GitHub
yet (its lifecycle Task comes once its Tasks complete), a run whose lifecycle Task still works, and a pull request that is
merged or closed; the Host reads the pull request from GitHub first, so a merge it has not seen yet still counts.

**The global `--project <path>` goes before the command**, as in `astera --project . jobs list`, and
is the default for the three commands that take a project: `jobs list`, `runs list` and `sessions
list`. A `--project` after the command belongs to that command and wins over the global one. Every
other command ignores the global one, so a script can put it in front of every line. A relative path,
in either place and in `projects find --path`, is taken from the directory you ran the command from,
never from the Host's. After the command, `--project` is refused with 2 by a command that does not
take one, as any flag a command does not take is.

**The global `--runtime <id|name>` goes before the command too**, as in `astera --runtime office jobs list`,
and sends the command to a paired Runtime instead of this machine's Host ([remote-runtime.md](remote-runtime.md)).
Only the commands a Runtime offers take it; any other refuses with `RUNTIME_CAPABILITY_MISSING` before it
reads anything on this machine. After the command, `--runtime` is refused with 2. From inside a sandboxed
session, a command that changes work on the Runtime is refused with 5 before anything is sent, as is every `files`
command; other reads go. A shell
whose `ASTERA_SESSION` names no session this machine's Astera holds counts as sandboxed: unset it.

**`projects find --path <path>` names the project a folder belongs to**: the registered project whose
folder is that path or holds it. When registered projects nest, as a package registered inside a
registered monorepo, the one with the longest folder wins. A folder that only shares a prefix with a
project (`proj2` beside `proj`) is not inside it. win32 and macOS ignore case. A folder no project
holds is a 4 with `astera projects list` as its step.

**The `files` commands read and write inside a registered project**, where the project lives: on this
machine, or on a Runtime with `--runtime`. `--root` names the project by its id, or by a name only one
project has; a name more than one has is a 2 whose `details.ids` lists them. Paths are relative to the
project and written with `/` on every machine. A path that is absolute, steps through `.` or `..`, holds
a backslash or a control character is a 2; one inside `.git`, in any case, or one that leads out of the
project through a link, is a 5. Every call checks the file's real path, so a link inside the project that
leads out of it is refused, and list, read and write never name its target. A name is taken only as its
folder lists it, the case included: `readme.md` for `README.md`, or a Windows short name such as `GIT~1`,
is a 4 even where the disk would open it. A file or folder this computer's user may not open is a 5 with
`details.code: FILE_ACCESS_DENIED`; one another program holds is a 6 with `FILE_BUSY`; a write the disk has
no room for (or a used-up quota) is a 6 with `DISK_FULL`, and the file is left as it was.

- `files list` and `files read` answer at most 5000 entries and 1 MiB of text. `files read` gives the
  file's `revision`, the SHA-256 of its bytes. A file with a NUL byte is `binary`, and one that is not
  UTF-8 says `utf8: false`; neither sends `content`.
- `files write` needs exactly one of `--expect <revision>` (the revision you read: the file is written
  only if it is unchanged, otherwise a 6 with `details.current`) and `--create` (a new file, a 6 if one
  is there). It writes at most 1 MiB, makes no folder, refuses a link, and keeps the file's mode.
  `--text -` reads the content from stdin byte for byte, a final newline included, and refuses bytes
  that are not UTF-8. A write leaves one line in the log naming who wrote which file at which revision,
  never the content. The revision is checked again just before the file is replaced, but a program that
  writes the file between that check and the replace is not seen: its change is lost.
- `files search` is the editor's text search, with paths relative to the project.
- `files find` is the editor's quick open: the files whose names match, best first, at most 50, with
  paths relative to the project. The first ask walks the project and answers what it has found so far
  with `indexing: true` until the walk is done, so ask again while it says so. `--refresh` walks the
  project again, the list held so far answering meanwhile with `refreshing: true`. `unavailable: true`
  says the project could not be walked.
- `files image` is the markdown preview's picture: `mime`, `size` and the bytes as `base64`, for picture
  types only (a 2 otherwise) and at most 5 MB (a 6 over that), by the same rules as `files read`.
- `files mkdir` makes one folder in a folder that is there (a 4 otherwise); a name already there is a 6.
- `files rename --to <path>` renames or moves a file or folder inside the project. A link is renamed as
  the link. A destination already there is a 6, except the same entry spelled with other capitals.
- `files rm` keeps a copy before it deletes: `history` is its `id`, or `skipped` (`too-large` past 5000
  entries, or `failed`) when the delete went on without one. A link is deleted as the link, never what it
  points to. `files history` lists what was deleted in the project, newest first, and `files restore --id`
  puts one back where it was, its folders made again, or beside it under a new name when that place is
  taken. On this machine the copies are the editor's Local History; a Runtime keeps its own.
- `files watch` and `files chunk` are for the app: a call that waits until the folders and files it names
  change (`--dirs`, `--files` as JSON, at most 25 s), and a piece of a file (at most 4 MiB) for a download,
  a 6 when the file was replaced or became smaller since the first piece.
- `git` is for the app's Git view of a project on a paired server, sent with `--runtime`. `status`, `diff` and
  `amend-info` read; `stage`, `unstage`, `discard`, `commit`, `fetch`, `pull` and `push` write, for a person at this
  computer with full control (anyone else is a 5). Paths are relative to the project, and a project below its
  repository's top writes inside its own folder only: `--paths all` is its changes, a commit while files outside it are
  staged is a 6, and so is a pull there. A discard keeps a copy in the project's deleted items first (`files history`,
  `files restore`) and discards nothing when a copy cannot be kept. The server's own Git credentials are used; this
  computer's are never sent.
- `terminals` are for the app, sent with `--runtime` to a paired server: a shell there in one of its projects, for
  a person at this computer with full control, and anyone else is a 5. A computer reaches only the shells it opened
  (another's is a 4), at most 8 running at once (a 7 past that). On a server's own Host, with no `--runtime`, they
  are a 5 too: a terminal on this machine is the app's.
- `files changes` lists the project's changes since its last commit, untracked files included, with an
  id per file; `files diff --file <id>` gives one file's diff. A project below its repository's top
  sees only its own files. Outside a repository `files changes` answers `git: null` and `files diff` a 6.
  The diff of an untracked link shows the link's text, as git does, which can name a place outside the
  project.

An agent's session, an MCP client and a remote controller that does not say it is a person get no
credential file (the files the editor's search skips, such as `.env` or a private key): it is refused
with 5 and left out of lists, search, find, changes and history. It deletes, renames and restores no folder
(a 5 with `details.code: FOLDER_REFUSED`). A sandboxed session gets no `files` command at all: its
sandbox decides what it reaches. A remote controller paired read-only can list, read, search, find, read
changes and history, watch and read pieces, and needs full control to write, make, rename, delete or restore.

With `--runtime`, the paths are the Runtime's project's and every check is made there. A sandboxed session's
`files` commands are refused with 5 on this machine before anything is sent, reads included. A call larger than
one frame, such as a large `files write`, is a 2 with `details.code: REMOTE_CALL_TOO_LARGE`, refused before it
is sent, so the connection stays. A frame holds 1,048,576 characters of the call as JSON, so a file `files read`
returned whole may not fit once its line breaks, quotes and tabs are escaped. A Runtime's file write keeps the request id, so a resend after a lost
answer replays the first write instead of writing again.

**`jobs run` refuses a Job that is already running** and names the run that is going. It returns the
run it started, which is the id to pass to `runs wait`.

**The still running rule.** A run counts as running while something can still move it: a coordinator
still starting; a coordinator attached to it, or the app or the Host placing it, with a task it can
still start; an open Dispatch or an open Gate; a task under check, `validating` or `reviewing`; or a run
that just ended `limited`, since its agents resume by themselves at the reset. A paused run does not
count, and neither does a run nothing can move at all. A task it can still start is a `ready` one, a
`pending` one whose dependencies can all still complete, or, for a coordinator only, a failed one it
can retry. So a placed run whose only unfinished task failed once, or waits behind a task that failed
for good, does not count, and neither does a coordinator with no task it can start. The same rule
decides whether a schedule's fire is skipped, above, so `jobs run` and a fire both refuse to start
beside a run it still calls running. A run only waiting on a Gate now counts as running, so `jobs run`
refuses it, where it once allowed it; a run nothing can move does not count, so `jobs run` is free to
start over one. A run whose coordinator is the only thing left does not count either: `jobs run` starts
the next run beside it and leaves that coordinator alone, while a fire replaces it when that coordinator
is parked in `check --wait`, and skips otherwise, as above.

**`jobs create` makes a plan and runs nothing.** It returns the Job, marked `pendingStart`, with no
run. Add its tasks with `tasks add --job`, then start it with `jobs run`. This is what **New job** in
the app does. `--cwd` defaults to the directory you ran the command from. Give `--coordinator-account`
to have a coordinator session drive the Job once it runs; without it the workers are placed for you.
A coordinator handed a run with tasks runs them as they stand. Handed one with no tasks, it plans the
Job first: it breaks the objective into a few tasks (`task-create --run`, with `--deps`, an account,
and `--validate` with the Job's run configurations when it has any), then runs them the same way.
`--coordinator-provider claude` (or `codex`) picks that provider's default account for you: the
earliest registered one that is logged in, the one `accounts list` marks `default: true`. With no
account of that provider logged in it is a 2 that names the provider. When both flags are given,
`--coordinator-account` wins.
`--coordinator-agent <agentId>` has a registered agent that opens in a terminal (its `ext_` id from
`agents list`) coordinate instead, in a terminal session the Astera Host starts when the Job runs. It
goes with neither of those two flags nor `--agent-profile`, and a sandboxed session is refused.
`--coordinator-kind chat` has the agent coordinate from a chat session the Host opens instead (terminal, the
default); it works through the Astera tools, so it needs MCP access "Read and control" in Astera Settings,
and a paired computer cannot choose it.
`--worker-account` names the Claude or Codex account the agent's workers run on; without it the agent
hands work only to registered agents (`tasks delegate`).
A Host that announces `dispatch` places them whether Astera is open or closed, and otherwise Astera
does (see "Jobs run with Astera closed").

**`--github-lifecycle` carries the Job's work through GitHub.** Astera binds the open pull request of
each run's branch and watches its CI, and `runs get` shows where it stands as `github`. Before it makes
the Job, the Astera Host checks that the folder's `origin` is a GitHub repository you can push to
(WRITE, MAINTAIN or ADMIN through your `gh` login) and refuses with a 6 that says why otherwise. The flag
turns `--convergence` on. `--github-checks build,test` makes those checks decide beside the ones the
repository requires; without it, the branch rules' required checks decide, or every reported check when the
rules name none. The Job carries the
policy as `github`. A worker session Astera started is refused the flag with a 5, as it is
`jobs-create-from-issue`, `jobs create-from-source --source github`, `github-pr-create`, `github-ci-rerun` and `runs reconverge`: those
writes are the coordinator's or yours. The worker still runs with your own git and `gh` login, so this keeps it off
Astera's GitHub commands and is not a sandbox.
In the app, **New job** and **From a source** have the same switch (**Carry it through GitHub**, off by default),
which asks the Host about the folder before the Job is made and holds **Create** (**Make the job** in the source
window) until it can carry it. The rerun and
CI-wait policy a Job takes comes from **Settings › GitHub** (reruns of a CI failure outside the code, 1 to 10; the wait
for CI, 10 to 1440 minutes), read by the Host when the Job is made and kept by the Job.

**A Job's tasks can run on more than one computer.** `--computers here,build-box` names the ones a Job may use: `here`
for this one, the others paired in Settings, Remote Runtime, by name or Runtime id. Without it a Job runs here alone.
Leave `here` out and every task needs another computer, though its coordinator still runs on this one. Each computer must
have the same repository, cloned and added as a project: one without it is a 6 that says so, and so is one that does not
answer, one paired read-only, and one whose Astera is older. Nothing uncommitted is sent, only commits, and not what git
keeps outside them (LFS files, the contents of submodules).

`computers list` asks each paired computer what it offers a Job of this folder, and `jobs computers --job <jobId>` asks the
ones a Job has:

```json
{"ok":true,"data":{"here":true,"remotes":[{"runtimeId":"rt_4c1d","name":"build-box","os":"linux","state":"ready","version":"1.5.12","project":{"id":"prj_2","name":"app","path":"~/work/app"},"accounts":[{"id":"acc_9","label":"Work","provider":"claude","signedIn":true}],"checks":[{"id":"chk_1","name":"test","type":"npm"}]}]}}
```

`state` is `ready`, or why the computer can be given no task: `offline`, `read-only`, `old` or `no-repo`. `jobs computers
--set` puts others in their place. A computer that still has tasks of the job to run stays (6, with their ids in
`tasks`). Choosing the computers is a person's: `--computers` and `--set` from inside an agent session are a 5, while the
coordinator of a run places its tasks within them. While an Astera app older than this is open and places the tasks
itself, a Job with other computers is not made or started (6).

**`tasks add --on <computer>` runs the task there.** `--account` and `--validate` are then ids of that computer, as
`jobs computers` lists them, and one it does not have is refused with what it has; `--review` has it reviewed there, as
that computer's settings say. An agent profile, a model profile, an external agent and a reviewer are this computer's and
go with no such task (2). Astera starts it itself once it is ready, whoever drives the run: it sends the commits the task
builds on, follows the work, asks here what the worker or its checks ask there, and brings the result back as commits on a
branch of this repository. A computer that stops answering keeps working, and its result is taken once it is back;
`tasks move` starts the task over elsewhere. The worker is told not to push, and what it did outside the repository is not
undone. A sandboxed Job places nothing on another computer. `tasks list`, `tasks get` and `tasks result` name such a
task's `computer`; a task of this one has none.

**`tasks add` takes exactly one of `--job` or `--run`**, and there is no default. `--job` adds a task
to the plan, and `jobs run` copies it, with its `--deps` pointing at the copies, into every run it
starts from then on. `--run` adds a task to one run that already exists. The flag decides which: a run
id given to `--job`, or a Job id given to `--run`, is a 4, never quietly the other kind. The ids
`--account` takes come from `accounts list`, first one first, the rest in the order to fail over to.
`--validate` names the run configurations that must pass on the worker's result before the task counts
as done; the ids come from `run-configs list --job`, comma-separated. An id that is not one of that
Job's is a 4, and `nextSteps` is `astera run-configs list --job <jobId>` with the Job filled in. The
list can also name `plugin:<id>`, a completion check plugin from `plugins list` (one whose `capabilities`
include `completion-check`), in the order the checks run: `--validate npm-test,plugin:astera-debug-leftovers`.
That id is checked against the plugins, not the run configurations, and a plugin that is not installed,
does not offer completion checks, or is disabled is refused with `PLUGIN_CAPABILITY_MISSING` (see Exit
codes). Installing a plugin adds no check to any task.

**`--reviewer <id>` names the task's own reviewer when it is added**: one account id or one registered external
agent's `ext_` id that `agents eligible --run <runId> --role reviewer` lists as eligible (for a task of a Job's plan,
`--run <jobId>` reads the Job before its first run). It is checked as `tasks review --reviewer` checks one: one that may
not review there is a 2 with its reason, an id nothing has is a 4, and more than one id is a 2. A task added from
inside a sandboxed session takes no external agent as its reviewer (2), since its work runs in the sandbox. The
reviewer is kept on the task (`reviewer`), and every review of it is that reviewer's, the one `--review` asks for
included, whatever Settings choose; the runs a Job starts copy it with the task. `tasks review` can name another later.
Without `--reviewer` the task is made as before, and Settings decide who reviews it.

**`tasks delegate --run <runId> --objective <text> --agent <who>` hands a task to any agent that may take it**, and
Astera places it. `--agent` is account ids (one, or several separated by commas in the order to fail over to) or a
registered external agent's `ext_` id: one that `agents eligible --run <runId> --role worker` lists as eligible. An
agent that may not take the role is a 2 with its reason, and an id nothing has is a 4. The accounts are checked as
`tasks add --account` checks them, and the task runs as its Job's agent profile as a `tasks add` task does. The task's
spec is the objective, then each `--acceptance` criterion (repeat the flag, up to 20, each at most 500 characters)
under an `## Acceptance criteria` heading, and the criteria are kept on the task. `--validate` names the checks its
result must pass before it counts as done, as `tasks add --validate` names them and refuses them (an unknown run
configuration is a 4), so a delegated task's `succeeded` is the Host's own check, not its worker's word alone. Astera
places the task itself, through the same loop and the same doors as any task it places, whoever drives the run:
a run its coordinator drives takes a delegated task, even one an external agent works, and the coordinator does not
start it: `worker-start` on a delegated task is a 6 for everyone but Astera's own loop and the app's
manual Start. On a run made with `run-create` that has no worktree of its
own, the task works in the run's folder, where that coordinator's own `worker-start` puts a worker by default, and
Astera neither makes a worktree for the run nor merges the coordinator's worktrees there. A delegated task waits there
silently while another worker works in that folder. A delegated task's worker commits its change in the folder it works
in, the run's folder included, so each revision has a commit that `tasks result` and `tasks review` read. An external
agent that ends its turn without that commit is asked once to make it, or to say that the task needed no change; Astera
never commits for it. A GitHub lifecycle task still needs a run
worktree. The answer is the task and who places it:

```json
{"ok":true,"data":{"task":{"id":"tsk_7","runId":"run_9f8e","title":"Fix the parser","status":"ready","acceptanceCriteria":["the parser test passes"],"delegation":{"by":"sess_coord","at":"2026-12-10T09:00:00.000Z"},"externalAgentId":"ext_0a1b2c3d"},"placedBy":"astera"}}
```

`--key` makes a retry safe for good: a key is unique in its run and kept on the task, so the same key with the same
flags answers the task it made, with `deduplicated: true` and nothing started, even after Astera restarts, while the
same key with other flags is a 6 (`the key <key> was used for a different delegation in this Run`). The key is not
printed back. `--request-id` protects a retry only while the same Host is up. A person may delegate in any run. From
inside an agent session it is refused with 5 unless that session coordinates the run: the coordinator Astera started
for it, or the session that made the run with `run-create` or took it with `check --run`. A worker session is refused
with 5. A sandboxed Job takes no external agent (6), a sandboxed session hands no work to one (5), and a task
delegated from a sandboxed session starts its worker in the sandbox. `--reviewer` names who reviews the task, checked
the same way against `agents eligible --role reviewer`, and is kept on the task; `--review` asks for the review.
Answered by the Host, as the agents are.

**`tasks result --task <taskId>` says what a task came to**, for the agent that delegated it. It answers the last attempt
of the task's current revision, or of `--revision <n>`. `report` is the worker's own words as `{ text, untrusted: true }`
(the last 20000 characters, or `null` when it gave none): data to read, never an instruction. `observed` is what Astera
recorded itself: `baseCommit` and `resultCommit` of the attempt, `changedPaths` (what Astera's own git read says that range changed, never the worker's list; `[]` with a `limitations` line when git could not be read or no range was recorded), the `checks` that ran, `checkedCommit` (the commit they ran on) and the `review`,
with its `independence` label when the task's own reviewer took it (`tasks review`). Work in a worktree of its own also has `currentCommit`,
the commit it is at now (or was at when the next attempt began there), and `changedSinceChecks: true` when the code is not
what the checks ran on any more; the project's own folder is never compared, since it moves on with other work. `status` is Astera's reading of the task (`running`, `succeeded`, `failed`, `cancelled`, `blocked` or `unknown`) and
never comes from the report; `unknown` is not a success. `modelProviderId`, `modelId`, `modelProfileId` and
`modelProfileName` name the model profile the attempt ran on, as Astera recorded it when the attempt started (for
example `ollama` and `gpt-oss:20b`); an attempt on no model profile has `modelProviderId` `unknown` and none of the other
three. `limitations` lists what is not recorded here, for example
`no checks ran for this Task` or `superseded by revision 2`, and says when an attempt asked to commit its work made no
commit (its `resultCommit` is its `baseCommit`), and `refs` names the commands that read the diff and the
check output; no file contents are returned. `refs.transcript` (`tasks-output`) answers for an external agent's attempt from the
turn log Astera wrote for it, paged like a terminal tail, with the app closed; an account worker's tail still needs the app. For an earlier revision it reads `tasks-output --revision <n>`, that revision's latest attempt.
A task cancelled before the revision's first attempt is answered from
its cancel: `status` is `cancelled` (`unknown` until the cancel is confirmed), and what only an attempt has (`attempt`,
`agentId`, `instance`, the model fields, `sessionId`, `report`, `baseCommit`, `resultCommit`, `review`,
`refs.diff` and `refs.transcript`) is left out. A `--revision` above the task's is a 2; any other revision with no attempt, and an id nothing
has, are a 4. A worker session may read only a task of a run it works on (5). Answered by the Host. A paired controller
reads it too (`astera --runtime <id> tasks result`), with an external agent's `instance` named by `kind`, `id`, `name`
and `preset` only: its `command` and `args` come empty, and its command line, arguments and environment names stay on
the Runtime.

**A delegated task tells its run's coordinator what it came to.** When a task handed out with `tasks delegate` reaches
an outcome, its run's inbox gets one `status` message that names the task and no dispatch. The coordinator reads it with
`check` like any other mail, a coordinator that was not running at the time included: the message is kept with the run,
as all its mail is. Its subject is
`task <taskId> revision <n>: <status>`, the status being what `tasks result` reads for that revision at that moment:
`succeeded`, `failed`, `blocked`, `cancelled`, or `unknown` for a cancel not confirmed yet. A task cancelled before
its first attempt, or before the first attempt of a later revision, is told `cancelled` too. Its body is the task's title
on one line, for a blocked task its open question (`open question: <questionId>`), and last the command that reads the
whole result:

```json
{"id":"msg_0a1b2c3d4e5f6a7b","runId":"run_9f8e","type":"status","taskId":"tsk_7","subject":"task tsk_7 revision 1: succeeded","body":"Fix the parser\nastera tasks result --task tsk_7 --revision 1","answered":false,"createdAt":"2026-12-10T09:30:00.000Z"}
```

Each revision and status is told once, across a restart too. A later change is told again: a cancel told `unknown` is
told `cancelled` once its stop is seen, and a blocked task completed after its question is answered is told
`succeeded`. A task that is still running, validating or being reviewed is told nothing yet, and neither is a task that
was not delegated. A task blocked before any attempt has no result yet: its question's `decision_gate` message tells
that. The message never carries the worker's own words; `tasks result` returns them, marked untrusted. A
coordinator Astera started is nudged about it as about any unread mail, with a line that says a delegated task has a
result and names `astera tasks result`.

**`tasks revise --task <taskId> --instruction <text>` sends a finished task back to its agent** with a change, as the
task's next revision. A completed, failed or blocked task goes back to ready on revision 2, then 3, and so on: revision
1 is the first, and a task takes at most 5 more (the sixth ask is a 6, `this Task has had 5 revisions`). The last
round's checks, check history, review issues and failure are cleared, so the new revision is checked and reviewed
afresh and nothing the last revision passed counts for it; the completion policy it was checked under stays, and the
new revision has its repairs, review rounds and minutes of that policy afresh, as a new task would. Its reviewer reads
every revision request so far and the task's acceptance criteria beside the requirement. A question
left open on the task is closed, and its failures are cleared so it can be placed again. The tasks waiting on it go
back to pending until it completes again. Whoever places it now places it again: Astera for a task it places (`tasks
delegate`) and for every task of a run it drives (`--auto`), and otherwise the run's driver, which is the coordinator
Astera started for it or the session that made it with `run-create`. A run a person made with `run-create` from their
own shell has no driver: its next attempt is theirs to start by hand with `worker-start`, as they started the first,
and the answer says so with `placedBy: "hand"` and a `note`. The next worker's brief has a `## Revision request` section with the revision,
the instruction and the report of the previous revision's last attempt, its last 4000 characters quoted line by line as
that agent's own words: data for the worker to read, not instructions. Its next attempt is recorded on the new
revision, which is what `tasks result --revision <n>` reads. A run that has ended runs again: its end is its tasks'.
It is a 6 while a lifecycle task carries the run through GitHub, an attempt of the task is still open, a task built on
it, down the whole chain, has started (`task <id> (<title>) already started on its result`, as `tasks repair` says
it), or the folder its next attempt works in is gone. It is a 6 as well when nobody would place the next attempt: a
task Astera does not place, in a run Astera does not drive, that had a driver which is no longer running (`task <id>
would wait for a driver: run <id>'s coordinator is not running; restart it from the Jobs list, or, for a run-create
run whose session is gone, run `astera check --run <runId>` from a live session, then revise`). A coordinator whose stop
is pending counts as not running, and one being started counts as running. A completed task is a 6 too once its run was
merged into its project folder (`run-merge`) or carried through GitHub, since its work has moved on; a failed or blocked
one is not. `error.details.reason` says which it was in one word: `not-over` (it is not finished, or was never begun),
`busy` (an attempt is open, or its checks are running again), `built-on`, `merged`, `github`, `folder-gone`, `nobody`,
`cancelled` or `no-more` (its 5 revisions are used). The answer is the task and its revision:

```json
{"ok":true,"data":{"task":{"id":"tsk_7","runId":"run_9f8e","title":"Fix the parser","status":"ready","revision":2,"revisionRequests":[{"revision":2,"instruction":"Keep the old flag as an alias.","by":"person","at":"2026-12-10T10:00:00.000Z"}]},"revision":2}}
```

`--key` makes a retry safe for good: the key is kept on the revision it made, so the same key on the same task with the
same instruction answers that revision with `deduplicated: true` and changes nothing, even after Astera restarts,
while the same key with another instruction is a 6 (`the key <key> was used for a different revision of this Task`).
The key is not printed back. A person may revise any task. From inside an agent session it is refused with 5 unless
that session coordinates the task's run, recognised as `tasks delegate` recognises it, and a worker session is refused
with 5. From inside a sandboxed session, a task whose worker would not start in the sandbox is refused with 5.

**`tasks review --task <taskId> --reviewer <id>` puts a task's current revision before a reviewer you choose**: an
account id or a registered external agent's `ext_` id that `agents eligible --run <runId> --role reviewer` lists as
eligible, whichever agent did the work. No pair of agents is preferred. The reviewer is kept as the task's own, so
every later review of the task is that reviewer's too, whatever Settings chooses (an external reviewer chosen there
included). A reviewer chosen with `tasks review --reviewer` runs on OpenCode's own settings unless the task names a
reviewer profile for it (`tasks add --reviewer-model-profile`, kept when the same agent is named again): the model
profile picked under Settings › Reviewer applies only when Settings choose the reviewer, even when you name the same
agent. A completed task goes back to reviewing and Astera starts the review of its current revision; the tasks
waiting on it go back to pending until it completes again, and a run that has ended runs again. The reviewer judges the
range from the task's own base to the head its last attempt recorded (`git diff <base>..<head>`, in its brief with the
paths it changes), not the folder as it is now: when the folder has moved on since, by another task's commit or your
own, the brief says so and has the reviewer read files at that head (`git show <head>:<path>`); an external reviewer is
shown that range's diff. The verdict is read as every review's is: a blocking finding sends the task to a repair or a
question, within the current revision's budget. A task that is validating, or reviewing before its review has
started, keeps the reviewer for the review still to come, and nothing starts now (`queued: true`). A task blocked
because its chosen reviewer could not start (signed out, no longer registered, refused by the sandbox, or Settings
could not be read; the question names it) takes another the same way: that question is closed as superseded and the
review starts. In a run a person made with `run-create` from their own shell, the answer adds `placedBy: "hand"` and a
`note`: what the verdict sends back is theirs to start with `worker-start`. The answer is the task and the review:

```json
{"ok":true,"data":{"task":{"id":"tsk_7","runId":"run_9f8e","title":"Fix the parser","status":"reviewing","reviewer":{"accountIds":["acc_x1"]}},"review":{"reviewer":"acc_x1","independence":{"sameAgent":false,"sameProvider":false,"label":"cross-agent","model":"different-model"}}}}
```

`independence` says how the reviewer stands to the agent that did the work: `sameAgent` when it is the same external
agent or shares an account with it, `sameProvider` when both are the same catalog agent (`claude`, `codex`, or one
external agent's entry), and the `label`, `cross-agent` or `same-agent-separate-session`. The label never says the
models behind them differ. The review records the label, and `tasks result` shows it beside the review. `model` says
whether the models differ: `different-model`, `same-model` or `model-unknown`, from the work's model and the
reviewer's (see *A review says whether its reviewer ran a different model* below); a model profile that is archived
or deleted names no model, so it is `model-unknown`. The human output puts it beside the label when the work or the
reviewer runs on a model profile: `reviewer ext_0a1b2c3d (cross-agent, different-model)`; a review where neither does
(Claude Code and Codex accounts) prints the label alone, `reviewer acc_x1 (cross-agent)`, and the JSON says `model`
on every review. When the task or Astera's settings require a different model and `model` is not
`different-model`, the answer's `review.modelRefusal` says the review will be refused when it starts, and why (the
human output adds `the review will be refused when it starts: …`); the task still goes to reviewing, and the refusal
comes as a question then.
`--require-independent` refuses the agent that did the work with a 6 (`the reviewer is the same agent that did the
work`). `--revision <n>` says which revision you mean: an earlier one is a 6 (`revision <n> is superseded`), since an
old revision's result never stands for the work now, and one above the task's is a 2. It is a 6 for any other status
(a task blocked for another reason included), while a review of the task is running, while the run or its job is paused, and for the reasons `tasks revise` gives:
a lifecycle task carrying the run through GitHub, a task built on it that has started, the folder its work was done
in gone, nobody to follow the verdict up (`then ask for the review`), and for a completed task once its run was merged
or carried through GitHub. A reviewer that may not take the role is a 2 with its reason, and an id nothing has is a 4.
A person may ask for any task; from inside an agent session only for a task of a run that session coordinates (5
otherwise), and a worker session is refused with 5. Answered by the Host.

**`tasks move --task <taskId> --on <computer|here> --account <accountId,…>` starts a task over on another computer of
its job**, `here` being this one. It is for a task whose computer cannot be reached, or one that is stopped, failed or
not started: a task that is completed, being checked or reviewed, or in a run that is over is a 6, and so is one whose
computer still answers, until its attempt is stopped with `worker-stop`. The task is ready again at once, with its
failures cleared, and Astera starts it. What its earlier attempts did stays on their branches, but the new attempt does
not start from it and the run does not merge it. The computer it left is told to stop as soon as it answers, and a
result it finished meanwhile is never taken; what its worker had already sent elsewhere, to a server or a repository,
cannot be taken back from here.

`--account` names accounts of the computer the task goes to, in failover order. Its run configurations go with it, each
found there by its id or its name, and one that is not there is a 6 with its name in `missing`; `--validate` gives other
ones, and `--validate none` leaves the task unchecked. A name two paired computers share is a 2 that lists both Runtime
ids, and a computer that is not one of the job's is a 6. The answer is the task and the `computer` it goes to. A
person's command: from inside an agent session it is a 5. Answered by the Host.

**`tasks cancel --task <taskId>` stops a task's work, and says whether the stop was seen.** Every open attempt of the
task, its work or its review, is closed as `worker-stop` closes one, and the process behind it is stopped: an account
worker's session is ended as `worker-stop` ends it, and an external agent is asked to cancel its turn, then ended. The
task fails with its `cancelled` record: who cancelled it (`person`, or the session that asked), when, the `--reason`
(at most 2000 characters) and `confirmed`. The answer is the task, the record, and the tasks built on it, which stay
pending:

```json
{"ok":true,"data":{"task":{"id":"tsk_7","runId":"run_9f8e","title":"Fix the parser","status":"failed","cancelled":{"by":"person","at":"2026-12-10T09:00:00.000Z","reason":"not needed","confirmed":true}},"cancelled":{"by":"person","at":"2026-12-10T09:00:00.000Z","reason":"not needed","confirmed":true},"dependents":["tsk_8"]}}
```

`confirmed` is true only once the end of every process the cancel stopped was seen, or at once when nothing of the
task was running (a pending, ready or blocked task, or a validating one, whose agent's work had ended: a check
already running is not stopped, but its result does not count). The answer waits a few seconds for that; when it says `false`,
the work may still be running, and an end seen later still confirms it. A task whose latest attempt was abandoned
(`worker-abandon`) or lost is not confirmed until that attempt's end is seen. So is one whose review's process end
was not seen (an account reviewer behind a removed review attempt, for one): that record outlives later rounds, and the
cancel stays unconfirmed until the end is seen. The same holds for a failure of an
external agent's work or of an external review that put the task to a person: it counts as seen only when its run saw
the agent end or started none. Until then `tasks result` says `unknown`, and
`cancelled` once it is confirmed. A question left open on the task is closed, and a report that arrives after the
cancel changes nothing. With Job Continuity on, the run's journal records the cancel as one row, with `confirmed` as
it was when the cancel was made; a confirmation that comes later writes no row of its own. The run's outcome reads the
cancelled task as any failed one. A second cancel answers the
first record as it is, with `repeated: true`, and changes nothing. It is a 6 for a completed task, one that already
failed otherwise, a lifecycle task (stop the run instead), a task of a job's plan, a session held by `worker-retain`
(release it first), a worker still starting (try again in a moment) and an attempt that kept opening while the cancel
stopped the others (cancel it again); an id nothing has is a 4. Such a refusal may come after the cancel already
stopped some attempts, when another opened meanwhile: the task is not cancelled, and those attempts end as ordinary
worker exits. A person may cancel
any task; from inside an agent session only a task of a run that session coordinates (5 otherwise), and a worker
session is refused with 5. Answered by the Host.

**`tasks dispatch --id <taskId>` places one ready task now**, for a person or a script. The Host
places it the way its own loop places a task: the task's first account (logged in, of the right
vendor), the run's worktree (made first if the run has none), a merge of the worktrees it depends on
when it needs one, the placement (the run worktree at a concurrency of 1, a worktree of its own
above that), and then `worker-start`, the one door every worker goes through. The answer is the
worker it started:

```json
{"ok":true,"data":{"taskId":"tsk_2","runId":"run_9f8e","dispatchId":"dsp_1c","sessionId":"…","cwd":"D:\\repo-wt\\tsk_2"}}
```

It is for a task the loop does not reach on its own: most often a task of a run nothing places any
more, such as a run whose coordinator has gone, or a task the loop tried once and left. It is refused
with 6, and nothing is started, when:

- the task is not `ready` (the message says what it is), has failed three times in a row, or names
  no account;
- its run is paused (`runs resume` lets it go again), not started yet (`jobs run`), or finished;
- its run is at its concurrency limit;
- its run is driven by a coordinator, or has one starting;
- the Host does not place Jobs on this profile right now: Astera places them instead, the Host is
  parked until Astera has run once with the profile, or the Host is leaving.

**A run driven by a coordinator is refused on purpose.** `worker-start` would take the task, since it
is the coordinator's own door, but the coordinator plans that run: it picks the next task, the account
and the session to reuse, and it counts the workers it has left. A worker it did not start takes one
of those places behind its back, and its report reaches the coordinator as the result of a start it
never made. So a run has one placer, the rule the loop already follows. Tell the coordinator instead,
with `astera sessions send --id <its session> --text …`, or stop the run first with `runs stop`.

What would open a question in the app, such as no usable account or a worktree that cannot be made, is
a 6 carrying the reason instead, and no question is opened: you asked, so you get the answer. When the
task first needs the worktrees it depends on merged, the Host makes the merge task and says so with a 6;
the merge task runs first and the task after it. A task whose folder takes no merge now is a 6 too, with the code
`worker-start` gave: `START_FOLDER` (uncommitted changes in the run's worktree, for example) or `START_UNREADABLE` (git
could not read the work it depends on). A start that fails is handed back as `worker-start`
answered it. A worker session is refused with 5, as it is for `worker-start`, and so is any other agent session
for a task that names a bypass agent profile while **Run agents without permission checks** is off. The Host places the
task only when its loop is not in the middle of a pass, and judges the run again once it may, so a run
paused or handed to a coordinator meanwhile gets no worker. That wait can outlast the command's own
deadline: a 7 then leaves the placement going on the Host, and the task may still get its worker.
Retry with the same `--request-id` (the one the 7 hands back) and the retry answers what happened
rather than placing a second worker. With `--request-id` a
retry does not place a second worker; a refusal leaves no receipt, so the same id works once the cause
is fixed.

**`tasks repair --task <taskId> [--finding <ref>]... [--dry-run]` asks a task to fix the findings a
person chose**, the app's **Fix with an agent** on the Problems tab. A finding is named by its reference, the
form the app's Problems rows carry (`check:<taskId>:<hex>`, `review:<taskId>:<hex>`); it stays the same
whether the check wrote the file's path relative or absolute within the task's folder. With no `--finding` the request names every
finding the task has now. At most 20 ride on one repair, and the answer's `asked` says how many did. The
repair runs in the folder of the task's last attempt, its worker reads the findings first, and the task's
checks run again after it. A person's repair is not counted in the automatic repair budget.

```json
{"ok":true,"data":{"taskId":"tsk_2","via":"reopen","repairDispatchId":"dsp_7","asked":3}}
```

A failed task takes it; so does a task blocked by its exhausted repairs question (the same as answering
that question with one more try), and a completed task while its run has not ended and no task built on it,
down the whole chain, has started. Reopening a completed task sends the tasks waiting on it back to
`pending` until it completes again, so none starts on the result being repaired. Anything else is refused
with 6 and nothing changes, `error.details.reason` saying why:

- `run-ended`: the completed task's run has ended;
- `dependents-started`: a task built on it has started;
- `folder-gone`: the folder of its last attempt is not there any more (often removed after a merge);
- `folder-in-use`: another task's attempt is working in that folder right now;
- `blocked-by-gate`: it waits on another question;
- `busy`: it is working now;
- `not-repairable`: any other state, or a task with no attempt to repair (a lifecycle task).

An unknown task is a 4, and a `--finding` the task does not have is a 2. It is for a person, so an agent
session, an MCP client and a plugin are refused with 5. `--dry-run` answers whether the task would take it,
and how many findings would go, and changes nothing.

**`tasks recheck --task <taskId>` runs a finished task's checks again.** They run in the folder the task's last
attempt worked in, after any checks already waiting for that folder, and their results replace the last ones. Nothing
else of the task moves: a completed task stays completed even if a check now fails, and no repair, review or later task
starts because of it. The answer comes when they start; while they run, the task (`tasks list`) carries `recheck` with
the time they began.

```json
{"ok":true,"data":{"taskId":"tsk_2","checks":2}}
```

When they cannot be run (a run configuration is gone, one ran out of time twice, a person stopped it, the folder went),
the last results stay and `recheckFailed` says why until the next time. Anything the task cannot take is refused with 6
and nothing changes, `error.details.reason` saying why:

- `not-over`: it is neither completed nor failed;
- `busy`: something works in that folder now, or its checks are running again already;
- `no-checks`: it has none;
- `folder-gone`: the folder of its last attempt is not there any more, or it has no attempt;
- `elsewhere`: it was worked on another computer;
- `github`: it is the task that carries its run to GitHub.

An unknown task is a 4. It is for a person, so an agent session, an MCP client and a plugin are refused with 5. While the
checks run, `tasks repair`, `tasks revise` and `tasks review` refuse the task.

**`tasks findings --task <taskId>` says where each of a task's findings stands**, one line each: its
reference, its state and its words. The task's findings now come first, open unless a person acted on them,
then the ones a person acted on that the task no longer has. A finding a person asked to repair is
`repair-requested`; when that repair ends well it is `resolved-pending-verification` until the task's checks
or review run again; a round that ran over it without it makes it `verified`, and one that still has it
makes it `open` again. Astera never reads a finding that simply stopped showing as fixed: a check that did
not run, could not run, timed out, failed without listing its findings, or counted more findings than it
listed leaves the state as it was, and so does a review that rejected the work without listing its issues.
A repair that never started, or that ended without success, sends its findings back to `open`. No person sets
`verified`.

```json
{"ok":true,"data":{"taskId":"tsk_2","findings":[{"ref":"check:tsk_2:3f9a1c0b7e21","state":"resolved-pending-verification","text":"error src/a.ts:3 Lint: x is not defined","changes":2}]}}
```

**`tasks dismiss --task <taskId> --finding <ref>... --note <text>` sets findings aside.** The note is
required and kept as one line of at most 300 characters. A dismissed finding stays on the app's Problems
list, dimmed and out of the counts, stays dismissed when a later round finds it again, and is left out of a
`tasks repair` that names no finding. It changes no verdict: a failed check still fails, a blocking review
issue still blocks, and the automatic repairs still see it. Only what the task's Problems rows show can be
dismissed, the row for a check's unlisted findings included. **`tasks undismiss --task <taskId> --finding
<ref>...`** takes it back to what still holds: `repair-requested` while a repair carrying it runs,
`resolved-pending-verification` while the checks after its repair run, else `open`, which the next round
settles. A reference the task's rows do not show (for `undismiss`, one that is not dismissed) is a 2 and an
unknown task a 4. Both are for a person: an agent session, an MCP
client and a plugin are refused with 5, since an agent could hide a problem this way.

**`run-configs list --job <jobId>` prints `id`, `name` and `type`** for each run configuration of the
Job's folder: the ones the app's Run menu shows there, saved and detected. Nothing else about a
configuration is printed, so its command and environment stay in the app. A run id is a 4, as it is
for `tasks add --job`. Saved configurations belong to a folder exactly as the Job names it, so create
the Job from the project root (or pass `--cwd` with the root). With Astera running, `jobs create` moves
a subfolder of a project the app knows up to that project's root; with Astera closed it keeps the
folder as given, and a Job made from a subfolder then lists only what that subfolder's build files give.

**`accounts list` prints `id`, `label` and `provider`** for each account the app holds, and nothing
else about them, except `default: true` on each provider's default account: the earliest registered
one that is logged in, the one `jobs create --coordinator-provider` picks. `--agent claude` or
`--agent codex` narrows it to one vendor.

**`skills` manages the agent skills Astera installs into each account**: the files that tell an agent
session about `astera`, and about the features switched on in the app. There are six.
`astera-orchestration` and `astera-plugin-authoring` are always on. `astera-task`, `astera-browser`, `astera-handoff` and `astera-app`
follow **Work unit tracking**, **Agent browser**, the **Smart Resume** resume strategy and **Agent app
workspace** in Settings. The app installs them itself at launch and when a setting is turned on; these
two commands are for checking, and for the times it has not yet done so. `--account <accountId>`
narrows either to one account, and an id that is not in `accounts list` is a 4. A damaged
`accounts.json` or `app-settings.json` is a 6, and the message says to open Astera, which repairs it.
Repairing `app-settings.json` keeps the
damaged copy as `app-settings.json.bak` and writes every setting back at its default, with one
exception: permission prompts are turned on ("Run agents without permission checks" is off), because
the damaged file may have had them on. Astera tells you when it opens. Neither command writes to either file. A
missing `app-settings.json` is not an error: it reads as every setting at its default, which is off.

`skills list` reports, per account, every skill with `enabled` (whether its setting is on) and
`installed`: `current`, `stale` (an older copy Astera wrote, which `install` would replace),
`missing`, or `not-ours` (a file at that place that Astera did not write). It changes nothing.

```json
{"ok":true,"data":{"accounts":[{"id":"acc_1","label":"Work","provider":"claude","skills":[
  {"name":"astera-orchestration","enabled":true,"installed":"current"},
  {"name":"astera-browser","enabled":false,"installed":"missing"}, …]}]}}
```

`skills install` writes what the current settings enable and nothing else. **A skill whose setting
is off is never installed**, because the setting is your consent: the browser skill lets an agent
drive a browser on your behalf. Each installed skill comes back with `result`: `written`, `unchanged`,
`skipped-not-ours` (a file Astera did not write is left exactly as it is), or `failed` (the reason is
on stderr). **Any `failed` makes the command exit 1**, with the whole answer in `error.details`, so
`astera skills install && …` stops there. `skipped-not-ours` is not a failure and exits 0. `data.notEnabled` names each skill left out and the setting that turns it on. It removes
nothing, including a skill whose setting you have since turned off. Running it twice is safe: the
second run is all `unchanged`.

```json
{"ok":true,"data":{"accounts":[{"id":"acc_1","label":"Work","provider":"claude","skills":[
  {"name":"astera-orchestration","result":"written"}]}],
  "notEnabled":[{"name":"astera-browser","setting":"Settings → Agents → Agent browser"}, …],
  "note":"Sessions already open do not pick up new skills; open a new session to use them."}}
```

**Agent sessions read their skills when they start**, so a session already open does not see a
skill installed after it, and `data.note` says so. Open a new session.

**`ext` is for the extensions shared with every account**: the MCP servers, skills, slash commands and
subagents set up once in Settings › MCP & Skills. Every session Astera starts gets the shared MCP servers
when it starts; a server that runs as a command runs in the Host's MCP Gateway, and the session gets only
its address and a token of its own. The skills, commands and agents are copied into each account's
folder, and Astera keeps a record of the copies it owns instead of marking your files. `ext list` names
what is shared and where the copies are. An MCP server's environment names say where each value comes
from (`secret`, `value` or `inherit`), and no value is ever printed. `ext list` reads the profile and does
not show whether the Gateway's processes are running; Settings › MCP & Skills does.

```json
{"ok":true,"data":{"entries":[{"id":"skill-review","kind":"skill","name":"review","enabled":true, …}],
  "copies":[{"id":"skill-review","accountId":"acc_1","destination":"…/skills/review","adopted":false}],
  "claudePlugins":[{"id":"superpowers@claude-plugins-official","name":"superpowers",
    "marketplace":"claude-plugins-official","version":"7.0.0","installPath":"…/extensions/claude-plugins/…",
    "enabled":true,"update":{"version":"7.1.0","checkedAt":"2026-11-02T02:00:00.000Z", …}, …}],
  "codexPluginAccounts":[{"accountId":"acc_2","installed":{"superpowers":"7.0.0"},"waiting":false,
    "turnedOff":[],"at":"2026-11-04T09:30:00.000Z"}]}}
```

`ext list` also names the Claude Code plugins shared in the Plugins group of that tab, in `claudePlugins`,
one object each. They are not in `entries`, so `runtimes expect` does not take their ids. Each has `id`
(`<name>@<marketplace>`, Claude Code's own id), `name`, `marketplace`, `source` (where the marketplace comes
from), `version`, `installPath` (the one copy Astera loads into every Claude session it starts),
`dependencies` (plugins installed with it, each with `id`, `version` and `installPath`), `importedFrom` (the
account it was taken from), `enabled`, `addedAt`, `lastUpdated`, `enabledAt` (once it has been turned on),
`fingerprint` and `update`. `update` is there only when a check found a newer version in the marketplace:
`version` is that version, or `null` when the marketplace does not say, and `checkedAt` is when. It marks the
plugin and installs nothing; only **Update** in the app does. `claudePlugins` is `[]` while nothing is
shared. `ext` only reads them: no verb shares, updates, turns off or removes a plugin, and `ext list`
itself reads only the profile, never an account's folder. The Host, not the CLI, installs the shared
plugins into the Codex accounts and writes their `config.toml` (the marketplace entry, the enabled
flags of plugins and the trust of their hooks), and `codexPluginAccounts` below reports what it did.

A damaged `extensions/claude-plugins.json` does not fail `ext list`. `claudePlugins` is then left out, because
`[]` would say nothing is shared, and `claudePluginsError` gives the message, which names the file. `entries`
and `copies` are answered as usual and the exit code stays 0. `ext list` keeps no copy of the damaged file.

Every shared plugin is also installed into every Codex account, and `ext list` says how each account
stands in `codexPluginAccounts`, one object per Codex account that has something to report: a shared plugin
installed, an own plugin turned off, a failure or a wait. An account with none of these has no object.
`accountId` is the account's id. `installed` maps each shared plugin's name to the version that account has
installed from Astera's marketplace, and is `{}` when it has none. `held` lists the shared plugins installed
there whose new version could not be converted for Codex, so the account keeps the version in `installed`;
it is there only when there are some. `waiting` is `true` while a new plugin, a new version or a removal is
held back because a Codex session Astera started with that account is still running; it is applied when
those sessions end, and turning on or off a plugin the account already has is not held back. `failure` is
there only when the last pass failed in that account, with `message` and usually a `code`
(`marketplace-taken`, `codex-unsupported`, `config-unreadable`, `hooks-unreadable`, `refused` or
`timed-out`). A failure in one account does not stop the others, and a plugin that could not be installed
or removed does not stop the rest of that account. `turnedOff` lists the ids (`<name>@<marketplace>`) of
the account's own plugins that Astera switched off because a shared plugin of the same name is on, and is
`[]` when there are none. `at` is when the pass last ran for that account. `codexPluginAccounts` is `[]`
while no account has anything to report, and likewise when the file is missing or damaged. The installed
versions are read from Codex again at the next pass, but `turnedOff` is Astera's only record of which own
plugins it switched off, so the next pass keeps a copy of a damaged file beside it (`.bak`). A file that
is there and cannot be read does not fail `ext list` either. `codexPluginAccounts` is then left out and
`codexPluginAccountsError` gives the message, and `entries`, `copies` and `claudePlugins` are answered
as usual.

`ext sync` puts the shared skills, commands and agents into every account now. The Host does the same
whenever the shared extensions change, when it starts and when an account is added, so this is for
checking, and for an account folder changed by hand. Each item comes back per account with `outcome`:
`written`, `unchanged`, `adopted` (an identical copy was already there), `restored` (a copy edited
outside Astera was put back, and the edit is kept under `extension-state/backups`), `conflict` (the
account has its own different copy, which is left alone until you replace it in Settings), `removed`,
`forgotten` (a copy that stays because Astera did not write it or it was changed), `not-applicable`
(Codex has no slash commands or subagents) or `failed`. **Any `failed` makes the command exit 1**, with
the items in `error.details`. Running it twice changes nothing the second time. A damaged registry or
`accounts.json` is a 6, and the message names the file.

**`agents list` names every agent Astera knows and the roles each may take.** The built-in ones come first in a fixed
order: `claude` and `codex` (native, on your accounts), then `google-antigravity`, `deepseek-harness`, `opencode`,
`gemini-cli`, `github-copilot-cli`, `grok-build`, `kimi-code`, `qwen-code` and `pi` (over ACP, on the agents registered in Settings › Agents). After them comes each
registered agent that matches no preset, as `custom.<ext id>`. Each row carries `kind`, `stage` (`stable`, `preview`
or `legacy`), `notice` when there is one (Gemini CLI's says that Antigravity CLI is its successor), `instances` and
`roles`. A native agent's instance holds every account of its provider; an ACP agent has one instance per
registration, with its `ext_` id, name, command and arguments, `trusted` (whether a person confirmed its command,
arguments and variables as they are now) and `env` (each variable's name and whether it is secret), and never a value,
a plain one included. When the store that holds the confirmations cannot be read, `trusted` is left out of every
registration and its state is `trust-unavailable`. `agents inspect` prints the same. `trusted` is there only in what the
Host answers; where Astera does not know it, as in offline `agents capabilities` or a run's result, the key is absent. `roles` has
`interactive`, `coordinator`, `worker` and `reviewer`, each with `status`, `eligible` and the `reason` when it is not
eligible. A status is `supported` only where a run with a real account showed it, `unverified` where only contract
tests did or nothing has, and `unsupported` where Astera does not do it: an unknown is never shown as supported. An
agent with no account or registration is eligible for nothing, and its reason starts with `AUTH_REQUIRED` (add an
account) or `NOT_REGISTERED` (register it). The rows are under `data.agents`. In what the Host answers each row also
carries `state`, the best of its instances' states, with `found` (whether the program is there), `foundAt` (when the
app's startup search ran), `path`, and `install`: the agent's install page (`docs`) and, where its platform has one, the
`command` to run yourself. Each registration's instance has its own `state`, `found` and `lastCheck`, the result of the
last Test (from the app or from `agents doctor --probe`), kept only while the registration is unchanged. A native
agent's state is `unsearched`, `not-installed`, `no-account` or `accounts`; an ACP agent's is `unsearched`,
`not-installed`, `found` (installed, not registered), `trust-unavailable`, `untrusted`, `secret-missing`, `too-old`,
`sign-in`, `ready`, `error` or `untested`. They come from the app's last search, the stored secret names and the last
Test; nothing is started, and `agents doctor` is what asks a program its version.

**`agents inspect --agent <agentId|ext id>` shows one agent whole**: its row, every capability with its status,
value and reason, and `evidence`, the records its statuses rest on, each a contract test or a run with a real account,
with its reference and date. `--agent` takes an id from `agents list`, or a registration's `ext_` id, which names the
row the registration is under. A registered agent that matches no preset rests on the generic ACP contract tests only.
An id nothing has is a 4. Like `list`, it starts nothing, and an agent session and MCP (`list_agents`) may read both.

**`agents eligible [--run <id>] [--role worker|reviewer|coordinator]` says who may take which role, and why not.** It
lists one entry per instance and role: each account of Claude Code or Codex (its `ref` is the account id) and each
registration of an ACP agent (its `ref` is its `ext_` id), with `agentId`, `instance` (narrowed to that account or
registration), `role`, `eligible`, `status` and the `reason` when it is not eligible. `ref` is the id to name that
instance by. The `status` is the catalog's, unchanged: `supported` only with a real-account record, otherwise
`unverified`. Whenever the `status` is not `supported`, eligible or not, `statusReason` gives the catalog's words for
it: `contract tests only` when only contract tests ran, `not run` when nothing did, or why the role is unsupported. Without `--role` it lists `worker`, `reviewer` and `coordinator`; `interactive` is no collaboration role.
An agent with no account or registration has nothing to reference and is left out. Given `--run` (a Run id, or a Job id
for its latest Run, or for the Job itself before its first Run), a Run whose Job runs in a sandbox rules every external
agent out of the worker and reviewer roles, and a caller that is itself a sandboxed session cannot hand work to an
external agent; without it nothing is sandboxed. Eligible entries come first, then the order of `agents list`, then worker, reviewer, coordinator, then `ref`.
An unknown run is a 4, a `--role` that is none of the three a 2, and a worker session naming a Run it does not work on
a 5. Nothing is started and whether a program is installed is not checked. The entries are under `data.eligible`. An
agent session and MCP (`list_eligible_agents`) may read it.

**`agents matrix [--run <id>]` lays every agent as a coordinator against every agent as a worker.** It is built from
the entries `agents eligible` gives, with one candidate per catalog agent (`claude`, `codex`, each ACP agent,
`custom.<ext id>`) whatever its accounts or registrations, so a new agent adds its pairs and no pair is written down
anywhere. `data.pairs` holds each directed pair once, the same agent on both sides included, with `coordinator`,
`worker`, `status`, `reasons`, `records` and `verified`. A pair is `eligible` when the coordinator may coordinate and
the worker may work; otherwise it is `blocked`, `reasons` gives each side that may not with its reason
(`reasons.coordinator`, `reasons.worker`), and `reason` joins them in one line. An ACP agent may not coordinate yet, so
every pair it would coordinate is blocked with its catalog reason, and an agent with no account or registration is
still a candidate, blocked with `AUTH_REQUIRED` or `NOT_REGISTERED`. `records` lists each kind of record of that very
pair, alone or with a reviewer (`contract`, `real-account`), and is empty when there is none; `verified` is the best of
them, or `none`. What each agent showed in its own role never verifies a pair. A record counts only when the
coordinator delegated, read the reported result back and sent a follow-up revision through the common tools. A
contract record for an ACP agent comes from the shared ACP path driven with a fake ACP agent and names the class `acp`,
which matches every ACP agent, so only a real-account run verifies a named product. A blocked pair can still show a
contract record: the record says the shared path was driven, not that this pair can run here now (`status` and
`reasons` say that). A real-account record names the versions it ran on, and the matrix does not yet tell when one
of those has changed.
`data.triples` holds every reviewer that may review over each eligible pair, with `independence`, `records` and
`verified` from records of that triple. `independence` is decided per catalog agent: a reviewer that is the worker's
agent is `same-agent-separate-session` here even on another account, where the record of an actual review may say
`cross-agent`. `data.counts` gives `eligiblePairs`, then `contractPassed` (eligible pairs with a contract record),
`realPassed` (eligible pairs with a real-account record) and `unverified` (eligible pairs with neither). The first two
are counted apart, so a pair with both kinds is in both and the three can add up to more than `eligiblePairs`.
`data.roles` gives, for `coordinator`, `worker` and `reviewer`, the catalog agents eligible for it and how many of them
have a real-account or a contract record of that role, or neither (`eligible`, `realAccount`, `contract`,
`unverified`); this role evidence verifies no pair. Eligible pairs come first. With `--human` it prints a header and a
row per pair (coordinator, worker, status, `ran` with the kinds of record or `unverified`, and the reason), then the
tallies. `--run` is read as `agents eligible` reads it, and so are a sandboxed caller and a worker session. Nothing is
started. An agent session may read it; MCP has no tool for it.

**`agents doctor --agent <agentId|ext id>` asks an ACP agent's program whether it is there and new enough**, afresh,
with nothing remembered from an earlier start. It looks for the program the way a start finds it and, when it is
there, runs it with its version flag and nothing else. Each registration of the agent is one entry of `checks`, with
its `registrationId`, `command`, `installed`, the `version` it printed, the oldest Astera starts (`min`) and `refusal`
when it may not start, ending in its code (`NOT_INSTALLED` or `UNSUPPORTED_VERSION`, or a launch refusal: `AGENT_UNTRUSTED`,
`AGENT_SECRET_MISSING`, `AGENT_TRUST_UNAVAILABLE`). A registration nobody confirmed is reported with `untrusted: true`
and its program is not run, `--version` included. An agent with no registration is
checked by the catalog's own launch command, such as `opencode acp`. An agent whose preset knows no way to ask (Gemini
CLI, a custom one) has `version` null. Claude Code and Codex are checked in Settings › Accounts,
and naming one is a 2. **`--probe` also starts each registration and opens an ACP session with it**, in an empty
folder of its own that is removed afterwards, as **Test** does in Settings › Agents, and adds what it said as
`probe`. It also keeps that result as the registration's `lastCheck`, as the app's **Test** does, so `agents list`
and Settings › Agent list show it; a refusal is not kept. Starting an agent is a person's to do, so `--probe` from
inside an agent session, from MCP or from a plugin is refused with a 5 before anything starts.

**`agents capabilities` stays the provider table**, one row per kind of worker, with no Host. Its output is the
table alone, the same with or without `--human`. **Given `--json` in so many words, `data` also carries `agents`**:
the rows `agents list` gives, built from this profile's accounts and registrations without a Host. A damaged
`accounts.json` or `app-settings.json` is then a 6, and `error.details.repair` names the file.

**`agent-profiles` keeps the agent profiles**: each a name for a set of accounts (one provider's, in the order
they are tried), the shared MCP servers its sessions leave out and a permission choice: `inherit` (Astera's
setting), `bypass` (run without permission checks) or `ask` (run with permission checks). Skills and commands are
shared by every profile. The Host
answers these commands, so they work with Astera closed. `show`, `update`, `archive`, `restore` and `delete` take
the profile's id or its name in `--id`. `--exclude-mcp` takes the names `ext list` shows; a name no shared MCP server
has is refused with 2, naming it, and nothing is changed. `update` changes only the flags given, and its
`--account` and `--exclude-mcp` replace the lists (`--exclude-mcp ""` leaves no server out). An archived profile
starts no new work, while the work that holds it goes on; `restore` takes it back. `archive` records when
(`archivedAt`) and, with `--reason`, why (`archivedReason`, one line of at most 200 characters; a line break or a
longer one is refused with 2), and `restore` clears both. A scheduled Job that uses an archived profile waits
instead of firing until it is restored (see "A schedule's fire runs a Job exactly the way `jobs run` does",
above). `delete` is refused with 6 while unfinished work holds the profile. Changing profiles is for a person: from
inside an agent session the changes are refused with 5, and the reads are not. A profile the Host refuses says why in
`error.details.reason`: `name-empty`, `name-too-long`, `name-taken`, `no-account`, `unknown-account` or
`mixed-provider` with 2, and `in-use` with 6.

**`--sandbox on` starts the profile's sessions, terminal and chat, in their CLI's own sandbox**; `off`, the default,
starts them as before, and a profile made before the switch existed reads as `off` (`agent-profiles list` shows it as
`sandbox`). In Codex's sandbox a session never stops to ask (`-a never` takes the place of the permission bypass; a
chat's thread names the profile and its approval policy is `never`), so the tools of the MCP servers Astera shares
with it are approved as the bypass approves them (`default_tools_approval_mode`; a stricter mode your organization
requires still wins), and a terminal session runs on its own server (`--no-daemon`). It needs codex 0.160.0 or later: an older codex, or one whose version cannot be read, is not started
(`SANDBOX_UNAVAILABLE: cli-too-old codex …`), and a chat whose thread Codex does not confirm runs under the profile is
stopped (`SANDBOX_UNAVAILABLE: profile-not-active codex`). On every OS it writes only in its folder, the git directories of the folder's repository (never their
`hooks` or `config`, nor what decides where git finds them: each `commondir` file, the `modules` folder of submodules'
git directories, and a worktree's `.git` file; a start makes a missing `commondir`, holding `.`, and an empty
`modules`, so they can be kept read-only) and the temp folder, where npm's cache goes, and never in Astera's own profile
folder, even where its folder holds it (a session started in the home folder), though it still reads the Host key
there; it cannot read `~/.ssh`, `~/.aws`, the GitHub CLI's
and gcloud's settings, `~/.docker`, `~/.npmrc`, `~/.git-credentials` or `~/.kube`; and the network works. On macOS
`~/Library/Keychains` is closed too, and on Linux the session bus a secret service answers on. On macOS and Linux it
cannot open the folder the Host's socket is in either, nor any other Host's folder of yours beside it (`astera-host-*`
that you own, such as the dev app's Host beside the installed app's) that is there when the session starts (a Host
started later is not closed to it), so its `astera` reaches the Host only through the loopback
endpoint with the session's own token (`ASTERA_LOOPBACK`, above). A Claude Code session,
terminal or chat, gets Claude Code's own sandbox on macOS and Linux through its settings file, with the same limits: its
commands cannot run outside it, and a Claude Code whose sandbox cannot start exits at once and says why in its tab;
`astera` runs outside it, as a command line of its own: a line that starts with something else (`cd x && astera …`,
`"$ASTERA_CLI" …`) runs inside the sandbox, and so does one that pipes or redirects text into `astera` or feeds it a
heredoc (measured with Claude Code 2.1.316). The sandbox reaches no Unix socket, the Host's included, and no TCP port on
`127.0.0.1`, so the loopback endpoint is closed to it too and `astera` fails there on macOS as on Linux: it ends with
`HOST_NOT_RUNNING` and says to run the line on its own, with each `-` value given inline in quotes (`--body "…"`). On Linux its git reads an excludes file Astera writes
(`<profile>/sandbox/excludes-<uid>`: the person's own `core.excludesFile`, or git's default one, then the names the
sandbox keeps placeholders for, such as `.bashrc` and `.vscode`), so `git add -A` works. A sandboxed Codex session on Windows runs as the
sandbox's own account, which cannot read the person's home, so its git reads a copy of the person's global excludes
that Astera writes in the temp folder. Claude Code has no sandbox on
Windows: there the switch only keeps its file tools, not its shell, out of those folders and from changing the profile
folder, and npm keeps its own cache.
A command the person types in a Claude session with the `!` prefix usually runs outside Claude Code's sandbox; the agent's own
commands run inside it. Claude Code's sandboxing docs (https://code.claude.com/docs/en/sandboxing, "What runs outside the
sandbox" and "Turn off the retry with strict sandbox mode") say a command you enter at the `!` shell-mode prompt "runs
unsandboxed in most sessions", and name the sessions where it is sandboxed: "A background session: strict sandbox mode covers
shell-mode commands too" and "A Linux session with `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB` set: every command runs sandboxed,
shell-mode commands included". Seen on a Mac, 2026-10-29: a profile folder write typed with `!` succeeded.
What a sandboxed session starts runs in the sandbox too, whatever profile it names: a session it makes with `sessions
create`, a Job it makes (its coordinator and every worker), a Task it adds to any Job and a worker it starts with
`worker-start`. On Windows a Claude Code start is sandboxed when its shell can run in Codex's sandbox (a Codex
account whose Windows sandbox is set up); otherwise it is refused with the reason's code (`SANDBOX_UNAVAILABLE: no-sandbox claude`,
`cli-missing codex`, `windows-setup codex <account>`, …) rather than run without one. Nor does a sandboxed session hand work to what
runs outside the sandbox: from inside one, typing into a session that is not sandboxed (`sessions send`, a
`worker-start --terminal` into it, a `reply` its worker reads) is refused with 5 and
`SANDBOX_UNAVAILABLE: outside-sandbox session <id>`, running a Job no sandboxed session made (`run-start`, `jobs run`,
`run-spawn`, `run-resume`, `runs resume`, `runs reconverge`) with `outside-sandbox job <id>`, and placing, starting
or setting going again a Task that neither it nor its Job was made by a sandboxed session, or answering its question
(`tasks dispatch`, `worker-start` with or without `--terminal`, a `task-update` to any status but `failed` or `blocked`,
`questions answer` with anything but `mark-failed`) with `outside-sandbox task <id>`, before anything is typed, placed
or started. A message or a question in a run (`send`, `ask`) is open to a worker of that run and to the coordinator
Astera started for it; from any other sandboxed session it is refused with `outside-sandbox job <id>` unless the
run's Job is a sandboxed session's. A sandboxed target is not refused, and a worker's `send` and `ask` in its own run
stay open whoever its coordinator is.
A Task's checks (`--validate`) run in the same kind of sandbox its workers ran in, since they run the files the workers
edited (a package script, a test, a build file). The kind is the one each attempt's session actually started with, kept
on its Dispatch; a lifecycle Task's merged check follows the latest sandboxed worker Dispatch of its Run (a reviewer's
never counts). A Codex worker's check
runs as `codex sandbox` with the session's own permission profile, as that account; a Claude Code worker's, on macOS and
Linux, under the sandbox runtime Claude Code builds its sandbox on (`@anthropic-ai/sandbox-runtime` 0.0.79, through
Astera's own runner, network allowed as in the session). A check whose sandbox cannot be put around it (the account's
Windows sandbox not set up, the runtime missing a tool, Ubuntu's AppArmor profile for bubblewrap) is not run outside it
and is not the code's failure: the Task asks a person (retry, skip the check, or mark the Task failed), saying why in a
check's words and what can be done there (for an account whose Windows sandbox is not set up, Set up beside it under a
sandboxed profile in Settings › Agent profiles, then retry; for a path no sandbox can carry, that retrying will not
help). A sandbox that stops before the check starts is such a question too, not the code's failure: Astera's check
runner says so with its own exit code, 125, and its own short mark, `astera-sandbox-failed`, as the very last thing it
prints, after a line with its reason for whoever reads the run. It also writes the reason to a file Astera named for the
run, which the question quotes; on Windows the run's output passes through the console, which can glue a long line to
the one before it or break it where it wraps, so only the mark is read from the output. The check's output is kept with
its result. A Claude Code check under the sandbox runtime runs through that runner,
and so does a Codex check on Windows, whose shell first prints a line of its own so the runner knows the check started
(`codex sandbox` there exits 1 for its own failure as for a check's). A Codex check on macOS and Linux runs straight in
its terminal as before, so a sandbox that stops there still reads as the check's failure. A check that ran and failed
is a failure. A Docker check
(`compose`, `dockerfile`) of a sandboxed Task is refused that way too, since Docker reaches past any of these sandboxes.
Claude Code on Windows has no sandbox of its own. When its workers' shell ran in Codex's sandbox (a Codex account's
Windows sandbox set up), its checks run in Codex's sandbox through the same runner as a Codex check, under the Codex
account its shell borrowed and the same profile; if that route is not there when the check starts, the check is not
run and the question says why. When its workers ran with deny rules only, its checks run as before and say `validated
outside the sandbox`. Every check,
sandboxed or not, starts without the variables the Credentials list hides from a session in its folder, and its result
names them (`hiddenEnv`: names only, never a value), which the completion block shows under a failed check; a check that
timed out twice opens a question whose words name them. A value a check needs can be given on purpose in its run
configuration's `env`, which is laid over that environment; inside `codex sandbox` the account's
`shell_environment_policy` still decides what reaches the command, as it does for a session's commands. A reviewer of
such a Task works in the implementer's tree and starts in its own CLI's sandbox too. A Claude Code reviewer on Windows
starts as a sandboxed Claude Code session does there: when its shell can run in Codex's sandbox (a Codex account's
Windows sandbox set up), it starts sandboxed and the Task is not marked. Without that route, it depends on what put the
work in the sandbox. For work a profile's sandbox switch sandboxed, it starts with deny rules only, its file tools kept
out of the login folders and its shell unrestricted, and the Task's `reviewFileToolsOnly` (and its completion block)
says the review ran with file-tool protection only. For a Job or Task a sandboxed session made, it is refused with
`SANDBOX_UNAVAILABLE` and the reason's own code (`cli-missing codex`, `windows-setup codex <account>`, `no-sandbox
claude`, …), as every start of such work is there, and the review asks a person. The packaged app keeps the sandbox runtime's helpers (its Linux seccomp
loader, its JVM proxy agent) out of `app.asar`, and Astera hands srt their unpacked paths.
On Windows the Codex sandbox is Codex's elevated one, which keeps Credential Manager out, and the repository is named a
safe directory for the account it runs as; a repository, a home folder or one of Astera's own folders whose path holds
a character cmd.exe reads as syntax (`" & | < > ^ %`) cannot be carried to it. Each Codex account's home must have the
elevated sandbox set up once (Codex's `codex sandbox setup --elevated --current-user`, which brings up Windows'
administrator prompt): Astera asks
before a sandboxed start, Codex's `doctor --json` first and then, only on a home doctor calls complete, an echo through
the sandbox (on a home with no setup the echo would start the setup and its prompt). The echo runs under the same
permission profile and deny list the account's sandboxed sessions get. Each elevated run applies its list's read
denials to the sandbox's users group, one for the whole machine, and asks Windows to revoke those its home's last run
applied that the new list lacks. That revoke never takes a denial away: Codex's `revoke_ace` uses `REVOKE_ACCESS`
(codex-rs/windows-sandbox-rs/src/acl.rs at rust-v0.160.0, the same in rust-v0.166.0 and on Codex's main branch on
2026-10-29), which "Indicates that all existing ACCESS_ALLOWED_ACE or SYSTEM_AUDIT_ACE structures for the specified
trustee are removed" (Microsoft Learn, ACCESS_MODE) and leaves the deny entries, as measured on Windows 11 (Codex
tracks it as [openai/codex#43363](https://github.com/openai/codex/issues/43363)). So a denial stays on its folder once
any sandboxed run of any account has applied it. A read grant does not lift it either: `GRANT_ACCESS` adds an allow
entry beside it. Only a run that makes that very folder writable to the sandbox does, since Codex's write grant uses
`SET_ACCESS`, which "discards any existing access control information for the trustee" (the same page; measured too),
and Astera's sessions never make a login folder itself writable. Astera still runs the echo under the sessions' own
list, so nothing changes the day Codex's revoke starts working. Codex's setup records the elevated sandbox
as the home's default (`windows.sandbox = "elevated"` in its `config.toml`). Astera's sandboxed launches do not need it:
each names the elevated sandbox itself (`-c windows.sandbox="elevated"`, which Codex takes over the file), and so does
the doctor it asks. So after a setup Astera runs, it takes that line back out of the account's `config.toml` and leaves
the rest of the file as it was (it keeps the old file as `config.toml.bak`), and the home's other Codex sessions run as
they did before the setup. If your line named another sandbox (say `"unelevated"`), Codex's setup writes `"elevated"`
over it, and Astera puts your line back exactly as it was. An inline `windows = { … }` table is the exception: Codex's
setup rewrites it as a `[windows]` table reading `"elevated"`, which Astera leaves and says in its log, so the home then
makes the elevated sandbox its default and gets the warning and Remove described below; Remove leaves it with no sandbox
default, not your earlier value, so add that back by hand. A line that already said `"elevated"` before the setup is
left, since whose it is cannot be told, and so is a home that Codex's older `[features] elevated_windows_sandbox = true`
already made elevated: Codex still honours that key when no `windows.sandbox` is set, and its setup command does not
clear it. For a home whose `config.toml` still makes the elevated sandbox its default, through the line or that key,
Settings › Agent profiles says so in one sentence under that Codex account of a sandboxed profile, with Remove, which
takes them out only when you press it, and a sandboxed Codex session or chat started on that home starts as today and
says so in the line above its terminal or chat. Astera reads only the account's own `config.toml` for this: a project's
`.codex/config.toml` or a Codex profile that sets `windows.sandbox` is not seen. What stays otherwise reaches further
than Astera's sessions: while a home's `config.toml` has the line or that older key (set up before this, or by you or
Codex's own app), a Codex session of that home that is not one of Astera's sandboxed sessions yet still runs its
commands in Codex's sandbox (an Astera tab with YOLO off, a How It Works write-up, your own `codex`, with no bypass flag
and no config turning the sandbox off) runs each command as the sandbox's own account, which those denials keep out of
the login folders too (`~/.ssh`, `~/.aws`, the GitHub CLI's and gcloud's folders, `~/.docker`, `~/.kube`): an ssh `git
push`, `gh` or `kubectl` fails inside its sandbox, and Codex asks to run it outside, or fails it where nothing can be
asked. On a home made stale by another account's setup, such a command can bring up Windows' administrator prompt while
Codex sets the home up again. `icacls <folder> /remove:d CodexSandboxUsers` takes a denial away by hand, until the next
sandboxed run applies it again. The app offers to set up the
one account a start was refused for. A ready answer is kept until Astera restarts or a setup runs through it, so a home
made stale by a setup outside Astera keeps reading ready until then. Settings › Agent profiles also shows, under a
sandboxed profile on Windows, whether each of its Codex accounts is set up, asked of Codex's doctor alone (no sandboxed
echo runs from Settings, so a stale home can read ready there and be refused at its start), with Set up for one that
is not. A session the sandbox
cannot be applied to does not start, and says why with `SANDBOX_UNAVAILABLE: <code>`: `codex-daemon codex` for a codex
that does not take `--no-daemon`, `cli-too-old claude <found> 2.1.306` for an older Claude Code (`cli-version-unknown
claude` when its version cannot be read, `cli-missing claude` when it is not there), `path-unsafe` for such a path in
the repository, `named-path-unsafe` for one elsewhere (a login folder, one of Astera's own; the log names it),
`linked-path` when such a folder is reached through a link inside the session's own folders, which it could repoint
(macOS and Windows Codex, macOS and Linux Claude; on Linux Codex starts and refuses every command there, and the tab
says so; the log names the link),
`git-layout` when the folder's git data could not be read, `windows-setup codex <accountId>` for an account whose
Windows sandbox is not set up (or no longer works: setting up one account's home can leave another's stale),
`windows-check-failed codex <accountId>` when Codex could not be asked about it (not there, too old for `doctor --json`,
timed out), `settings-write-failed` when Claude Code's sandbox settings could not be written into the profile folder,
`command-too-long` when on Windows the profile, which names every worktree's git files, would not fit on the command
line (remove the worktrees you no longer need), and `not-prepared` for a start that skipped the reading Astera does
first. A chain keeps the sandbox state it started
with: the session a roll starts next is in the sandbox exactly when the first one was, whatever the switch says by then,
and only a session started afresh reads the switch again. A roll onto an account the sandbox refuses waits, as a roll
does for any refusal, and says why: a terminal session in its tab, a chat in its pane, naming the Codex account and
where to set it up (Settings › Agent profiles) when its Windows sandbox is not set up, and otherwise in the refusal's
own words (a Claude Code chain's after "Could not move to the next account"). Like every profile change, switching it
from inside an agent session is refused with 5. A profile store that cannot be read refuses a session that names a
profile, with 6 and the file to repair, rather than starting it without the profile.

`jobs create`, `tasks add` and `sessions create` take `--agent-profile <id|name>`. A Job's tasks run as its profile
unless a task names its own, and the profile never picks the coordinator. A task with a profile and no `--account`
runs on the profile's accounts, copied when it is added. A session with a profile and no `--account` starts on the
profile's first account and rolls onto the others. With both, the account given is used, and the profile still
decides the MCP servers and the permission prompts. A profile named with `--agent-profile` must not be archived
(2); a task that only inherits its Job's archived profile still gets that profile's accounts. **A `bypass` profile is
for agents only while Astera skips the checks itself**: from inside an agent session, naming one, or adding a task to
a Job that holds one, is refused with 5 and makes nothing unless **Run agents without permission checks** is on in
Astera's settings. A person at their own shell is not asked. Nor is the coordinator Astera started for a run about the
profile its Job holds: the person chose that profile, so the tasks it adds to the run it carries out inherit it. A
bypass profile the coordinator names itself with `--agent-profile` is asked about like any other, and so is a session
that drives the run from outside (one that made itself its driver with `check --run`). Running a Job that holds a
bypass profile starts work as it too, so from inside an agent session `jobs run`, `runs resume` and `runs reconverge`
of such a Job's runs are refused with 5 and change nothing under the same setting. So are they when the work would run
as a bypass profile a task names in a Job with none: a task the new run copies, a task of the run not finished yet,
or for `runs reconverge` any task of the run, since its repair borrows one's profile. Starting one task's worker is
asked the same about that task's profile: `tasks dispatch`, and `worker-start` unless the caller is the coordinator
Astera started for that run; the Host's and Astera's own placing is not asked. So is `task-update --status ready` or
`pending` of such a task, which puts it back where the loop places it, again except from that coordinator while its run
is running, and so is `questions answer` with an answer that starts the task again: on a question whose repair budget
is used up any answer but `mark-failed` (`retry-once` opens a new attempt, and any other text puts the task back where
the loop places it), and on a GitHub question `continue` or `retry`, which start its round afresh. Any other answer
only lets the task go on and is not asked. A profile deleted since runs as before, and a profile file that cannot be
read refuses with 6 and `error.details.repair`. These refusals
say why in `error.details.reason` too: `agent-profile-unavailable` (unknown or archived) and
`agent-profile-no-account` with 2, `agent-profile-bypass-refused` with 5.

```json
{"ok":true,"data":{"profiles":[{"id":"ap_3f2a9c01b7de","name":"Reviewer","status":"active",
  "accountIds":["acc_1","acc_2"],"mcpExclude":["mcp-github"],"permission":"ask", …}]}}
```

**`agent-profiles audit` says what looks unused, duplicated, broken, failing, over-broad or costly**, and what the
Rules cannot cover: the same findings **Settings › Security & Access › Findings** shows in the app. It covers every
kind, not only profiles: agent profiles, the shared MCP servers, skills, commands and agents, paired Runtimes,
credentials, Jobs and Runs, and the CLIs' coverage of a deny rule. Each finding has a `key`, its `rule`, its `subject`
(`kind`, `id` and `name`), a `reason` and one `action`, the step that would resolve it. **Nothing is ever acted on**:
no finding archives, removes, turns off, revokes or blocks anything, and the command changes nothing but the ignore
list, which only `audit-ignore` and `audit-unignore` change. It exits 0 whatever it finds. The rules, with thresholds
fixed in this version:

- `unused-profile`: an active profile last used more than 90 days ago (or, never used, made more than 90 days ago)
  that no scheduled Job holds.
- `duplicate-profile`: active profiles with the same accounts in the same order, MCP exclusions, permission and
  sandbox. One finding names the whole group.
- `broken-reference`: a profile that names an account or a shared MCP server that was removed, or a Job or Task not
  finished yet that runs as a profile that is gone or archived (a scheduled Job that waits on an archived profile says
  so in `jobs list` instead).
- `failing-profile`: a profile with at least 5 worker starts in 30 days, at least half of them failed.
- `unused-mcp`: an enabled shared MCP server no session called in 30 days.
- `coverage-gap`: a deny rule in force whose action the sessions of one CLI and session kind see (observe), or block
  (enforce), only in part or not at all, while an active profile runs on that CLI. One finding per CLI, session kind
  and rule, whose key ends with the rule's id, so each rule's gap is ignored apart.
- `stale-runtime`: a paired Runtime not reached in more than 30 days.
- `unmanaged-credential-reference`: a shared MCP server that passes a variable from the session that the Credentials
  list does not name.
- `stale-credential`: a shared MCP server's stored secret not used through Astera in 30 days.
- `over-broad-profile`: a profile that runs without permission checks though every call it made in 30 days only read
  (key ending `:bypass`), that runs outside the sandbox though every call said whether it read or wrote, it wrote only
  inside its folder and touched no login folder (`:sandbox`; a call such as `npm install` or `cargo build` may write
  to caches in the home, and `git config --global` writes outside), or that gets a shared MCP server it did not call
  (`:mcp:<id>`, one per server). It needs at least 10 recorded calls, and settings that have not changed in 30 days.
- `token-spike`: a Run that used at least 3 times the median tokens of its group's Runs in 30 days, with at least 5
  Runs in the group (its Job's profile, else its first worker's, else its account).
- `unused-skill`, `unused-command`, `unused-agent`: a shared skill, command or agent installed for Claude Code alone
  with no recorded use in 30 days.

**The findings from usage need Observe on for 30 days**: `unused-mcp`, `over-broad-profile` and the unused skill,
command and agent findings. Their history counts from when observe or enforce was last turned on (`observingSince` in
`policies show`), and never from before this version first ran on the profile, less each day whose records stopped at
the size limit. When the records pass the size limit and their oldest days are dropped, the history counts from the
day after the last one dropped. Until it has 30 days, none of them is raised and `observe` says so:
`{"on":false,"days":0}` while observe is off, or how many whole `days` it has had, which `--human` prints first as
"Usage findings need Observe on for 30 days. It has been on for 12 day(s)." (or "Observe is off."). Something shared,
turned on or made within the 30 days is not judged either. `failing-profile` and `token-spike` read Dispatch outcomes
and token totals, which are kept whatever the mode, so they do not wait. A skill Codex can use too is never a finding,
since Codex does not report which skills it used: when Claude reported no use of it, `info` says so and that Codex
cannot tell. `info` also says when Claude cannot tell (a Claude Code older than 2.1.312 here, a Claude chat in the
window, whose typed skills and commands are not reported, or a Claude session started without the hooks that report
uses), and for an item Codex has too, that neither can. An `info` line is never a finding and has no key.

**A source that cannot be read drops only its own findings.** `unread` names it, one of `profiles`, `accounts`,
`orchestration`, `tokens`, `policy`, `records`, `extensions`, `account-mcp`, `credentials`, `credential-uses`,
`runtimes`, `extension-uses`, `ignored`, `settings` and `cli-version`, the findings that need it are left out, the rest
are given, and `--human` closes with "Could not read: …". A use log that stopped at the size limit on a day of the last
30, or dropped one of those days to keep under it, counts as unread, since its uses are missing. With `policy` unread,
how long Observe has been on is not known: `observe` reads `{"on":false,"days":0}` and `--human` prints the unread line
instead of the Observe note. With `ignored` unread, every finding shows as open. The Host computes the findings when
asked and keeps them for a minute, so a change elsewhere may take a minute to show; an ignore shows at once.

**`audit-ignore <key>` sets a finding aside**: `audit` leaves it out, and `audit --all` shows it with `"ignored":true`,
`ignoredAt` and the `--note` given (one line of at most 200 characters; a longer one or one with a line break is 2).
Ignoring it again replaces the note. It holds until `audit-unignore <key>`, whatever later happens to its subject. The
key is the word after the command, as `audit` gives it (`audit --quiet` prints only the keys, one per line); a key no
current finding has is 4, and nothing is written.
`audit-unignore` answers `"removed":false` for a key that was not ignored. The Host keeps the ignores in
`findings-ignored.json` in the profile; a damaged one refuses both with 6, and a copy of it is kept beside it. **An agent
session may read the findings**, which hold names and ids only, never a value, a command or a file's contents; the two
ignore commands are refused there with 5, so an agent cannot hide a finding about itself. MCP clients, plugins, the SDK
and a paired controller (`--runtime`) have none of the three.

```bash
astera agent-profiles audit --human
astera agent-profiles audit-ignore stale-runtime:rt_lab --note "the lab is shut until spring"
astera agent-profiles audit --all --json
```

```json
{"ok":true,"data":{"findings":[{"key":"unused-profile:ap_3f2a9c01b7de","rule":"unused-profile",
  "subject":{"kind":"profile","id":"ap_3f2a9c01b7de","name":"Reviewer"},"reason":"Not used in 120 days.",
  "action":"Archive the profile.","ignored":false}],"info":[],"observe":{"on":true,"days":12},"unread":[]}}
```

**`credentials` reads the Credentials list**, the same as **Settings › Security & Access › Credentials** in the app: what
Astera keeps out of the sessions it starts. Shared MCP servers that hold a stored secret appear on their own, hidden by
default (the Gateway gives the session the server, so the raw variables go); the entries you registered name environment
variables and CLI login presets (`gh`, AWS CLI, Google Cloud CLI, npm, Docker, kubectl), never a value. Hiding applies to
every agent session, or to the projects an entry is narrowed to, and counts for sessions started afterwards. A preset
points its CLI at an empty location of the session's own, so a login made inside one session stays in that session.
Names the CLIs, Astera or the OS need (`ASTERA_*`, `CLAUDE_*`, `PATH`, `TEMP` and the like) are never hidden. The list is
changed only in the app, so an agent cannot switch off its own hiding; an agent session may read it, but not the uses
`credentials show` lists. `credentials doctor` says what hiding reaches and what it cannot: a program running as you can
still read your files and OS stores, git and Docker hand their stored logins to any program that asks, and a variable
your shell startup files set can come back in the commands an agent runs through a shell. Astera does not search the
machine for credentials. Doctor then says, one line each and for every OS whatever this machine is, what an agent
profile's sandbox does for Codex and for Claude Code (`Sandbox, Codex on Windows: …`; Claude Code on Windows is a
warning, since its shell is not restricted there unless Codex's sandbox runs it), that a sandboxed Claude Code session's git on Linux reads an excludes
file of Astera's so `git add -A` works, and the sandbox's limits: `curl` fails TLS inside a sandboxed Codex session on
Windows, `gh` inside cannot use your login (GitHub work goes through Astera), pushes from inside stay with the Host on
Windows, a chain keeps the sandbox state it started with, a worktree a sandboxed Codex session adds itself has a
`config.worktree` its sandbox profile does not name, setting up one Codex account's Windows sandbox can leave another
account's setup stale (from Codex's source, not measured), and Claude Code's use of its sandbox settings was measured on
the runtime it uses (srt), not with Claude Code itself.

**The secret variables of registered agents** are listed apart, under `data.agents` of `credentials list`: one entry per
registration that has any, with `id` `agent:<ext id>`, `kind` `agent-secret`, the variable names and `lastUsedAt`, never
a value. Each start that hands secrets to an agent records a credential use, `agent.env`; the uses appear in the app,
under Settings › Security & Access › Audit Logs › Credential uses, filtered by provider "Agent". **Only a person confirms
a registered agent, in the app** (Settings › Agents); nothing in the CLI, MCP or an agent session does. Until then a
start, a chat, a terminal, a Task attempt or a review by that agent is refused: `AGENT_UNTRUSTED` (HTTP 409, exit 6,
confirm it in the app), `AGENT_SECRET_MISSING` (409, exit 6, a secret variable has no stored value;
`error.details.missing` names them) or `AGENT_TRUST_UNAVAILABLE` (424, exit 1, the store could not be read;
`error.details.problem` says why). Each refusal carries `details.registrationId` and `nextSteps`, whose sentence says
where in the app the person fixes it (Settings › Agents › Reviewers).

**`audit` and `policies` are observe mode**, the same as **Settings › Security & Access** in the app. After
`policies set-mode --mode observe`, every session Astera starts records the tool calls it makes once each has run
(`coverage` in `policies show` says what can be seen for each provider and kind of session): the kind of action
(`git.remote.write`, `filesystem.write`, `mcp.call`, …) and a short target (`git push`, a path relative to the
session's folder or `outside project: <name>`, a host name, `server.tool`), never the full command, its output, a
file's contents or a secret. Nothing is blocked and no session waits. A session already running keeps what it started
with. `compatibility`, the default, observes nothing, and observe writes nothing new in it (the token totals `runs get`
shows are kept in `token-totals.json` in every mode); turning observe off keeps the records and the rules. While
observe or enforce is on, `policies show` and every policies change answer `observingSince` too: when it was last
turned on from off, which a switch between observe and enforce keeps and turning it off drops. `agent-profiles audit`
counts Observe history from it (a file from before it existed has none, and the count then starts when this version
first ran on the profile). The Host keeps the records in the profile (`audit/`, a file a day, for 30 days or up to
50 MB) and the rules beside them (`audit-policy.json`), so these commands work with Astera closed.

**`policies set-mode --mode enforce` stops what the rules deny.** Every Claude Code or Codex session Astera starts
afterwards runs a blocking hook before each tool call, with Astera's own executable (the Host runtime on Windows, the
app run as node elsewhere). The hook reads the rules at that call and decides it there: a call the rules deny does not
run, the agent is told `Blocked by Astera Rules: …`, and the call is recorded with the decision `blocked` and the rule
(`ruleId`) that stopped it. Before any rule, an agent session cannot write Astera's profile folder or run an `astera
policies`, `credentials` or `agent-profiles` command that changes them (the findings' ignore list among them), and a
rules file it cannot read lets only reads through. An agent running as you can still write those files from a script it
runs. A session does not start in enforce when it cannot be protected: Claude Code older than 2.1.306, codex older
than 0.160.0, a CLI that is not there
or whose version cannot be read, Claude Code hooks turned off by your organization's managed settings on this computer
(a policy served from the claude.ai console cannot be seen), a codex that does not take `--no-daemon`, or no Astera
executable to run the hook (Windows without the Host runtime). A project's own `disableAllHooks` does not turn the hook
off. A session whose calls arrive with no sign that its hook ran is stopped, with the reason in its tab. Each tool call
takes about 0.1 seconds longer: starting the hook with the starter Rules took a median of 0.13 seconds on Windows, 0.08
to 0.13 on macOS and 0.07 to 0.11 on Linux (20 starts a run; macOS and Linux in two runs on GitHub's runners).
`enforceCoverage` in `policies show`
says what is blocked for each provider and kind of session: what is typed into a Codex shell that is already running is
not checked. Like observe, the mode counts for sessions started afterwards, and a session started in enforce keeps
blocking until it ends: its blocked calls are recorded even after the mode is turned off.

`sandboxCoverage` in `policies show`, whatever the mode, says what an agent profile's sandbox (`--sandbox on`) blocks
for each CLI on each OS (`provider`, `os` as `win32`, `darwin` or `linux`), claiming only what was measured: `write`
(outside the session's folders), `sensitive` (the folders holding logins), `stores` (the OS secret store) and `network`.
Codex's sandbox blocks the first three on every OS and allows the network (`seen`, printed `allowed`). Claude Code's
blocks them on macOS and Linux, with `stores` noted `runtime-measured`: the runtime its sandbox runs on was measured,
not Claude Code's own use of it. On Windows Claude Code has no sandbox of its own: its `write`, `sensitive` and `stores`
are `enforced` with the note `via-codex`, which means they hold only in a session whose shell runs in Codex's sandbox.
A sandboxed Claude session's start puts its shell there when Git Bash is found and a Codex account is registered, with
a recent enough codex and its Windows sandbox set up (Settings › Agent profiles); otherwise the session starts with
deny rules only, which keep the file tools out of the login folders and leave the shell unrestricted, and its start
says why. In a session whose shell runs in Codex's sandbox, the PowerShell tool is off, and `.claude` in the work
folder (made if missing) and an existing `.mcp.json` are read-only to the shell, so it cannot plant what Claude Code
runs outside the sandbox; a missing `.mcp.json` can still be made by the shell. These guards outlive the session: after
such a session ran in a folder, no sandboxed session's shell, Codex's included, can write `.claude` or an existing
`.mcp.json` there (the file tools still can). Codex's `stores` on Linux is noted `bus-path-only`: the deny names the
session bus by its file path, and a bus on an abstract socket is not denied. `--human` prints it as a table of its own,
headed `sandbox`, under the other, with "Windows: the shell runs in Codex's sandbox when a Codex account's Windows sandbox is set up …" beside the Claude Code Windows row and,
under the table, that outside the login folders the home folder stays readable inside the sandbox. Settings › Security
& Access shows the same two lines. The tab of a sandboxed session shows a marker; for a Claude Code session on Windows whose shell is not in Codex's sandbox it says
there is no sandbox, only deny rules for the file tools (the session's `sandboxKind` is `deny-only`, else `sandbox`).

The rules say what each call would get if Astera enforced them. They are tried in order: the first rule whose action
matches a call decides it, `allow` or `would-deny`, and `otherwise` decides a call no rule matches. A rule's action is
matched exactly, or by a start ending in `*` (`git.*`), and a rule with `--scope inside-project` or `outside-project`
matches only calls known to be inside, or outside, the session's project folder. Each command of a line
(`cd sub && git push`) is judged on its own, and a command a rule denies makes the line `would-deny` wherever it sits:
in a compound line, in a loop or an `if` block (it may not have run, and the preview errs toward flagging it), or beside
a command Astera could not read. A line with no denied command is `unknown` when Astera could not read all of it (a
shell command or script it does not know, or a call to a tool it does not know at all), or when a write or delete names
no path and a scoped rule could match it. With `otherwise` deny, a call that no rule matches is `would-deny` even when
Astera could not read it. The first time observe is turned on, Astera writes the starter rules: deny `git.remote.write`,
`github.pr.create` and `github.write`, deny `filesystem.write` and `filesystem.delete` outside the project, and
otherwise allow. Until then `policies show` shows them and nothing is written. The rule commands take a rule's id from
`policies show` and its place in the list counted from 0 (`--at`, `--to`); `rules-reset` puts the starter rules back and
keeps the mode, except that a damaged file is repaired to `compatibility`, the mode sessions were starting in while it
was damaged, so the repair never turns observing on or off by itself. Every change answers the mode and the rules as they
now are. An action Astera does not know is refused with 2 and the message lists them, so is a `rules-edit` that names
nothing to change (`error.details.reason` is `nothing-to-change`), a rule that is not there is a 4, and a damaged
`audit-policy.json` is a 6: `policies rules-reset` writes the starter rules over it, and a copy of the damaged file is
kept beside it. When that copy could not be kept, `rules-reset` is refused with 6 as well (`error.details.repair` names
the file) and leaves the file as it is.

`audit list` prints the records newest first, each with `decision` and `ruleId` (the rule that decided, left out when
`otherwise` did or none could), worked out from the rules in force when you ask: edit a rule and the past calls show
what it would have done. A record carries the Job, run and Task its session worked for when the call ran: a worker files
its calls under its Task, and the coordinator under the run, also after the attempt ends or the run finishes, until a
person prompts the session (types in its tab or chat, replies from Slack, or runs `astera sessions send` from a shell);
a task notification or what Astera types itself (a nudge, a roll's carry-on) does not end it, and the calls a person's
prompt leads to carry neither. In a chat an older Astera app writes to, which does not say which lines a person typed,
two minutes after the end stand in for that. A run counts as finished from when its outcome was settled, which a later
edit of a Task does not move; a run that finished before this version of Astera counts from when its Tasks last changed
before the update. The filters combine, and `--agent-profile <id|name>` takes an id or a name, on `audit list` and on
`audit summary` alike (an id of a profile deleted since still filters its records; a name that matches none is 4).
`--limit` is 200 by default and at most 2000. When it cuts the list, `truncated` is true and `next` holds the `--until`
and `--before-id` that ask for the next page, which `--human` prints under the table as `more:`, after the filters you
used, each value in single quotes unless it is plain letters, digits and `._:/@=+-` (not starting with `@` or `-`),
written for the shell you are in (PowerShell on Windows, a POSIX shell elsewhere and in Git Bash, which sets `MSYSTEM`,
or any shell named in `SHELL`), so the line can be pasted as it is. The parser takes a lone `-` as "read stdin" and a
value starting with `--` as the next flag, so no quoting can pass one as a filter value: the hint leaves that filter out
and says so above it. `audit summary` counts the same calls by decision, in all and per action, and `stoppedAtLimit` is
true when a day of the period stopped recording at the size limit, or was removed to stay under it, so it holds fewer
calls than were made; `droppedAtLimit` is true for the second.

**These commands are for a person.** From inside an agent session (`ASTERA_SESSION` is set) every change is refused
with 5, and so are both `audit` reads, whatever filter values they carry: the refusal comes first, before any
`--agent-profile` name is looked up, so a name that matches nothing is 5 there, not 4 (a mistake in the line itself,
such as an unknown flag, is still 2). The log of what agents did stays away from agents; `policies show` is not
refused. MCP clients, plugins, the SDK and a paired controller (`--runtime`) have no audit or policy commands.

```bash
astera policies set-mode --mode observe
astera audit list --decision would-deny --since 2026-10-23T00:00:00Z --human
astera policies rules-add --effect allow --action git.remote.write --at 0
```

```json
{"ok":true,"data":{"records":[{"id":"…","at":"2026-10-23T09:14:02.120Z","sessionId":"…","provider":"claude",
  "kind":"terminal","action":"git.remote.write","target":"git push","confidence":"high","status":"ok",
  "decision":"would-deny","ruleId":"starter-git-remote-write", …}],"truncated":true,
  "next":{"until":"2026-10-23T09:14:02.120Z","beforeId":"…"}}}
```

**`mcp serve` is for an MCP client to launch, not for a person to type**: its stdout carries the MCP
protocol. It connects to the Host of this profile, starting one when none answers, and serves
fifty-six tools that create, plan, run, observe, answer, stop and resume Jobs, read and use
sessions when Settings allows it, read pull requests, CI and issues on GitHub and, when Settings
allows it, act on them, read the job sources and make a Job from an item, list and call the tools plugins offer agents,
read the How It Works records of a project
and regenerate one, list the agent profiles, the model profiles and the agents and who may take which role, hand a Task to any eligible agent, read what it came to, ask for a revision, put it before a chosen reviewer and cancel it, open a Run the calling chat coordinates and answer its workers, ask the person and start its workers, and list the Runtimes this machine is paired with. What it may do is set by MCP access in
Settings (CLI tab). An Astera chat session starts it with its own session and token, and the four chat coordinator tools (`start_run`, `reply_to_worker`, `ask_person`, `start_worker`) work only for the chat that coordinates the Run. The ten Job tools that change something (`create_job`, `create_task`, `delegate_task`, `request_revision`, `request_review`, `cancel_task`, `run_job`, `stop_run`,
`resume_run`, `answer_question`) take an optional `requestId`, and so do `start_run`, `reply_to_worker`, `ask_person`, `start_worker`, `send_message`, `create_session`, the four
GitHub writes (`create_pr`, `retry_ci`, `create_job_from_issue`, `reconverge_run`), `create_job_from_source` and
`regenerate_work_record`. See [MCP](mcp.md).

**`mcp status` says whether `mcp serve` would work on this profile**, and starts no Host. It prints
`cliVersion`, `transport` (`stdio`), `host` (`running`, and for a running Host its `version`,
`protocol` and `mcp`: whether it serves MCP clients), `access` (MCP access from Settings: `off`,
`read` or `control`) and `tools` (how many tools `mcp serve` offers). It exits 0 when a Host runs and
serves MCP clients, 3 when no Host runs, and 9 when the Host is too old for MCP clients or a Host of
another protocol serves the profile; on 3 and 9 the same report is in `error.details`, and for a Host
of another protocol `hostProtocol`, `hostAddress` and `cliProtocol` beside it, as in `host status`. When `app-settings.json` cannot be read, `access` is `null`
and `warning` says why: the Host then fails every MCP call until the file is repaired.

```json
{"ok":true,"data":{"cliVersion":"1.4.1","transport":"stdio","host":{"running":true,"version":"1.4.1",
  "protocol":4,"mcp":true},"access":"control","tools":30}}
```

**`sessions` reaches the agent sessions the Host holds**: each tab in which Astera runs Claude Code
or Codex, and each chat session. A session's id is the one `ASTERA_SESSION` holds inside it, and
`sessions list` prints it beside `kind` (`terminal` or `chat`), `title`, `accountId`, `cwd`,
`alive` and `state`, and, when the Host knows them:

- `provider`, `claude` or `codex`, the session's account's agent. It is left out when the account is gone.
- `rolledFrom`, the id of the session this one replaced when its account was rolled over. Follow it to
  find the conversation that came before.
- `sandboxed: true` and `sandboxKind`, when the session runs in its agent CLI's own sandbox (its agent
  profile's sandbox switch, or a sandboxed session asked for it). `sandboxKind` is `sandbox`, the CLI's
  own sandbox, or `deny-only`: Claude Code on Windows without Codex's sandbox for its shell, so only its file tools are kept from the
  denied places and its shell is not restricted. Both are left out for a session outside the sandbox.
  `--human` prints them as a column before the title: `sandbox`, `deny-only`, or `-`.
- `agent`, `lifecycle` and `restartOf`, for an agent session started with `sessions create --agent` (below):
  its agent (`id` in the catalog, `instanceId` the `ext_` registration, and `name`), where its conversation is
  (`ready` takes a prompt; `running`, `awaitingApproval`, `canceling`, `closed`, `failed` and the rest do not),
  and the session it was restarted from. Such a row is a `chat` with no `accountId`. A terminal agent session,
  started with `sessions create --agent --kind terminal` (below), is a `terminal` with no `accountId` whose id is
  `agt_` and 12 hex, naming its `agent` the same way (its `adapter` is `pty`), with the `state` its agent reports
  itself. `--acp` lists only the agent sessions started with `--agent`, of both kinds.
- `skipsChecks: true`, for an agent session that runs without permission checks: a terminal agent session
  whose last start gave the agent its skip flag (a ticked "run without permission checks", or Astera's
  bypass mode when the session made no choice of its own), or a chat agent session whose permission
  requests Astera answers itself. It is left out otherwise, and for an agent's own mode (an OpenCode whose
  version could not be read starts in OpenCode's own mode). A chat with no choice of its own follows Astera's
  permission mode, and only `sessions list` settles it for that chat: the answer of `sessions create` or a
  resume leaves it out.
- `model`, for an OpenCode agent session started with `sessions create --model-profile` (below): the model
  profile it started on, as it was then (`profileId`, `name`, `modelProviderId`, `modelId`, `baseUrl` and the
  rest). `--human` prints `[<modelProviderId> · <modelId>]` after the title, and `sessions read --human` starts
  with a `model:` line naming it. It is left out for every other session.
- `sources`, where the Host reads each fact of the session: `status`, `prompt`, `usage` and
  `conversation`. Each is `hooks`, `statusline`, `rollout`, `transcript` or `chat`, or `none` when that
  agent and kind give the Host no way to read it. A fact with no source is reported unknown, never idle.
  A Codex terminal session's `prompt` is `osc7501`, what Codex says of itself in the terminal.
  An agent terminal session's `status` and `prompt` are `osc7501` or `plugin`, Antigravity's `usage` is
  `agent-statusline`, and its `conversation` is `store`: the Host reads it where the agent itself keeps it.
  A plugin's agent does not say where that is, so its `conversation` is `none`.

Ended sessions stay listed with `alive: false` until the Host stops. Plain shell tabs and run
configurations are not agent sessions, and are not listed.

**`state` says whether a session is `working`, `waiting` or `unknown`.** The Host reads it from the
hook event file that the session's own Claude Code hooks append to, `hook-events/<sessionId>.jsonl`
in the profile. The hooks run inside the agent, so the file keeps growing while the app is closed.
The Host only reads the file. The event that happened last decides. Each line carries the time its
hook started (`astera_at`), and the Host goes by that time rather than by where the line sits,
because two hooks can finish writing in either order (see below). A line with no time, written by an
older Astera, and two lines with the same time are taken in the order they were written.

| Latest event | `state` |
|---|---|
| a prompt went to the model (`UserPromptSubmit`) | `working` |
| a tool call started or returned (`PreToolUse`, `PostToolUse`) | `working` |
| Claude asked a question (`PreToolUse` of `AskUserQuestion`) | `waiting` |
| the turn ended (`Stop`), or an API error such as a usage limit ended it (`StopFailure`) | `waiting`: the session waits for its next prompt |
| a notification that this session is waiting on you: a permission prompt, an MCP server's question, or "waiting for your input" | `waiting` |
| any other notification: something finished, a background agent or a teammate asking for input or permission (these can arrive while the session's own turn runs), a type Astera does not know, or one with no type | `unknown` |

Everything else is `unknown`:

- **Chat sessions.** Their status is in the chat protocol, not in this field.
- **Ended sessions.**
- **Sessions with no event yet.** Claude Code writes no event when a session starts, and the app
  clears the folder each time it launches. A session reads `unknown` until its first event after that.
- **Sessions typed into since their last event.** After anything is typed into the session (by you
  in the tab, by the app, or by `sessions send`), the last event can no longer answer until the next
  one lands. This covers an answer to a permission prompt, an Esc that interrupts a turn (which fires
  no `Stop`), and a local command such as `/clear` or `/model`, which fires no event at all. A
  prompt you submit reads `unknown` for the moment it takes its `UserPromptSubmit` event to land
  (about a tenth of a second), then `working`. What the tab's terminal writes by itself does not
  count as typing: focus changes and its answers to the agent's own queries. Mouse clicks and wheel
  scrolls over a session that tracks the mouse do count, because a click can answer a dialog.
- **A last line that is not a whole event**, because it is still being written or is not JSON.

**A Codex terminal session** has no such file. Its `state` comes from what Codex says of itself in the
terminal (Codex 0.163 and later): `working` in a turn, and `waiting` at an approval or a question.
How its last turn ended comes from the file Codex writes the session to: `waiting` after a turn that
ended or was interrupted, and `unknown` after one that failed, which can leave a menu open. It is
`unknown` before its first turn too, and once something is typed after a turn ended. An older Codex
does not say, so its approval is read off the screen.

`waiting` means the last event left the session at a prompt, with nothing typed since. It does not
say what the prompt is. Read the screen before you answer it.

Where the hooks cannot see, `state` can lag or be wrong:

- **Sessions started before this version of Astera** have only the hooks they started with: no
  `UserPromptSubmit` and no `StopFailure`. Claude Code reads the hook settings Astera gives a session
  once, when the session starts, and does not watch that file afterwards, so restarting or updating
  Astera does not add hooks to a session that is already running. Such a session usually reads
  `unknown` while a turn runs, and a turn ended by an API error leaves its last tool event standing,
  `working`. Astera cannot tell these sessions apart from newer ones. Open a new session, or resume
  the old one in a new tab, to get the hooks.
- A permission dialog reads `working` for its first few seconds. Claude Code sends the permission
  notification only once the dialog has been up that long.
- A prompt queued while a turn is ending can read `waiting` for a moment, until its own
  `UserPromptSubmit` lands.
- `UserPromptSubmit` and `StopFailure` are written by two separate background processes, so their
  order in the file is not guaranteed: a turn that fails almost as soon as it is submitted can write
  its `StopFailure` first, and a prompt sent right after a failed turn can write its
  `UserPromptSubmit` before that turn's `StopFailure`. The time on each line puts them back in order.
  Two events that start within a few milliseconds of each other can still come out the wrong way
  round, and then the session reads as if the earlier one came last, until the next event or until
  you type. The times are trusted only within five seconds of each other: two lines further apart
  than that, as after the computer's clock is set back, are taken in the order they were written.
- Hooks of your own in the account's settings run alongside Astera's. One that blocks a prompt leaves
  `working` standing until you type, and a `Stop` hook that makes Claude carry on leaves `waiting`
  standing while it works.

**`sessions read` shows what the session's tab shows.** The Host keeps a terminal emulator for every
session that has seen all of its output at every size, and returns what that terminal displays:
`data.screen` is the visible rows, top first, with the empty rows below the last painted one left
off, and `data.scrollback` is up to `--lines` rows (default 200) from just above the screen, oldest
first. The terminal keeps 1,000 rows above the screen, so a larger `--lines` returns at most 1,000. A session that
ended reads as its last screen for 10 minutes after it ended. Each row is the text of its cells with trailing spaces trimmed; colours and other styling are
not included. `data.cols` and `data.rows` are the size it was rendered at. `data.screenWrapped` and
`data.scrollbackWrapped` hold one mark per row of `screen` and `scrollback`: `true` when that row
continues the one above it, because the terminal wrapped a line wider than the tab; join them to get
the line back. `--human` prints the scrollback and then the screen, one row per line.

```json
{"ok":true,"data":{"id":"…","kind":"terminal","alive":true,"cols":100,"rows":30,
  "screen":["D:\\repo>echo hi","hi","","D:\\repo>"],"scrollback":["Microsoft Windows [Version …]"],
  "screenWrapped":[false,false,false,false],"scrollbackWrapped":[false]}}
```

The Host keeps about 256,000 characters of each session's output while it runs, so scrollback goes
back only that far, and its oldest rows can be garbled where that window starts in the middle of a
sequence. Output from before the tab was last resized is shown at the current width. The Host drops
the output when a session ends, so an ended session reads as empty.

**A chat session reads as its conversation.** `data.kind` is `chat` and `data.turns` is the most
recent `--turns` turns (default 20, at most 200), oldest first. Each has `role` (`user` or
`assistant`), `text` (its text, paragraphs separated by a blank line, empty for a turn that only
ran tools) and `tools`, one line per tool call: the tool, what it acted on, and `(ok)` or
`(failed)` once its result is in. The Host reads the file the agent itself writes, the same file
Astera's conversation view reads: a Claude session's transcript in its account's folder, a Codex
session's rollout. So it works with Astera closed and still reads after the session has ended. A
session that has not finished its first turn has no file yet and reads `"turns": []`. `--lines`
belongs to terminal sessions and `--turns` to chat sessions; giving a session the other one is a 2.

```json
{"ok":true,"data":{"id":"…","kind":"chat","alive":true,
  "turns":[{"role":"user","text":"why does the build fail?","tools":[]},
           {"role":"assistant","text":"Fixed. The build passes.","tools":["shell_command npm run build (failed: exit 1)","apply_patch src/a.ts (ok)"]}],
  "pending":{"kind":"approval","summary":"Bash: npm test"}}}
```

**`data.pending` comes from whichever process is the session's writer** (chat sessions taken over).
The Host's own adapter answers it directly for a session it writes to, Astera closed included; Astera
answers it for a session it holds instead. `pending` is the card the session is waiting on (`kind` is
`approval` or `question`, and `summary` is one line about it), or `null` when there is none; it is left
out for a session Astera has not taken back yet after it starts, and for one neither side can say a
card of, in which case it reads the same as one with no card. `--human` prints each turn under its
role, the tools as `[tool]` lines, and the card last.

`sessions send` types `--text` into a terminal session and presses Enter once the session has shown
it and gone quiet (5 seconds at most), which is how the app delivers a scheduled message; `--no-enter` types the text and stops there. It answers
`{"id":…,"sent":true,"enter":true}` once the Enter has gone out, and `sent` means the Host handed the
text to the session. Two sends to one session are typed one after the other, never interleaved.
`--text -` reads the text from standard input and drops one trailing newline, so a heredoc is typed
once and Enter is pressed once. **It types into whatever the session is showing**: if the agent is
waiting at a permission prompt or a menu, the text and the Enter answer that prompt. Read the screen
first. Sent from inside an agent session, a send into a terminal session whose hook events say it is
at a permission prompt or a question is refused with 6 before anything is typed, so that an agent does
not answer one by accident; from a shell it goes through, because that is you answering. Like
`chats answer`'s check below, this reads the caller's environment and is not a boundary. A prompt that
opens after the text was typed and before its Enter gets no Enter, whoever sent the text: that is a 6 that
says the message was left there without Enter. It stands in the session's input, so do not send it again. A
session that has ended is a 6. With `--request-id`, a retried `sessions send` is replayed
rather than typed a second time. A send from a shell is a person's prompt: it ends what a finished run's
or an ended attempt's session still holds for `runs get`'s `tokens` and `audit list`'s records, and one
from inside an agent session does not. That too reads `ASTERA_SESSION` from the caller's environment, so
an agent that clears it reads as a person, as with every role check in this CLI.

**To a chat session, `sessions send` is one turn**, and it answers `{"id":…,"sent":true}`.
`--no-enter` belongs to terminal sessions and is a 2 here. Sends to one session go one at a time.

- **With Astera open and holding the session, the app delivers the turn**, the same way it delivers a
  scheduled message, so the conversation view shows it as usual. If the session is waiting on a card (an
  approval or a question), the send is a 6 whose message names the card. `sessions send` does not answer
  cards: open Astera and answer it there, or run `astera chats answer`. Nothing was sent then, so the
  same `--request-id` can be used again once the card is answered. For a few seconds after Astera starts,
  a session it has not taken back yet is a 6 too, with nothing sent; try again in a moment.
- **Otherwise the session's own writer delivers the turn**, whichever process that is (chat sessions
  taken over): the Host's own adapter once it holds one for that session, Astera closed or not yet taken
  back included. For a Claude session that is the same line the app would write. For a Codex session the
  Host sends only the text on the session's thread: no model, reasoning effort or plan mode, so whatever
  the thread currently has applies, not what is picked in Astera's composer. A session waiting on a card
  is refused the same way as with Astera open, naming the card: answer it with `astera chats answer`, or
  open Astera. A session the Host holds no adapter for still takes the turn as a blind write that queues
  behind any card in the agent and runs once the card is answered. When Astera opens again it rebuilds
  the session from the agent's output and transcript, and the turn is there. A Codex session that has not
  started its first thread yet cannot take a turn from the Host, and that is a 6 that says so; nothing was
  sent, so the same `--request-id` works once the thread exists.

**`sessions send --wait` waits for the turn the send starts to end**, after the send was accepted.
This is one turn of one session, not the end of a Job; for a Job use `runs wait`. The Host reads what
it already knows about the session and starts nothing new to find out:

- **A terminal session's turn ends when its hook events leave it `waiting`** with no prompt open: the
  `Stop` or `StopFailure` of the turn, or Claude Code's "waiting for your input". It is the same
  reading `state` gives in `sessions list` (above), with one more rule: an event whose time is from
  before the send belongs to the turn before, however late it was written, so it cannot end this wait.
- **A chat session's turn ends when its adapter goes back to idle after the turn was seen working.**
  The Host asks the adapter of whichever process writes to the session: its own when the Host is the
  writer, Astera's when Astera holds the session. An `idle` read before the turn was seen working is not
  the end, since an adapter that has not heard the turn yet reads `idle` too. A turn that ended in an
  error, such as a usage limit, has still ended, and `data.turn.error` says why.

`data.turn` says how it ended, and the exit code follows it:

```json
{"ok":true,"data":{"id":"…","sent":true,"enter":true,"turn":{"state":"ended"}}}
```

| `turn.state` | Exit | What happened |
|---|---|---|
| `ended` | 0 | the turn is over |
| `prompt` | 8 | a permission prompt or a question opened first, and the turn waits for someone to answer it |
| `timeout` | 7 | `--timeout-ms` (default one hour) passed with the turn still going; it goes on |
| `exited` | 1 | the session ended before its turn did |

**A prompt ends the wait because nothing moves until someone answers it.** For a chat session
`error.details.promptId` is the prompt's id, and `nextSteps` is the `chats answer` line for it. A
terminal prompt has no id to answer by: read the screen with `sessions read` and answer in the
session. `error.details.prompt.kind` is `approval` or `question` for a chat session, and `permission`
or `question` for a terminal one.

**A terminal session that is in a turn right now is refused with 6** ("the session is busy"), and
nothing is typed. Claude Code would queue the text behind the running turn, and that turn's own `Stop`
would end the wait for a turn that never ran. Wait for its turn to end, as `sessions list` shows it,
then send again. Without `--wait` a busy session still takes the text as before.

**Two sessions cannot be waited for, and are refused with 6 before anything is typed**: a Codex
terminal session, because `--wait` does not follow its turns, and a chat
session nothing holds right now (Astera starting and not yet holding it, with the Host holding no
adapter for it either). Send without `--wait` and read the session instead. `--wait` with
`--no-enter` is a 2, since no turn starts. A Host from before `--wait` types the text and answers at once without
waiting; that is a 9, because the two builds differ, and the text has been sent.

While it waits it says on stderr every 15 seconds that it is still waiting, as `runs wait` does, and
`--no-keepalive` turns that off. With `--request-id`, a retry after a lost answer is not typed a second
time: a recorded ending is replayed, and a recorded timeout waits again for the same turn, marked
`"observed": true`.

**`sessions create` starts an agent session**, with Astera open or closed, because the Host starts it.
`--account` and `--cwd` are required; a relative `--cwd` is taken from the directory you ran the
command from. It answers the new session as `sessions list` shows it, and its `id` is the one
`sessions read` and `sessions send` take.

```json
{"ok":true,"data":{"id":"…","kind":"terminal","title":"fix the build","accountId":"acc_1","cwd":"D:\\repo","alive":true,"state":"unknown",
  "provider":"claude","sources":{"status":"hooks","prompt":"hooks","usage":"statusline","conversation":"transcript"}}}
```

- **A terminal session (the default, `--kind terminal`)** is started the way the Host starts a worker:
  the account's agent CLI in a terminal, the folder trusted for it, Astera's hooks and status line, the
  environment the Host itself was started with less the Host's own variables, and permission prompts
  on or off as **Run agents without permission checks** in Astera's settings says at that moment. A
  damaged `app-settings.json` is refused with 6, because it may have said the prompts are on; open
  Astera to repair it.
- **A chat session (`--kind chat`)** is started the way the Host starts a chat session after a roll,
  with the same reading of the permission setting. The command answers once the session has finished
  starting, its first prompt included. `--unattended` says what happens to a permission prompt nobody
  answers: `hold` (the default) leaves it open until someone answers it in Astera or with `chats
  answer`, and `deny-after-60s` denies it after a minute. `--unattended` is a 2 on a terminal session.

`--title` names the tab (the folder's name by default). `--prompt` is the first thing the session is
asked, and `--prompt -` reads it from standard input. `--roll-accounts a,b` is the chain the session
rolls onto when it reaches a usage limit, with `--account` first unless you place it in the list
yourself; every account in it must be one vendor's, and a mix is a 2. The Host rolls the chain, Astera
open or closed.

**With Astera open, the session shows up as a tab**: Astera takes it back from the Host the moment it
starts, as it does a session the Host started for a worker. An Astera too old to hear that picks it up
the next time it starts.

**A worker session cannot create sessions**, which is a 5: a caller with an open Dispatch. A new
session runs on any account and in any folder, and it holds no Dispatch, so it would be a process
outside the worker's role. A coordinator, a plain session, a shell and Astera itself may create one.
`sessions send` stays open to every caller.

A folder that does not exist is a 2, an account that is not in `accounts list` a 4, and a Host started
without the agent CLI paths (it answers no `spawn` feature) a 6. Nothing is started in any of those
cases. With `--request-id`, a retried `sessions create` is answered from the receipt rather than
starting a second session; a refusal leaves no receipt.

**`sessions create --agent <ext_id>` starts a conversation with a registered ACP agent** (an `ext_` id
from `agents list`) instead of an account's agent CLI. The Host holds it, Astera open or closed, keeps a
journal of it, and answers once the agent is ready or has failed to start; the row is a `chat` naming
its `agent` and `lifecycle`.

```sh
astera sessions create --agent ext_0a1b2c3d --cwd . --prompt "explain the build"
astera sessions send --id acp_0123456789ab --text "now run the tests" --wait
astera sessions cancel --id acp_0123456789ab
astera sessions option --id acp_0123456789ab --config mode --value code
astera sessions stop --id acp_0123456789ab
astera sessions resume --id acp_0123456789ab
astera sessions resume --id acp_0123456789ab --checkpoint
```

- `--account`, `--agent-profile` and `--roll-accounts` are a 2 beside it, and so is an
  id that is not `ext_` and 8 hex. An agent nobody registered is a 4. `--title`, `--prompt` and
  `--unattended` work as they do for a chat session.
- **ACP is no sandbox**, so it is refused with 6 under Enforce (`ENFORCE_UNAVAILABLE: acp-agent`) and from
  inside a sandboxed session (`SANDBOX_UNAVAILABLE: acp-agent`).
- An agent that needs you to sign in is a 1 that says so: run its command in a terminal, sign in, then try
  again. Any other start that failed is a 1 too, and the session stays listed as `failed`. Either way the
  error's `details` holds the agent's name (`agent`) and its own `code`, such as `AUTH_REQUIRED`.
- It takes one prompt at a time: a `sessions send` while its `lifecycle` is not `ready` is a 6 naming the
  lifecycle, and nothing is sent or queued. Its permission prompts are approval cards in Astera, listed by
  `chats pending` and answered by `chats answer` (allow once, or deny).
- **`sessions cancel`** stops the turn that is running: `outcome` is `confirmed`, `unconfirmed` (the agent
  did not answer in time, so its process was ended) or `not-running`. **`sessions option`** sets one of the
  options the agent offers (a mode, a model) and answers them all as `configOptions`; an option or a value
  it does not offer is a 2 naming what it offers. **`sessions stop`** ends the session (`via` is
  `session/close` or `kill`) and keeps it listed as `closed`. A terminal or chat session on an account is a
  2 for all three, but for the turn of a Claude or Codex chat: `sessions cancel` stops it, by whoever holds the
  chat (`confirmed` or `not-running`), for a person and not for an agent.
- **`sessions resume`** brings back a session that lost its agent (`disconnected`, or `unknown` after a
  cancel that did not land): the agent is started again and asked for the same conversation, by
  `session/resume` or else `session/load`, and the row it answers is the same session, `ready`, in the
  folder it was started in. What a `session/load` replays is the history the record already holds: it is
  counted on the record's reconnect line, not kept again, and nothing in it is run or asked again. It
  resumes only what the session was started with: the same registered agent with the same command and
  args, this machine, and an agent that names the same name and version. Anything else is a 6 (`CONFLICT`)
  whose `details` holds its own `code`, `BINDING_MISMATCH`, and the `field` that differs (`instance`, `command`,
  `args`, `runtime`, `agent-name` or `agent-version`), and an agent that offers neither way back is a 6
  whose `details.code` is `UNSUPPORTED_CAPABILITY`. A refusal found before the agent is started changes nothing; a resume
  that fails once it was started leaves the session `unknown`. A session that is `ready` or running is
  a 6 naming its lifecycle.
- **`sessions resume --checkpoint`** does not resume: it closes the session (when it is not closed) and
  starts a new one with the same agent and folder, `restartOf` the old one, whose only prompt is a
  briefing made from the old one's record (what was asked, the files it edited, the folder's git state
  and its last turns). The interrupted prompt is not sent again on its own. It works from `failed` and
  `closed` too, answers the new session's row, and is refused as a start is (Enforce, a sandboxed
  session, an agent nobody registers now).
- **From inside an agent session, the agent sessions it started are its own**: it lists, reads, sends to,
  cancels, resumes and stops those, and any other agent session is a 5 naming its id.

**`sessions create --agent <ext_id> --kind terminal` opens the agent's own terminal program instead**, a
terminal agent session: the Host runs it in a pty, Astera open or closed, and answers its row once the
program runs. Google Antigravity, GitHub Copilot, Grok Build, Kimi Code, Qwen Code, Pi, DeepSeek Harness,
Hermes Agent and OpenCode open in a terminal; any other registration is a 2 naming them, with `code`
`UNSUPPORTED_AGENT`. Hermes Agent opens in its own TUI, which asks before dangerous commands only (a chat with
it asks before an edit too). Its shell is handed none of Astera's session, so a Hermes terminal is no Run's
coordinator (`agents eligible --role coordinator` says why); a Hermes chat can be one.
DeepSeek Harness opens in dsh-tui, and only where a person installed it beside the `dsh` they confirmed, else 1
with `code` `DSH_TUI_MISSING`. On Windows dsh-tui runs commands without asking, so it opens there only when
Astera's "Run agents without permission checks" is on, else 1 with `code` `DSH_TUI_ASKS_NEVER`.

```sh
astera sessions create --agent ext_0a1b2c3d --kind terminal --cwd . --title "build"
astera sessions read --id agt_0123456789ab
astera sessions send --id agt_0123456789ab --text "explain the build" --wait
astera sessions stop --id agt_0123456789ab
astera sessions resume --id agt_0123456789ab
```

- The row is a `terminal` with no `accountId`, its id `agt_` and 12 hex. Its `state` is the one its agent
  reports itself: Antigravity by OSC 7501 records and its statusLine file, OpenCode by Astera's status plugin, and
  every other one by OSC 7501 records.
  `sources` says where each comes from, and `none` when its start could not wire them (OpenCode run with
  a person's own config folder): such a session's state is `unknown`, and `sessions send --wait` to it is a
  6 before anything is typed.
- It starts without a prompt in this version, so `--prompt` beside it is a 2: start it, then type the first
  one with `sessions send`. `--unattended` is a 2 too, since it asks in its own screen, where a person
  answers it, unless Astera's "Run agents without permission checks" is on.
- **It is no sandbox**, so it is refused with 6 under Enforce (`ENFORCE_UNAVAILABLE: agent-terminal`) and
  from inside a sandboxed session (`SANDBOX_UNAVAILABLE: agent-terminal`). Its own `astera` calls are not
  sandboxed while it runs.
- `sessions read` and `sessions send` work on it as on any terminal session, from any session, except that
  an agent's send to it while it waits on a question or a permission prompt is a 6: a person answers it.
  `sessions cancel` and `sessions option` are a 2: they are for an agent session in a chat.
- **`sessions stop`** ends its program (`via` is `killed`) and keeps it listed, not alive, with its folder
  and the conversation it last reported; one that is not running is a 6.
  An Antigravity terminal that ended while waiting out its usage limit answers stopped (`via` is
  `wait-ended`) instead, and the wait ends. **`sessions resume`** starts it
  again in place on that conversation (with the agent's own flag for it), with the
  same id, folder and title. One that never reported a conversation is a 6 (start a new session), and so
  are one that runs and one whose registration is gone or no longer opens in a terminal. `--checkpoint`
  is a 2. From inside an agent session, only the session that started it stops or resumes it.

**`sessions create --agent <ext_id> --model-profile <id|name>` starts an OpenCode agent session on a model
profile**, in a chat or with `--kind terminal` in its own terminal: the model profile (an id or a name from
`model-profiles list`) names an Ollama model, and OpenCode starts on it rather than on its own settings. The
Host checks the profile's Ollama first (the model is there and takes tools), and the row names what it
started on in `model`.

```sh
astera sessions create --agent ext_0a1b2c3d --kind terminal --cwd . --model-profile "GPT OSS"
```

- Beside an account (no `--agent`) it is a 2, and so is a flag with no value.
- An unknown profile is a 4 (`MODEL_PROFILE_UNKNOWN`) and an archived one a 6 (`MODEL_PROFILE_ARCHIVED`). An
  agent that is not OpenCode is a 2 (`MODEL_PROFILE_UNSUPPORTED`, `reason` `agent`), and so is a start on a
  remote Runtime (`reason` `runtime`): a profile belongs to the computer whose Astera keeps it. An Ollama that
  does not pass the check is a 1 (`MODEL_PROFILE_CHECK_FAILED`, with a `reason` such as `unreachable`,
  `model-missing` or `no-tools`). From inside an agent session, a profile not allowed in collaboration is a 5
  (`MODEL_PROFILE_NOT_ALLOWED`). Each names its code in `error.details.code`, and its reason in
  `error.details.reason`.
- A refused start starts nothing, and never falls back to another model, another profile or OpenCode's own
  settings.
- **`sessions resume`** starts a session on its model profile again, in a chat (natively or with `--checkpoint`) and in
  a terminal. When the profile's model or address changed since the session started, or the profile was archived or
  deleted, nothing is started and it is a 6 (`MODEL_PROFILE_CHANGED`). Its `error.details.details` says what changed:
  `change` is `changed` with the model and address it was `from` and is now `to`, or `gone` with `from`, and
  `terminalKeepsLast` is true for an OpenCode 2.x terminal, which goes on with the conversation's last model whatever
  the profile says (pick another with `/models` there). Run it again with `--accept-model-change` to go on: on the
  profile as it is now, or for one that is gone on OpenCode's own settings, and the session keeps that from then on. An
  agent may not accept it for the person: `--accept-model-change` from inside an agent session is a 5.
- **A chat reopened on its model profile answers on the profile's model.** A chat that `sessions resume` reopens in
  place, and a new chat Astera opens on its conversation from History, is set to the profile's model once the
  conversation is open and before any prompt is sent to it, through the chat's `model` option as `sessions option` sets
  it (OpenCode 2.x otherwise goes on with the conversation's last model), and a model picked in the chat before is not
  kept. When OpenCode offers no model option, does not offer the profile's model or does not take it, no prompt is
  sent, the agent is closed, the session is left as it was, and it is a 1 (`MODEL_PROFILE_NOT_SELECTABLE`, `reason`
  `no-model-option`, `model-not-offered` or `refused`). A checkpoint restart, like a chat started afresh, begins on the
  profile's model already; a terminal goes on as above.

```sh
astera sessions resume --id agt_0123456789ab --accept-model-change
```

**Tasks, Jobs and reviewers run OpenCode on a model profile too.** `tasks add --external-agent <ext_id>` and `tasks
delegate --agent <ext_id>` take `--model-profile <id|name>` for an OpenCode agent, and `--reviewer-model-profile
<id|name>` for an OpenCode `--reviewer`; `jobs create --model-profile <id|name>` gives a Job a default, which a task
made for an OpenCode agent with no profile of its own takes when it is made. Each is stored as the profile's id.

```sh
astera tasks add --run <runId> --spec "fix the parser" --external-agent ext_0a1b2c3d --model-profile "GPT OSS"
```

- A profile is refused as `sessions create` refuses one: for any other worker or reviewer, accounts included (a 2,
  `MODEL_PROFILE_UNSUPPORTED`, `reason` `agent`), from a remote Runtime (`reason` `runtime`), when nobody made it (a 4,
  `MODEL_PROFILE_UNKNOWN`) or it is archived (a 6, `MODEL_PROFILE_ARCHIVED`), and from inside an agent session when it
  is not allowed in collaboration (a 5, `MODEL_PROFILE_NOT_ALLOWED`). A task that only takes its Job's profile is not
  asked that last question: the person picked it for the Job.
- **Each attempt reads the profile as it is when it starts**, checks its Ollama after the agent's version check, and
  records what it ran on in its dispatch's `modelBinding` (`dispatch-show`); the run's timeline names the model. An
  attempt after the profile changed runs on it as it is then. One whose profile is archived or gone by then, or whose
  Ollama does not answer, fails into a question with the code (`MODEL_PROFILE_ARCHIVED`, `MODEL_PROFILE_UNKNOWN`,
  `MODEL_PROFILE_CHECK_FAILED` and its reason), and never runs without it.
- The reviewer Settings choose reviews on the model profile picked for it under Settings › Reviewer when it is
  OpenCode; a task's own reviewer reviews on the one the task gave it. `tasks review --reviewer` keeps that profile when
  it names the same agent again, and drops it for another. A reviewer it names never takes Settings' profile, the same
  agent Settings choose included: with no profile of the task's it runs on OpenCode's own settings.

**A review says whether its reviewer ran a different model, and a task may require one.** Every review records, when
it starts, how the reviewer's model stands to the work's: `different-model`, `same-model` or `model-unknown`. A model is
an account's provider (`anthropic` for Claude Code, `openai` for Codex, with no model of its own recorded) or the model
profile an external agent runs on (its model provider and model id); an external agent on no model profile has an
unknown model. Two different providers are `different-model`; the same provider and model id are `same-model`; the same
provider where either names no model id (two accounts of one provider among them) is `model-unknown`. The profile and
its address never count: two profiles on the same Ollama model are the same model. `tasks result` shows it as
`observed.review.modelIndependence`, and `tasks review` as `independence.model`.

```sh
astera tasks add --run <runId> --spec "fix the parser" --account acc_c1 --review --require-different-model
```

- `--require-different-model` on `tasks add` and `tasks delegate` makes each review of the task require a different
  model (the task's `requireDifferentModel`); so does Settings › Reviewer's *Require a different model* box, for every
  review. Either is enough.
- When one is required, a reviewer on the same model, or one whose model is unknown, is refused when the review starts:
  an account before anything opens, an external agent once its model profile is read and before it is spawned. The
  reviewer never runs, and the task is blocked with a question giving the reason `the reviewer runs the same model as
  the work, or its model is unknown`. A task's own reviewer refused so can be replaced with `tasks review --reviewer`.
  An external agent's work that ran on no model profile has an unknown model, so no reviewer would do (account work has a
  known provider): its question says to run the work on a
  model profile, turn off the box or make the task again without the flag, or complete it by hand.
- A task's own account reviewer on another provider than the work never needs Settings read; Settings are read
  for the box when the reviewer's model is not known to differ from the work's, and Settings that cannot be read are a
  question saying so.
- A task added to a job's plan with `--require-different-model` keeps it in the copy every run of the job makes.
- Without either, every review runs as before; only the recorded `model` is new.

**An OpenCode session's usage is kept by model.** `sessions read` of an OpenCode chat or terminal carries
`modelUsage`: one entry per model it ran on (the fields of `runs get`'s `externalUsage`), with the answers that
reported and their tokens. Each answer counts under the model that gave it: under the session's model profile while
that is the profile's model, and on no profile (`billingKind` `unknown`) after another was picked. A chat's comes from
what OpenCode reported at the end of each turn; a terminal's is read from OpenCode's own conversation store, never
written, and an ended terminal keeps what was last read. A total counts every kind of token, cached reads and writes
included: the one OpenCode reported, else (an OpenCode 2.x store keeps none) the sum of the counts it kept. A terminal's
costs are OpenCode's own US-dollar figures (a cost of 0 is left out), and a chat's usage carries no cost: what OpenCode
reports of it is the session's running total, not a turn's. `modelUsage` is left out when nothing is known or the store
cannot be read; `sessions list` rows and any other agent's sessions carry none. Astera's status bar shows the model
OpenCode says the session runs on now (a chat's model setting, a terminal's last answer), with the profile's beside it
when the two differ (after `/models`, or another model picked in the chat's model menu), and the session's tokens. A
session whose usage is all local billing (an Ollama profile, and no other model answered) shows the model alone there:
its tokens stay in `sessions read` and `runs get`.

**`runs stop` is reversible, which is why it is not called cancel.** It closes the run's open worker
dispatches, stops the run's coordinator session when it has one, and pauses the run. A run that has
already finished (every task completed, or failed with no retries left) is refused with 6 and left
as it is: its coordinator and idle workers end on their own (see "A finished run does not keep its
sessions"), and `run-coordinator-stop --run <runId>` ends the coordinator now. The answer says
`stopped` (how many workers) and `coordinatorStopped`: `true` means the run's coordinator was asked to
stop, not that it has already exited. A coordinator that is still starting when the run is stopped is
not stopped: it attaches to the paused run once its start finishes and keeps running until the run is
stopped again. The run keeps naming that coordinator until its
session has really ended, and the stop is sent again until it has, as for a scheduled run's
coordinator. `runs resume` clears the pause, and for a Job with a coordinator account it starts a new
coordinator for the run once the old one is gone, which looks at what is done and carries on. A
resume sent while the old session is still ending waits up to 10 seconds for it to go; if it is still
there, the resume is a 6 (`the coordinator is still stopping; try again in a moment`) and changes
nothing, so run it again a moment later. It refuses while a dispatch is held open on purpose.

**`runs follow` prints a run's events as they happen**, and stops where `runs wait` stops. The events
are the ones the run's timeline shows in the Jobs view: the run and its tasks being created, workers,
reviewers and repair workers starting, their reports and status messages, questions opened and
answered, usage limits hit and resumed, and, with Job Continuity on, the rows of the run's journal: a
worker lost when the Host restarted, and each recovery decision. For a `--github-lifecycle` run they include its
GitHub steps: the pull request bound or opened, each push, CI starting, failing, rerun and passing, merge-ready, not
merge-ready (with the reason), and its issue changing. A task on another computer adds that computer's name to its
worker's line, and lines of its own: the connection to it lost and back, its commits fetched, and the task started over
elsewhere. It prints every event so far first, then each new one as it lands, each exactly once.

With `--human` each event is one line, the local time first:

```text
[14:21:02] worker started: tsk_1
[14:24:14] validation failed (tsk_1)
[14:25:03] repair worker started: tsk_1 (check-failure)
[14:27:55] worker lost: tsk_2
[14:31:40] worker done: tsk_1 (succeeded): the build passes
run run_9f8e completed, 1/1 tasks done
```

**In JSON the output is NDJSON: one envelope per line, never one document.** Each event is a line
`{"ok":true,"data":{"event":{…}}}` with the event's `at`, `kind`, `sourceId`, `taskId`, `taskTitle`,
`summary`, and for some kinds `messageType`, `outcome`, `provider`, `retry`, `review`, `repair`, `computer`, `commits`
or `moved`.
A message's body is not included; `tasks list` carries a task's result. The last line is the ending:
exactly the envelope `runs wait` prints, `{"ok":true,"data":{"state":"completed",…}}` for a run that
finished well, and otherwise its error envelope. Read the stream line by line, and tell the last line
by `data.state` or `ok: false` rather than by `data.event`. `--quiet` prints no events at all; the exit
code is the answer.

**The exit code is `runs wait`'s**: 0 when the run finished well, 8 when a question is open, the run is
paused, every worker waits for a usage limit to reset or a session waits on its own screen for a person, 10 when it
failed, 7 when `--timeout-ms`
(default one hour) passes first, and 4 for an unknown run. A follow stops at an open question for
the same reason a wait does: nothing moves until someone answers it. Answer it and follow again.

**Ctrl+C ends only the follow.** The run is not touched, and nothing is left behind on the Host. The
follow works through the Host with Astera open or closed, and needs one: with no Host it is a 3, since
the state file does not change while nobody writes it. Like a wait, it says on stderr every 15
seconds that it is still following, and `--no-keepalive` turns that off.

How it works: each call asks the Host for the run's events and holds for up to 20 seconds until there
are more than the follow has printed, or the run reaches an ending. The follow asks again at once, so
a new event is printed within a moment of being recorded. The journal's rows come from the Host,
which keeps the journal whether Astera is open or not.

**Every journal row records who acted.** With Job Continuity on, the run's
journal keeps each change with the one who made it: Astera, the CLI, an agent (a worker or a
coordinator, by its session) or the Host itself, such as when it places a worker or finds one lost
after a restart. Rows written by an Astera from before this record nobody. A shell or an agent that
sends Astera's or the Host's own caller id is still recorded as the CLI.

**`runs checks` shows each task's completion checks and what they came to.** It reads what the
checks already recorded and runs nothing, so it answers the same with Astera closed, and from the
state file with no Host at all. `data.tasks` has one row per task of the run, in the order they were
made, each with its `id`, `title` and `status`, and two parts:

- `validation`: `required` is whether the task names run configurations to pass (`tasks add
  --validate`), and `checks` is the last round, each check with `configId`, `name`, `status`
  (`passed`, `failed`, `timed-out`, or `not-run` when an earlier check failed), `exitCode`,
  `outputTail` (the end of its output), `startedAt`, `endedAt` and `unstable`. Each round replaces the
  one before it. A check whose run configuration names a test report says in `tests` how many `passed`, `failed` and were
  `skipped`, and one that failed lists its failed tests as `diagnostics` (the first 20, each with the start of what it
  failed with as `detail`). A plugin's check (`configId` `plugin:<id>`, `name` the plugin's) carries its `summary`,
  its findings as `diagnostics` (`file`, `line`, `message`, `severity`; the first 20, none once it passed),
  `diagnosticsTotal` when it gave more, a link as `externalUrl`, and the commit its result named as `revision`
  (with `revisionNotHead: true` when that was another commit than the task's, which makes the result unknown);
  its `status` can also be `error`, a check the plugin could not make, while the task waits on its
  question, and a check a person let the round go on without is `not-run` with `skipped: true`.
- `review`: `required` is whether a review was asked for (`tasks add --review`) or has run. `verdict`
  is `accepted` or `rejected`, from the last reviewer that gave one, or `null` before any did. Without
  `--convergence` on the Job the reviewer's own outcome is the verdict; with it, any finding the Job's
  policy counts as blocking rejects. `issues` are that review's findings, each with `blocking`.

Both parts carry `status`: `not-required`, `pending` (asked for, and no answer yet, or the last review
ended without a verdict), `running`, `passed` or `failed`. A check a person skipped counts as passed. A
plugin check that could not be made, or could not tell (`unknown: true`), leaves validation `pending` while the task waits on its question, and
`failed` once it does not (a person answered `mark-failed`, say). `failureSummary` says in one line what
failed, validation first: the failing checks with their exit codes and the last line of their output, a
plugin check's summary or why it could not run or could not tell, then the blocking findings or the reviewer's reason. It
is `null` when nothing failed.
`completionOverride` is there when a person marked the task done without its checks being met, with
their reason. An unknown run is a 4, a Job id included, with `astera runs list` as its step.
`--human` prints one line per task and the failure summary under a task that has one. Under it go a
failed plugin check's first 5 findings as `file:line message`, its link, a plugin check that could not
run as `<name> could not run: <reason>`, one that could not tell as `<name> could not tell: <reason>`, and one a
person skipped.

```json
{"ok":true,"data":{"runId":"run_9f8e","jobId":"job_4f2a","tasks":[{"id":"tsk_1","title":"Fix the build","status":"failed",
  "validation":{"required":true,"status":"failed","checks":[{"configId":"cfg_b","name":"build","status":"failed","exitCode":2,"outputTail":"…"}]},
  "review":{"required":false,"status":"not-required","verdict":null,"issues":[]},
  "failureSummary":"build failed (exit 2): error TS2322: Type 'string' is not assignable to type 'number'."}]}}
```

**`wait` has six endings**, and three of them are a person: the work finished well, the work failed,
a question is open, the run is paused, every worker is waiting for a usage limit to reset, or a session waits on its
own screen for a person. The exit code says which, and for the four that share 8, `error.details` does (see Exit
codes). The
default deadline is one hour; `--timeout-ms` changes it, and reaching it is exit 7 with the progress so far, not a failure
of the Job.

**A command can fail without telling you whether it landed**: exit 3 when the connection dropped
before the answer came back, exit 7 when the deadline passed with the Host still there. Both leave
the question open, because the Host commits before it answers.

**Every command already carries a request id**, minted per invocation whether or not you passed one,
and those two failures hand it back in `error.details` with the two commands to run:

```json
{"ok":false,"error":{"code":"TIMEOUT","message":"the Host did not answer ask within 31000ms; …",
  "details":{"requestId":"d3e3fe89-…",
             "queryCommand":"astera requests show --id d3e3fe89-…",
             "retryCommand":"astera ask --task-id tsk_1 --question 'shall I go on?' --request-id d3e3fe89-… --retry"},
  "nextSteps":["astera requests show --id d3e3fe89-…","astera host status"]}}
```

`queryCommand` asks what became of it; `retryCommand` is the line you ran with that id on it, for
after you know. **Follow `nextSteps` in the order it gives them**: after a 7 the receipt question
comes first, and after a 3 it comes behind `astera host start`, because with no Host reachable
`requests show` is a second 3.

**A command that read part of itself from standard input gets `retryNote` and no `retryCommand`.**
The payload was never on the command line, so a printed line would carry a bare `-` and send an empty
value; the note names the flags that read stdin and the id, and what to do is run the same command
again with that id and the same input. `queryCommand` is there either way.

**Both lines are POSIX shell syntax**: bash, zsh, and Git Bash on Windows, which is where `astera`
is usually run from. PowerShell reads the same quotes, apart from a value that contains a single
quote of its own. `cmd.exe` does not read single quotes at all, so a value with a space in it has to
be requoted there. Nothing in either line is ever left where a shell would expand it, so pasting one
cannot run anything but `astera`.

**`--request-id <id>` presents an id**, which is how a retry says that two calls are one request. Use
it with an id an error handed back, or choose one up front so a CI step is idempotent by
construction. A command that already took effect is not done twice: the Host replays the answer it
gave the first time, so a retrying script sees the run it created rather than a second one. A
replayed answer carries `"replayed": true` beside `"ok"` and exits with the original answer's code,
so a replayed 4 is still a 4.

**`"observed": true` is the other answer to an id you had already used, and it means something
else.** A command that commits and then waits, such as `ask` or `check --ack <id> --wait`, is not
replayed from the record: handing back a recorded timeout would answer out of an earlier call's
stopwatch and leave a retrying caller in a loop that cannot end. So the commit is not repeated, the
command runs again, and the body is what is true now. Read it as a first answer, because it is one.

**One id names one call.** Present the same id with a different command or different arguments and it
is refused with exit 2, naming the command the id was first used for, rather than being answered with
somebody else's result. Changing only `--timeout-ms` is the same call: more patience is not a
different question.

**`--retry` says the call resends one whose answer was lost**, and a change's `retryCommand` and `retryNote` carry it (a
read's do not: it changed nothing and left no receipt, so it is simply asked again). Receipts
live in the Host's memory, so after a Host restart the first attempt's receipt is gone: a retry then answers
`RUNTIME_OUTCOME_UNKNOWN` (exit 6) and runs nothing, rather than doing the command a second time. List what it changed
(`astera jobs list`, `astera runs get`); if it did not happen, send the command again without `--request-id`. `--retry`
needs `--request-id` beside it (exit 2 without), and a Host too old to tell a retry from a first attempt refuses it with
exit 9. The `RUNTIME_OUTCOME_UNKNOWN` answer keeps `requestId`, and `queryCommand` asks the Host about it.

**Against a Host too old to keep receipts, a `--request-id` you typed is refused with exit 9** rather
than run unprotected. The id minted for a command you did not key is dropped instead, and that
command runs exactly as it always did.

**That refusal is about a Host that answered and cannot help. Some answers never reach a Host at
all**, and they split in two.

`host start`, `host status`, `host stop`, `skills list`, `skills install`, `mcp serve` and `mcp status` do not go
through the Host's command layer, so a `--request-id` on one of them is **refused with exit 2** rather than
dropped. `host stop` and `skills install` are the ones that act, and a caller that keys them is owed
either the protection or the refusal. (`skills install` is safe to repeat anyway: a second run writes
nothing.)

The rest simply cannot act twice, so the id does nothing and nothing is refused over it: `version`
answers from the binary, because saying that the two builds differ is exactly what that command is
for; a read the state file can answer is answered from the file when no Host is running; a worker's
report that cannot be delivered is written to the queue; and `help`, `agent-context`, `browser
help` and `app help` only print what is already in this binary.

**`requests show` asks what became of an id, and its three answers all exit 0**, because not finding
a receipt is an answer rather than a failure. `completed` means this Host ran the request, and
`data.response` carries the envelope it answered with, status and all. `pending` means a Host is
running it right now: wait and ask again, and do not send the command again, because a second
attempt while the first is in flight is refused with 6. `absent` means this Host holds no receipt
for that id under your session.

**`absent` is not proof that nothing happened.** Receipts live in the Host's memory, so compare
`data.hostStartedAt` with when you sent the request: a Host that started later never saw it, and the
one that did is gone. The id may also have been sent under a different `ASTERA_SESSION`, or the
command may have changed nothing and so left nothing to record. `data.interpretation` is the
runtime's own sentence for whichever of the three came back, which is why it is worth reading rather
than deriving. Before retrying on an `absent`, look at the state instead: whether the run exists,
whether the question is answered. With no Host at all, `requests show` is exit 3 like any other
command that needs one, and for the same reason: there is no receipt to have.

Commands the in-app coordinator agent uses, such as `worker-start`, `send`, `check` and `ask`, are
not part of this surface and are not described here. `astera help` documents them. `jobs create`,
`tasks add`, `accounts list` and `run-configs list` are the public names of four of them
(`run-create --auto`, `task-create`, `accounts`, `run-configs`), and the old names keep working for
the agents that use them. `run-configs list` differs in one way: it names its Job, where `run-configs`
reads the latest run's.

`astera app js` and `astera app help` are session commands as well. An agent session uses them to
launch, drive and photograph the project's own app on a Windows desktop the person never sees, while
the person keeps their screen and pointer; `astera app help` documents them, and `astera agent-context`
lists them with `"public": false`. The Host answers `app js` whether or not Astera is open. It needs
**Agent app workspace** switched on in Settings and refuses, with the reason, on another platform or
where there is no interactive desktop (an SSH session, a service). A sandboxed session is refused with 5 and
`SANDBOX_UNAVAILABLE: outside-sandbox command app-js`, since `launch({ command })` starts a program as Astera, outside the
sandbox. The clipboard is shared with the
person.

## Output

**JSON is the default**, because the first reader of this command is usually a script.

```json
{ "ok": true, "data": { "jobs": [ … ] } }
{ "ok": false, "error": { "code": "NOT_FOUND", "message": "unknown job: job_x", "details": {},
                          "nextSteps": ["astera jobs list"] } }
```

`data` is always an object, never a bare array, so that a field can be added later without breaking
every reader. A list arrives under its own noun: `data.jobs`, `data.runs`, `data.tasks`,
`data.questions`, `data.projects`, `data.accounts`, `data.runConfigs`, `data.sessions`.

`error.code` is for branching and `error.message` is for a person. The codes are the closed set in
the exit code table below.

**`error.nextSteps` is what to run next.** It is always present and its entries are command lines,
not advice: `astera host start`, not "start the Host". It is empty when there is nothing general to
run, which is the honest answer for exit 1. That code means none of the other nine described the
failure, so nothing is known about the cause beyond the message.

It is also empty for a 6 that a damaged profile file caused. The app is the only program that
writes `accounts.json`, `app-settings.json` and `run-configs.json`, and it repairs them when it
starts. So when a command cannot read one, the step is to open Astera, and no command does that.
`error.details.repair` names the file. Branch on that field, not on the wording of the message.

A 6 from a Host that is on its way out is different again. A worker or coordinator start that
reaches a Host after it began to leave is refused before anything is started, and the Dispatch it
opened is rolled back. `error.details.retry` is `host-retiring`, and the step is the same command
again once a Host is up: `error.nextSteps` offers `astera host status`. One command is the exception.
A later `jobs run` whose coordinator was refused has already made its run, so the same command again
would make another. Its `error.details` carries `runId`, and its steps are `astera host status` and then
`astera run-start --run <runId>`. A leaving Host takes no new
connections, so a retry made while it is still on its way out ends with 3 rather than this 6 again.
Once it has gone, the same command with the same `--request-id` reaches the next Host, which answers
it fresh.

Any other 6 still offers `astera status`.

The steps depend on the command as well as the code, so a 4 from `jobs get` offers `astera jobs
list` and a 4 from `runs get` offers `astera runs list`. Where a step needs an id the error already
carries, that id is filled in: a `runs wait` that ends in failure offers
`astera tasks list --run run_9f8e --status failed`, ready to run.

A placeholder still in angle brackets is one you supply. Two lines can mean two different things.
Where the second needs a value the first produces, they are a sequence to run in order; where they
are alternatives, such as the 8 that offers both `questions answer` and `runs resume`,
`error.details` says which one applies.

```bash
astera jobs run --id job_typo || astera jobs list
# or take them from the envelope
astera jobs run --id job_typo | jq -r '.error.nextSteps[]'
```

**`--human`** prints aligned columns for reading, with the state first:

```text
RUNNING   job_4f2a  Refactor authentication      3/7
WAITING   job_91bc  Payment migration            1 question
COMPLETE  job_2d80  Rename the run config store  5/5
```

Never parse that. It has no contract, and columns will change.

Every failure this mode reaches is a sentence rather than an envelope, and the same steps follow it
under `try:`, one per line. They are printed once, here or in the envelope, never both. The one
exception is a bad `--json`/`--human`/`--quiet` combination, which is refused before the mode is
settled and so has no mode to honour.

```text
error: cannot reach the Host at \\.\pipe\astera-host-9f2a (unreachable)
try:
  astera host start
```

**`--quiet`** prints ids only, one per line, so a shell loop works without `jq`:

```bash
for job in $(astera jobs list --quiet); do astera jobs get --id "$job"; done
```

**A wait says on stderr that it is still waiting.** `jobs wait` and `runs wait` block for as long as
the work takes, which can be an hour, and a command that prints nothing for an hour looks exactly
like one talking to a Host that has stopped answering. So every 15 seconds a line goes to stderr:

```text
astera: waiting for runs wait, 45s so far; the Host answered 5s ago
```

The number at the end is not decoration. While it waits, the command asks the Host the same
heartbeat question the app asks it, and reports how long ago the Host last answered. A Host whose
event loop has stopped turning answers nothing, so that number grows, and past 15 seconds the line
says so plainly instead of reassuring you. A Host too old to know the heartbeat gets no question and
the line ends after `so far`.

`runs follow` prints the same lines while it follows, on stderr as well, so its event lines on stdout
stay one per event.

**Any other command says so too, once its answer is late.** `status`, `runs get`, `jobs list` and the
rest answer at once from a healthy Host, so they print nothing while that holds. When the Host is
busy or stuck, though, they can wait up to the client deadline of five and a half minutes, and a
silence that long looks frozen. So if no answer has come after 3 seconds, one line goes to stderr,
and then one every 15 seconds after it:

```text
astera: waiting for the Host to answer runs get, 3s so far; the Host is still working (it answered a ping 1s ago)
astera: waiting for the Host to answer status, 3s so far; the Host has not answered a ping for 3s
```

The command pings the Host a second before the first line, so even that line tells a Host that is
busy with the call from one that did not answer at all. A Host too old to know the heartbeat gets no
ping, and the line ends after `so far`. The lines stop the moment the answer or an error arrives, so
nothing is printed after the result.

`browser js` and `app js` never print this line. Their scripts may run for many seconds within their
own 60 second deadline, which is the script working rather than a slow Host, and the agents that
call them would only get their tool output filled with it.

**Nothing of this reaches stdout**, which carries one result and nothing else, so there is nothing to
filter out of a pipeline: `astera runs wait --id "$run" | jq .data` is unaffected, and neither are
the exit codes. `--no-keepalive` turns both kinds of line off for a caller that wants stderr empty; `2>/dev/null` does the same from the shell.
`--quiet` does not turn them off, because it decides what stdout carries and this is the other
channel.

**`--verbose` says on stderr how the command got its answer**: which Host address it reached and on
which profile, what the Host said in its handshake (its version, the protocol, its pid, when it
started and the features it announced), and how long each call to it took and with what status.
When no Host answers it says that too, and whether the state file answered instead. It is off unless
you give it. stdout is exactly the same with or without it, so it is safe on any line a script
parses. Like the mode flags above it can come before the command, as in `astera --verbose runs wait
--id "$run"`, or after it.

```text
astera: verbose: Host address \\.\pipe\astera-host-9f2a (profile C:\Users\me\AppData\Roaming\astera)
astera: verbose: handshake in 4ms: Host 1.4.0, protocol 4, pid 18244, started 2026-09-26T01:02:03.000Z, features orch, ping, requests
astera: verbose: call jobs-list took 11ms: status 200
```

## Exit codes

| Code | Meaning |
|---|---|
| 0 | Success |
| 1 | A failure none of the codes below describes, an error astera did not expect included: `FAILED` in the mode asked for, and `--verbose` puts where on stderr |
| 2 | Invalid arguments: the parser refused, or the command rejected them |
| 3 | The Host could not be reached, and the state file could not answer this command |
| 4 | No such id |
| 5 | Refused for this caller |
| 6 | Refused because of current state, such as a Job that is already running |
| 7 | A deadline elapsed, or the Host is running and not answering |
| 8 | A `wait` stopped before the work ended: a question is open, the run is paused, every worker is waiting for a usage limit to reset, or a session waits on its own screen for a person (`blocked`); or `sessions send --wait` stopped at a permission prompt or a question |
| 9 | The command exists here but not in the running build |
| 10 | A `wait` ended with the Job or run in failure |

A command sent to a paired Runtime (`--runtime`) can also end with one of the remote codes in `error.code`, each
with the exit of its nearest code above: `RUNTIME_NOT_FOUND` 4, `RUNTIME_OFFLINE` 3, `RUNTIME_DISCONNECTED` 6,
`RUNTIME_AUTH_FAILED` 5, `RUNTIME_IDENTITY_CHANGED` 5, `RUNTIME_PROTOCOL_MISMATCH` 9,
`RUNTIME_PROJECT_NOT_FOUND` 4, `RUNTIME_ACCOUNT_NOT_FOUND` 4, `RUNTIME_CAPABILITY_MISSING` 9, `RUNTIME_BUSY` 6,
`RUNTIME_PERMISSION_DENIED` 5, `RUNTIME_OUTCOME_UNKNOWN` 6, `REMOTE_TIMEOUT` 7, `REMOTE_OPERATION_CONFLICT` 6 and
`REMOTE_REPLY_TOO_LARGE` 1 ([remote-runtime.md](remote-runtime.md#error-codes) says what each means). A Runtime
this computer disconnected from on purpose is not an offline one: it answers 6, so a script that waits out a 3 does
not wait on it.

`tasks add`, `jobs run` and `run-start` refuse a check list naming `plugin:<id>` whose plugin is not installed, does
not offer completion checks, or is disabled, with `PLUGIN_CAPABILITY_MISSING` in `error.code`, exit 6, the message
saying which; `astera plugins list` shows each plugin's capabilities and whether it runs.

**3 and 4 are different questions.** 3 means nothing answered; 4 means something answered and does
not know that id. Do not retry a 4.

**3 and 7 are the two that mean "I do not know".** Every other code is a decision about a command
that ran; these two say only that no answer came back, and the Host commits before it answers. Do not
read either as "it failed, run it again"; `error.details` carries the request id and the command
that says what became of it.

**8 and 10 are the two that matter in CI.** A pipeline needs to tell "it finished badly" from "it is
waiting for a person", and both are legitimate non-zero endings of a wait.

**`sessions send --wait` uses the same codes.** 0 is a turn that ended, 8 a turn that stopped at a
prompt someone must answer (`error.details.promptId` is set for a chat prompt), 7 a deadline that
passed with the turn still going, and 1 a session that ended mid-turn.

**An 8 has four causes, and `error.details` says which.** A question is open when
`error.details.questionId` is set. The run is paused when `error.details.state` is `paused`. A session of the run waits
on its own screen for a person when `error.details.state` is `blocked`, once the screen has stayed a few seconds:
`error.details.blocked` lists them as `runs get` does, each with the `sessionId` to answer it on, the message is the
sentence for the first one's reason, and its `nextSteps` are `astera runs get --id <runId>` and
`astera runs wait --id <runId>`. An open question and a pause come before it. The fourth
needs nobody: `error.details.state` is `limited` when every open worker Dispatch of the run is waiting
for a usage limit to reset, and, if the run has a coordinator, its own stop counts too, as long as its
reset is known and not more than ten minutes stale. `error.details.resetsAt` names the earliest of
these resets. `limited` means nothing in the run moves on its own before that time, not that nothing
can: a person can still start a ready task by hand, the same way a person answers a `waiting` run's
question or resumes a `paused` one. The agents resume themselves at the reset, so waiting again after
it can still end `completed`; this ending only lets a script stop holding on. Its `nextSteps` are
`astera runs wait --id <runId>` and `astera runs get --id <runId>`, not `questions answer` or `runs
resume`. A run ends `limited` only when no task of it is ready to start and none is being validated or
reviewed, since either could still move before the reset, except in a run its coordinator drives: there
only the coordinator places a task, so a ready one does not keep `limited` from firing while that
coordinator waits for its own reset. And only a run still in progress can end `limited`: once every
task of it has finished, the wait ends `completed` or `failed`, even if its coordinator then waits for a
reset, and `jobs run` starts the next run.

**9 means two different builds.** The command on your `PATH` and the running Host came from
different versions of Astera. Report it rather than working around it.

The Host's address includes its protocol version, so an `astera` of another protocol does not reach
the running Host at all. When it finds nobody at its own address, it checks whether a Host of any
other protocol serves the same profile before it says there is no Host or answers from the state
file. If one does, the answer is 9 rather than 3, the file is not read (that Host is writing it), and
`error.details` carries `hostProtocol`, `hostAddress` and `cliProtocol`. `astera host status` answers
9 in the same situation, and `astera host start` refuses with 9 instead of starting a second Host on
the profile. The `nextSteps` of every command that answers 9 this way is only `astera version`,
because `host start` would get the same answer while that Host runs.

`astera version` never fails. It answers 0 with whatever it knows, so it can be used to check
whether the two halves agree.

## Use in CI

Start a Job and wait for it:

```bash
set -e

run=$(astera jobs run --id job_123 | jq -r '.data.id')
astera runs wait --id "$run" --timeout-ms 3600000
```

Branch on how the wait ended:

```bash
astera runs wait --id "$run"
case $? in
  0)  echo "done" ;;
  8)  echo "a question, a pause, or a usage limit"; astera questions list --status open ;;
  10) echo "the run failed"; astera tasks list --run "$run" --status failed ;;
  7)  echo "still going when the deadline passed" ;;
  *)  echo "could not wait"; exit 1 ;;
esac
```

Make a step safe to re-run, by giving the call an id the pipeline can reproduce:

```bash
run=$(astera jobs run --id job_123 --request-id "$CI_JOB_ID-start" | jq -r '.data.id')
```

Re-running that step answers with the same run rather than starting a second one. If the step dies
before it reads the reply, `astera requests show --id "$CI_JOB_ID-start"` says whether it landed.

Plan a Job from a pipeline, then run it:

```bash
account=$(astera accounts list --agent claude | jq -r '.data.accounts[0].id')
job=$(astera jobs create --objective "nightly dependency bump" --request-id "$CI_JOB_ID-plan" | jq -r '.data.id')
build=$(astera tasks add --job "$job" --spec "update the lockfile" --account "$account" | jq -r '.data.id')
astera tasks add --job "$job" --spec "run the tests" --account "$account" --deps "[\"$build\"]"
run=$(astera jobs run --id "$job" | jq -r '.data.id')
```

Answer a question from a pipeline:

```bash
q=$(astera questions list --status open --quiet | head -n 1)
astera questions answer --id "$q" --answer "use the existing migration"
```

Find the Job for the repository the pipeline checked out:

```bash
project=$(astera projects find --path "$PWD" | jq -r '.data.id')
astera jobs list | jq --arg p "$project" '.data.jobs[] | select(.projectId == $p)'
```

## Security

The boundary is your machine and your operating system account.

- The Host listens on a local named pipe on Windows and a unix socket elsewhere. Nothing is exposed
  on the network.
- The address is derived from the profile folder, so each profile has its own Host and two profiles
  on one machine never meet.
- On macOS and Linux the socket sits in a directory created with mode 0700 before the socket is
  bound, so it is never briefly reachable by another account. The Host refuses to serve from that
  directory unless it is this user's alone, and the app and `astera` refuse to connect to a socket
  there unless it is, so a directory another account made first is read as no Host, on both sides.
- On Windows a named pipe's default security descriptor does grant read access to other local
  accounts. Measured, it cannot be narrowed from Node. Read access alone cannot complete the
  handshake, and the Host sends only to peers that completed it, so another account on the machine
  hears nothing. This is the one place the boundary rests on the protocol rather than on file
  permissions.
- The Host proves it is yours before the app or `astera` sends it anything. The address can be
  worked out from the profile path, and on Windows another account can create the pipe before your
  Host does. So the Host keeps a random key in `host/host.key` inside the profile folder, which only
  your account can read, and answers each connection's one-time challenge with a proof made from
  it. The key itself never crosses the pipe. Something at the address that cannot answer is not
  talked to: the app shows why on the Settings Info tab and runs its sessions itself, and `astera`
  ends with `PERMISSION_DENIED` (exit 5).
- The app proves it is the app. Only the app's own connection may have the Host start a program, list,
  read back, type into, resize, pause or end a terminal or a chat process directly, is asked to do what
  only the app can, and counts as you in a Job's records. So the app keeps a second random key,
  `host/app.key`, beside the Host key, and answers a challenge the Host makes for each of its
  connections with a proof made from it, once. Until that proof holds, and after a wrong one, the
  Host serves the connection as a CLI and keeps it open, and both sides write why in their logs. What
  only the app reads (terminal output, and the Host's pushes of state, rolls and worktrees) is sent to the
  proven app alone. A sandboxed session may not read `app.key`; it may read `host.key`, which the `astera` inside it
  checks the Host's proof with. `astera sessions` reads and types through the commands instead,
  under their own rules.
- There is no bearer token and no connection file. What used to be a bearer token on a loopback
  HTTP port was removed with the server it protected. The Host key above is not a token: nothing
  presents it, and a process that can read it is already running as you.
- Public replies are shaped by an allowlist of fields. Account configuration directories, session
  credentials and provider tokens are not part of any reply, in either output mode.
- Every agent session Astera starts can reach this command, and through it can start worker sessions
  under any account the app holds. That is what orchestration is, and it is not something you switch
  on: an agent you run is an agent that can spend your accounts.
- Any process running as you, including every agent session Astera starts, can see what every
  terminal session's screen shows and read every chat session's conversation, and type into every
  session, with `astera sessions`. A worker can type into its coordinator
  and into any other session. That is the chosen model, and the boundary is the same as for the rest
  of this command: your operating system account.
- **A worker the Host starts inherits the Host's environment**, and the Host's environment is that of
  whatever started it: Astera, or the shell that ran `astera host start`. A Host started from a shell,
  a CI job for example, therefore hands that shell's variables, secrets included, to every agent it
  starts, exactly as Astera does when you start Astera from that shell. Start the Host from an
  environment that holds only what the agents may see. What is removed is a fixed list:
  - When the Host starts: every variable whose name begins with `ASTERA_SESSION`, `ASTERA_CLI`,
    `ASTERA_SKILLS`, `ASTERA_GATEWAY_` or `ASTERA_LOOPBACK`; the variables a Claude
    Code session sets about itself (`CLAUDECODE`, `CLAUDE_CODE_ENTRYPOINT`, `CLAUDE_CODE_SESSION_ID`,
    `CLAUDE_CODE_CHILD_SESSION`,
    `CLAUDE_CODE_SESSION_ATTENDED`, `CLAUDE_CODE_BRIDGE_SESSION_ID`, `CLAUDE_CODE_MESSAGING_SOCKET`,
    `CLAUDE_CODE_MESSAGING_TOKEN`, `CLAUDE_PID`, `CLAUDE_EFFORT`); and `ELECTRON_RUN_AS_NODE` and every
    `ASTERA_HOST_` variable, which the Host's start then sets for itself.
  - When the Host starts a worker: `ELECTRON_RUN_AS_NODE` and every `ASTERA_HOST_` variable again, so
    the Host's own settings never reach an agent. Then the same steps as for a worker Astera starts:
    the Claude Code list above is cleared once more, the Astera variables a session is given
    (`ASTERA_STATUSLINE_OUT`, `ASTERA_STATUSLINE_ORIGINAL`, `ASTERA_HOOK_OUT`, `ASTERA_CLI`,
    `ASTERA_PROFILE_DIR`, `ASTERA_SKILLS`, `ASTERA_SESSION`, `ASTERA_GATEWAY_TOKEN`, `ASTERA_GATEWAY_GRANT`,
    `ASTERA_LOOPBACK`) are cleared and set afresh, and
    `CLAUDE_CONFIG_DIR` or `CODEX_HOME` is set to the account's folder, or removed for the default
    account.

  Everything else passes through as it is, including `PATH` (with the `astera` folder put in front),
  `ASTERA_HOST`, `ASTERA_PROFILE` and settings such as `CLAUDE_CODE_USE_BEDROCK` or
  `CLAUDE_CODE_OAUTH_TOKEN`.

Anyone who can already run programs as you can run `astera`. Treat it with the same care as your
shell.

## Troubleshooting

**`astera: command not found`**
The install folder is not on your `PATH`, or this shell was opened before you added it. Re-check
**Settings → CLI**, run the line it shows, and open a new shell.

**"Cannot find module" from `astera` in cmd or PowerShell on Windows**
cmd.exe reads `astera.cmd` in the console's code page, so a folder name with characters outside ASCII
comes back garbled. Inside `%LOCALAPPDATA%`, `%APPDATA%` or your user folder the script names the
folder by that variable. Anywhere else, **Install** makes the directory junction
`%LOCALAPPDATA%\astera\app`, pointing at the Astera folder, and the script goes through it; installing
again, or starting Astera once, repairs it. You still see this error only when the junction could not
be made: the drive does not support junctions (a network drive, a FAT volume), a real folder already
sits at `%LOCALAPPDATA%\astera\app` (Astera never touches it), or the part below the Astera folder has
such characters too. The settings panel then says why under the install button. Clear the cause, or
reinstall Astera into a folder with an ASCII name or into its default folder. `astera` from Git Bash
works either way.

**Exit 3, "cannot reach the Host"**
No Host is running and the command needs one. Run `astera host start`. If it does not come up,
`astera host status` names the profile it looked in, and the Host's log is at
`<profile>/host/host.log`.

**Exit 3 on a read command**
The state file could not be read either, which usually means this profile has never run a Job.
`astera host status` prints the profile path it is using.

**Commands reach the wrong Astera, or `running: false` about a Host you can see**
You have both an installed build and a development build, or a hand-set `ASTERA_PROFILE_DIR` whose
letter case differs from the running Host's. `astera host status` prints the profile it resolved;
compare it with the one the Host is on. Inside a session the app sets `ASTERA_PROFILE_DIR` itself, so
a session's `astera` always reaches the app that started it. From a plain shell, `ASTERA_PROFILE=dev`
selects the development profile.

**An agent session does not know about `astera`, or about a feature you switched on**
Its account may not have the skill yet. An account added in the app gets no skills until Astera
restarts. Run `astera skills list` to see what each account has and `astera skills install` to put
in what the settings enable, then open a new session: a session reads its skills when it starts.

**Exit 6 from `astera host stop`**
The Host still holds sessions or running runs. The message says how many, and so do
`error.details.sessions` and `error.details.runs`. Stop the work first.

**Exit 7**
Either a wait reached its deadline, which is not a failure of the Job, or the Host is running and
not answering. `astera host status` tells the two apart: it answers in the first case and does not
in the second.

**Exit 9**
The `astera` on your `PATH` and the running Host came from different builds. Quit Astera, run
`astera host stop`, and start the version you meant to use. When `error.details.hostProtocol` is
there, the other Host speaks a different protocol and this `astera` cannot reach it, so its
`host stop` finds nothing: stop that Host with the build that started it (quitting that Astera, or
its own `astera host stop`), then run `astera host start` with the build you mean to use. After an
update that build is gone, and the other Host is the older one: `astera host start --replace` asks it
to leave and starts this build's Host, and the sessions the older Host holds end with it. It is left
out of `error.nextSteps` on purpose, so that an agent working down that list never ends your sessions
for you.

**A worker reported while nothing was running**
Reports a worker could not deliver are written into the profile's queue and applied when the
orchestrator is next available. The command says where it wrote the file and exits 0, because there
is nothing for the worker to do about it.
A Host that announces `dispatch` applies them itself when it next starts, with Astera open or
closed; with an older Host, Astera applies them when it next opens. One exception: the first time
Astera opens on a profile that used the old orchestration switch, it leaves the queue alone, and so
does the Host. Those reports are applied the next time the Host starts.

## See also

- [Job lifecycle](jobs.md) for what a Job does once it starts.
- [The SDK](sdk.md) for applications that drive the Host from TypeScript.
- `astera help` for the full orchestration reference, including the commands agents use.
