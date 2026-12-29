# What has been checked of remote work

Astera's remote work was built against 48 promises. This page says what holds each of them. The table is read by
`scripts/remote-checks.test.mjs`, which fails when a test, a file or a check named here is no longer there.

The short names are checks that run in CI before every merge (on macOS, only in a CI run asked to with `mac_app`), on computers of
their own:

- **A**: the app itself, started and driven as a person does (`scripts/app-check/flow.mjs`), on Linux, Windows and macOS.
  Between the app and the remote is a link that can go silent, as a network does, without either end being told.
- **W**: this repository's command line on a real Windows, with a real Ubuntu over SSH (`scripts/release-check/windows.mjs`).
- **L**, **M**, **N**: the Host package on Ubuntu 22.04 and 24.04 with systemd: its service, a change of version, and the
  records of the last release (`scripts/release-check/service.mjs`).

In all of them an agent that stands in for Claude does the Jobs' work.

| ID | What must hold | State | Held by |
|---|---|---|---|
| RW-01 | A project of this computer works as before, with remotes paired | held | A10<br>M1<br>`src/main/remote/orchRouter.test.ts` "sends a call with no runtime, or 'local', to the local handlers exactly as given" |
| RW-02 | An Ubuntu without a desktop runs the Host | held | L1, L2<br>job `verify` |
| RW-03 | The tarball runs without root | held | L11<br>`scripts/host-package-smoke.sh` |
| RW-04 | A package whose checksum is wrong is not installed | held | job `verify`<br>`scripts/release-check/page.test.mjs` "each block begins with the checksum of the very file it installs, and every line but the last waits for it"<br>`scripts/release-assets.test.mjs` "names a line SHA256SUMS lacks, and a file that is not the one it lists" |
| RW-05 | Another processor architecture is told so | held | job `not-x64` |
| RW-06 | A server seen for the first time shows its key before anything is paired | held | A1, W1<br>`src/cli/sshRuntime.e2e.test.ts` "an unknown host key is refused with its fingerprint, then confirmed and paired" |
| RW-07 | A server whose key changed is refused | held | W7<br>`src/cli/sshRuntime.e2e.test.ts` "a changed host key is refused" |
| RW-08 | A login that fails says why, and shows no secret | held | `src/cli/runtimesSsh.test.ts` "a login that fails shows no secret that ssh printed, in no part of the answer"<br>`src/core/remote/sshTransport.test.ts` "an ssh that could not sign in ends with that reason"<br>`src/host/remote.e2e.test.ts` "never writes the pairing code or the token to a log" |
| RW-09 | A remote of another protocol is refused, and which side to update is said | held | `src/core/remote/link.test.ts` "refuses a Runtime of another remote protocol before any call, naming both"<br>`src/cli/runtimesSsh.test.ts` "another CLI protocol there is refused with the side to update" |
| RW-10 | A remote set up again at the same address is not taken for the old one | held | `src/core/remote/link.test.ts` "a hello naming another runtime id is RUNTIME_IDENTITY_CHANGED and is not retried"<br>`src/cli/runtimes.test.ts` "add refuses a Runtime that says the id of another one paired here, stores nothing, and --replace takes it"<br>By hand, 2026-12-27: a remote whose profile was made anew at the same address was sent nothing, and the app said that another computer answers there |
| RW-11 | Two remotes with a project at the same path stay apart | held | A9<br>`src/core/panes/place.test.ts` "the same path on another project or Runtime is another tab" |
| RW-12 | Files are read, written, renamed and deleted on the remote’s own disk | held | W2, A2 |
| RW-13 | A file changed by somebody else meanwhile is not overwritten unasked | held | W2<br>`src/core/files/remoteFiles.test.ts` "refuses when the file changed between the check and the rename" |
| RW-14 | More changes than the system can tell of are read again | held | `src/host/lsp/rootWatch.test.ts` "more changes than Linux can hold are noticed, and the folder made meanwhile is heard once it is watched anew"<br>`src/core/files/watchTurn.test.ts` "an event that names nothing is a loss"<br>`src/host/lsp/rootFollower.test.ts` "a root stays watched from the look anew until its servers are there again"<br>`src/host/lsp/manager.test.ts` "starts every running server of a root again with its open files, and leaves another root alone"<br>`src/core/files/remoteWatch.test.ts` "answers at once with a folder whose stamp differs and a file whose revision differs" |
| RW-15 | Text typed while the link is down is never shown as saved | held | A7<br>`src/renderer/src/lib/serverFile.test.ts` "only a write the server answered marks the buffer saved"<br>`src/renderer/src/lib/serverFileFlow.test.ts` "is saved once the file is read again and holds that text" |
| RW-16 | Nothing outside the project is read or written | held | W2<br>`src/core/files/remoteFiles.test.ts` "makes no folder, and refuses a parent that leads out of the root" |
| RW-17 | A folder swapped for a link while a file is written does not lead outside | held in part | `src/core/files/remoteFileOps.test.ts` "after the last look: ${c.name} is done in the folder that was looked at"<br>`src/core/files/remoteFileOps.test.ts` "before the last look: ${c.name} is refused and writes nothing anywhere"<br>`src/core/files/heldParent.test.ts` "swapped after the look, the act is in the folder that was looked at"<br>Not built: on a remote that is macOS or Windows the folder is looked at again right before the write, and a swap in the moment between the two is not stopped |
| RW-18 | A large binary file is opened by its head alone | held | `src/core/files/remoteFiles.test.ts` "opens a 512 MiB file by its head alone: a binary one sends nothing, a text one its first MiB" |
| RW-19 | Git stages, commits and compares in the remote’s repository | held | W3 |
| RW-20 | Language servers and tests run on the remote, and name files by the project | held | `src/main/remote/serverTools.e2e.test.ts` "Astera’s own TypeScript server finds the error of a file there, and says so by the project and the path"<br>`src/main/remote/serverTools.e2e.test.ts` "a run of vitest there gives its tests one by one, with the line of the one that failed"<br>`src/host/lsp/serverCommands.test.ts` "answers the problems of the projects the controller has files open in, mapped back to relative paths" |
| RW-21 | A terminal keeps its size and its wide characters | held | A3<br>`src/host/remote.pty.e2e.test.ts` "Hangul, Hanja and emoji printed before, during and after a drop stand in the cells they would have had"<br>`src/host/remote.pty.e2e.test.ts` "a resize while disconnected keeps the width of rows painted before it" |
| RW-22 | A terminal goes on after the link was lost | held | A8<br>`src/host/remote.pty.e2e.test.ts` "an alternate-screen program painted while disconnected"<br>`src/main/remote/remoteSessions.e2e.test.ts` "a dropped and restored connection is said to the tab, and carries on with each output once" |
| RW-23 | What a remote’s terminal prints does nothing to this computer | held | A3<br>`src/renderer/src/terminalLinks.test.ts` |
| RW-24 | Agents work on the remote, and what they did is there | held | W4, A7<br>By hand, 2026-12-27: a real Claude changed a file on the remote, ran its tests and committed<br>By hand, 2026-12-28: a real Codex did the same as a worker of a Job, reviewed what a Claude had made, asked a question and had its answer, waited for a permission and had it, and went on after the remote’s Astera was killed |
| RW-25 | An agent that is only on this computer is not offered as the remote’s | held | `src/host/spawner.test.ts` "an agent that is not on this computer starts nothing, for a session, a worker and a roll"<br>`src/host/sessionCreate.test.ts` "a chat session whose agent is not on this computer is refused before anything starts"<br>`src/renderer/src/lib/orchDoor.test.ts` "the remote door sends every call to its Runtime and reads accounts and configurations from it" |
| RW-26 | An approval is answered once, by a computer that may, and the log says which | held | `src/host/remote.sessions.e2e.test.ts` "two paired computers answer one approval at once: the agent hears one, the other is told, and the log names both"<br>`src/host/remoteSessions.test.ts` "sessions-answer refuses an agent controller and an unsaid one" |
| RW-27 | A Job goes on while the network is gone | held | W5, A7 |
| RW-28 | A Job goes on when the app is closed, and the app finds it again | held | A8, L3 |
| RW-29 | A Host that was killed comes back, and its Job ends once | held | L4, L5<br>`src/host/recovery.integration.test.ts` "a lost worker in a Run with no coordinator: the restarted Host resumes it once, in its worktree, journalled as the Host" |
| RW-30 | A request sent twice is done once | held | W5<br>`src/host/remote.controller.e2e.test.ts` "a change whose answer is lost is sent again and replayed: one Job, not two" |
| RW-31 | Events that were missed are caught up with | held | `src/core/remote/linkSubscribe.test.ts` "an event past a hole is not applied, and the stream resubscribes from the last seq"<br>`src/main/remote/runtimeClient.test.ts` "applies a newer state and keeps it against an older reply that lands later" |
| RW-32 | An answer to something that is over is refused | held | `src/host/hostChats.test.ts` "is refused, and the card that is open stays open"<br>`src/host/acpPermissions.test.ts` "an answer for a closed, a duplicate or another session request is not-open"<br>`src/core/orchestration/state.test.ts` "낡은 dispatch id로 온 보고는 거부한다" |
| RW-33 | A dev server that only the remote can reach opens in the app | held | A4<br>`src/main/remote/previewForwards.test.ts` "takes the remote port’s own number when it is free here, says connecting at once, and is up when ssh listens" |
| RW-34 | A saved source changes the page without loading it again | held | A4 |
| RW-35 | A preview reaches the remote’s own loopback and nothing else | held | `src/main/remote/previewForwards.test.ts` "forwards to the remote’s loopback only, and to a port a listener can have"<br>`src/core/remote/previewForward.test.ts` "refuses what is not a remote address" |
| RW-36 | A previewed page has nothing of the app’s | held | A4<br>`src/main/preview/guestPrefs.test.ts` "are none of the app’s, whatever the tag asks for"<br>`src/main/ipcGuard.test.ts` "refuses another webContents, a subframe, a frame that is gone and another document" |
| RW-37 | A render on the remote is found when it ends, with how it ended | held in part | A5<br>`src/host/runs/serverOutputs.test.ts` "lists the media written since the run started, relative to the project root"<br>By hand, 2026-12-27: a Remotion render of 6,000 frames with the link silent for 90 s in it ended once, with one file; one the system killed for want of memory was called unfinished<br>Not seen: Remotion in CI, where the render is FFmpeg’s |
| RW-38 | A video’s length, size and codecs are what is in the file | held | A5<br>`src/host/media/probe.test.ts` "reads the first video and audio streams and the length" |
| RW-39 | A render that was stopped is not called finished | held | A5<br>`src/host/runs/endRun.test.ts` |
| RW-40 | A large video is played and moved in without being held in memory | held | A5<br>`src/main/media/remoteProtocol.test.ts` "grow with what is read: none beside the first, one with the second, two from then on"<br>`src/main/media/remoteProtocol.test.ts` "a range near the end of a 5 GiB file keeps exact offsets" |
| RW-41 | A download goes on after the link was lost, and is one version of the file | held | A6<br>`src/core/files/download.test.ts` "as large as before: changed, and nothing is left"<br>`src/core/files/download.test.ts` "resumes after the link comes back at the last good offset" |
| RW-42 | A remote short of disk or memory waits, and calls nothing done that is not | held | `src/host/driving.integration.test.ts` "on a remote whose disk fills during the check, the repair waits with its Dispatch open and nothing fails; it starts at the tick after space is freed"<br>`src/core/files/remoteFiles.test.ts` "a save the full disk refuses leaves the file as it was, and no temporary file" |
| RW-43 | A plugin that does not work with remotes says so, and does not run here instead | held | `src/renderer/src/lib/pluginRemote.test.ts` "is none while a remote project is in view, whatever this computer had"<br>`src/core/host/controllerGate.test.ts` "refuses every plugins command at full control" |
| RW-44 | A remote is changed to a newer version and back with its records | held | L6, L7, L8, L9, M1, M2, M3, N1, N2, N3 |
| RW-45 | One Job’s Tasks run on more than one remote | held | `src/host/severalRemotes.integration.test.ts` "RW-45: a task here and one on each of two others start from the same commit and end in one result"<br>`src/host/severalRemotes.integration.test.ts` "starts there whatever state its folder is in: a shallow clone, on no branch, with changes nobody committed"<br>By hand, 2026-12-28: a real Claude on two remotes, four Tasks that build on each other, merged into one branch |
| RW-46 | One of those remotes is lost in the middle | held | `src/host/severalRemotes.integration.test.ts` "RW-46: a computer lost in the middle keeps nothing else waiting, and its result is taken once when it is back"<br>`src/host/severalRemotes.integration.test.ts` "RW-46: a task moved while its computer is away is done elsewhere, and what that computer made is not taken"<br>`src/host/severalRemotes.integration.test.ts` "goes on after that computer’s Astera ended between two pieces, and right after it took the work: one Job there"<br>`src/host/severalRemotes.integration.test.ts` "goes on after this computer’s Astera ended while it sent, waited or fetched: one Job there, one result here"<br>By hand, 2026-12-28: with a real Claude, a link cut while a Task ran, the Task moved to the other remote and the first one back; a remote’s Astera and this computer’s killed in the middle of the work |
| RW-47 | What a Job made is kept from other Jobs, and for a time | not built | Not built: there is no store of such files. What a run made stays in its project, where the person’s own rights hold |
| RW-48 | From Windows to Ubuntu, all of it in one go: edit, preview, render, play, reconnect | held | A1, A2, A3, A4, A5, A6, A7, A8<br>By hand, 2026-12-27: the same with a real Claude and Remotion Studio |

## What was measured

Once, on 2026-12-27, with the app and the remote this page came with. The app on Windows 11 (a desktop with 12 cores and 32 GB);
the remote an Ubuntu 22.04 in WSL2 on the same computer, with 2 GB of memory, so that both ends share one processor. Between
them a link of 10 ms each way, 20 ms there and back. Each time is from the key or the click to what a person sees.

| | Tries | Half within | 95 of 100 within | Longest | Aim |
|---|---|---|---|---|---|
| A small file saved | 100 | 34 ms | 41 ms | 112 ms | 300 ms |
| A folder of 1,000 files opened | 40 | 129 ms | 165 ms | 173 ms | 1 s |
| A change in Remotion Studio's preview | 40 | 202 ms | 275 ms | 434 ms | 2 s |
| A key or a click while a render of 7:49 runs | 303 | 16 ms | 18 ms | 43 ms | 100 ms |

A video of 1 GiB played, moved in ten times and downloaded at once: the app's main process grew by 105 MiB at the most (the
aim is 150 MiB). The download came at 7 MiB a second, one piece after another. Moving in a video of 18 Mbit/s took 0.2 to
2.1 s, and 0.1 to 1.1 s once the next pieces of it were asked for ahead; the memory was measured before that, which adds two
pieces of 256 KiB for each place a video is read at.

Over a bad network, 200 ms there and back and 10 Mbit/s, all of it works, more slowly: a file opened in 0.7 s and saved in
0.3 s, text found in the project in 0.5 s, Remotion Studio loaded in 5 s and a change shown in it in 0.8 s, a move in a
video of 0.8 Mbit/s in 0.9 to 3.7 s. A video that needs more than the network carries stops to load. After ten minutes of
silence the app was connected again by itself, with what was typed still there and unsaved.

## What nobody has seen

- Any agent but Claude and Codex at work on a remote.
- Two computers that share neither a processor nor a disk: in CI and by hand the remote was a container, WSL2 or the Mac
  itself.
- The app's own computer asleep and awake again. A link that goes silent for as long was looked at instead.
- A remote on macOS or Windows under load, and any remote with an ARM processor under Linux: the Host package is for x64.
- One Job on several computers where one of them is a Mac.
