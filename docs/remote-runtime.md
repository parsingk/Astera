# Remote Runtime

Remote Runtime lets one machine run Jobs and sessions for another. The machine that does the work is the
**Runtime**; the machine you type on is the **controller**. Claude, Codex, worktrees, checks, repairs and recovery stay
on the Runtime, and you drive the work from the Astera app, the `astera` command or MCP on the controller. Jobs keep
running on the Runtime when the controller sleeps, shuts down or loses its network: the controller only sends commands
and reads what happened.

## What it costs

Astera does not require a hosted relay or cloud service for Remote Runtime. You provide the machine and private network
connection. The only costs are the ones you choose: a VPS or cloud machine if the Runtime is one, a VPN service if you
use one, and the Claude or Codex subscriptions or API use the Runtime's accounts already have. There is no Astera
server fee.

## How it differs from MCP over HTTP

MCP over HTTP (Settings › CLI) lets an MCP client on another machine call this machine's tools. It is plain HTTP: its
`lan` mode is not a secure remote path, and the docs for it say so. Remote Runtime is the secure path: a pinned TLS
key, a one-time pairing, a token per controller that can be revoked, and a list of what a controller may do that the
Runtime checks on every call.

## What it promises

1. A network loss, a laptop that sleeps or shuts down, a closed app or command, and a Gateway restart never change a
   Job's lifetime.
2. While Remote is on, the Runtime's Host stays up, including with only a scheduled Job or a Run waiting on a question.
   A schedule time that passes while the Host is down is skipped, not fired late.
3. A rebooted Runtime machine is back when its user logs in (with one of the OS recipes below), or after
   `astera runtime start`. A crashed Host is back at once when it runs under `astera runtime serve` with an OS
   supervisor.
4. After a Host restart, lost workers, repairs and interrupted checks are recovered by the Host itself, with no app
   open anywhere. Live terminal sessions do not survive a Host restart.
5. A controller that reconnects sees the Runtime's current state; a remote terminal that reconnects shows the same
   screen it would have shown had it stayed attached, or says plainly that it cannot.
6. A retried change never runs twice. When the Runtime cannot prove whether the first attempt ran, the answer is
   `RUNTIME_OUTCOME_UNKNOWN`, never a second run.

Notifications for a Job on a Runtime follow the Runtime machine's own Slack settings, not the controller's.

## Where it runs

The Runtime is a machine with Astera installed: Windows, macOS, or Linux from the `.deb`. A Linux server with no desktop
installs the Host package instead: Astera's command line and Host with their own Node, and no app (see [Install on a
server with no desktop](#install-on-a-server-with-no-desktop)). Everything then works over SSH: accounts, settings,
starting and pairing, and cleaning up (see [Set up a Runtime with no desktop](#set-up-a-runtime-with-no-desktop)). Once set up, the OS recipes
below keep it running across reboots without anyone logged in on Linux, and from your login on Windows and macOS. Any of
the three can be a controller.

Use a private network: your LAN, a VPN, or Tailscale. Do not forward the Runtime's port to the internet. Astera offers
no relay and opens no port for you.

### What has been checked

Before every change is merged, the app itself is started on Linux, Windows and macOS and works on a remote over SSH:
paired, a file edited, a terminal, a dev server's preview, a render played, a download and a Job through a network that
goes silent, the app closed and opened. The remote there is Ubuntu with the Host package, except from macOS, where it is
the Mac itself; the agent is one that stands in for Claude. [What has been checked of remote work](remote-checks.md) lists
each promise with what holds it, the times that were measured, and what nobody has seen yet.

## Set up the Runtime

On the machine that will do the work, in the Astera app: Settings › Remote Runtimes › This computer. Choose the address
to accept connections on (this machine's LAN or Tailscale addresses, or this computer only; every interface is not
offered) and turn it on. Once it is on, the same place makes a pairing string (read-only or full control, with a name;
it shows the time left and a copy button), lists the paired controllers with an Unpair button each, and turns it off.

Or from a shell, with Astera's command line turned on (Settings › CLI; the Host package has it on `PATH` already):

```text
astera runtime start --listen 100.64.0.5     listen on that address (default 127.0.0.1, port 47831)
astera projects add --path D:\work\repo        a folder the controllers may run in
astera runtime pair --full-control --name laptop   a one-time pairing string, valid 10 minutes
```

`--listen` takes an address of that machine, such as its Tailscale or LAN address. `start` makes this machine's
identity the first time (a key and certificate kept owner-only in the profile), starts a Host if none runs, and waits
until it listens. Every later Host start, by the app or a command, listens again while Remote is on.

**Projects.** A controller starts sessions only in the Runtime's registered projects; a folder that is not one is
refused. Register them on the Runtime, with `astera projects add` or in the app. Jobs are not held to projects: a
full-control controller can run a Job in any folder of the Runtime, and the app lists it under "Unregistered" for that
Runtime.

**Accounts.** The Claude and Codex accounts a Runtime uses are signed in on the Runtime machine, in the Astera app or with `astera accounts add` on its shell, once.
A controller picks among them; no credential ever travels to or from the controller.

## Install on a server with no desktop

A Linux server with no desktop (x64, with glibc 2.35 or later: Ubuntu 22.04 or later, Debian 12) runs the Host
package: Astera's command line and Host with their own Node, without the app. Each release carries it two ways, with a
`SHA256SUMS` file:

- `astera-host_<version>_amd64.deb` installs to `/opt/astera-host`, puts `astera` on `PATH` as `/usr/bin/astera`, and
  adds the systemd user unit `astera-runtime`. It starts nothing.
- `astera-host-<version>-linux-x64.tar.gz` unpacks anywhere, for a machine without apt or a person without sudo.

Both are for x64: `uname -m` on that computer must say `x86_64`. There is none for ARM yet; `astera` says so there, and
apt refuses the deb.

It is for a machine without the app. On one with the app, turn its command line on instead (Settings › CLI). The Host
package has no Desk.

Download it into an empty folder with `SHA256SUMS` and `SHA256SUMS.asc`, and run what follows in that folder: beside the
checksums of an older release the commands below refuse. First whether the checksums are the release's:

```text
gpg --verify SHA256SUMS.asc SHA256SUMS
```

`SHA256SUMS.asc` is the release's signature of `SHA256SUMS`, made with the key in this repository at
`docs/keys/astera-linux-signing.asc` (`gpg --import` it once). gpg says `Good signature` and names the key, whose
fingerprint must be:

```text
76DC F5D1 1BF5 0EB7 F759  9EFB D8F7 7D17 A38B 2F09
```

Until a release carries `SHA256SUMS.asc`, the checksums alone are the check, and the commands below make it. With GitHub's own command line, a file of a release
(any but `policy.json`) can also be asked where it came from: it verifies only when this repository's release workflow
built those very bytes.

```text
gh attestation verify astera-host_<version>_amd64.deb --repo parsingk/Astera \
  --signer-workflow parsingk/Astera/.github/workflows/release.yml
```

`astera-host-<version>-linux-x64.spdx.json` lists everything in the package, in the SPDX format.

Install the deb. It is installed only when it is the file the checksums are of:

```text
grep ' astera-host_<version>_amd64.deb$' SHA256SUMS | sha256sum -c - &&
  sudo apt install ./astera-host_<version>_amd64.deb
```

It recommends `git`, `bubblewrap`, `socat` and `ripgrep`: git for projects and Runs, the other three for a sandboxed
Claude Task's checks. apt adds them unless recommends are off. Or unpack the tarball and link its command:

```text
grep ' astera-host-<version>-linux-x64.tar.gz$' SHA256SUMS | sha256sum -c - &&
  mkdir -p ~/.local/opt ~/.local/bin &&
  tar -xzf astera-host-<version>-linux-x64.tar.gz -C ~/.local/opt &&
  ln -s ~/.local/opt/astera-host-<version>-linux-x64/bin/astera ~/.local/bin/astera
```

Then ask what is still missing: `astera runtime status --human`. Its checks say whether the terminal module loads, the
settings, the accounts and their folders, whether `git` and the agents your accounts use are where the Runtime looks
for them, the service, the sandbox, and whether the running Host is this install's version. Each `warn` and `fail`
comes with the line that fixes it, and `--json` gives them as `checks`. Then set it up as below, and keep it running with the [Linux
recipe](#linux).

**Removing it.** Turn the service off first: the package has no script that does, and a Runtime that is running goes on
from files that are no longer there.

```text
systemctl --user disable --now astera-runtime
astera host stop
sudo apt remove astera-host
```

The profile (`~/.config/astera`), your projects and the Jobs' work folders stay. Installed again and turned on, the
Runtime is the same one, with its pairings. The tarball: the same first two lines, then delete its folder, its link and
the unit you copied.

### Upgrading and going back

Install the newer package on that computer yourself, checked as above: the newer deb over the old one, or the newer
tarball unpacked beside it with the link pointed at the new folder. Astera never downloads or installs one for you. What runs goes on as the old
version, and the Runtime notices the new one.

**Changing to it.** In the app, Settings › Remote › **Details** shows the new version on top of **Now**, with what is at
work and what the change would end. **Change when the work is done** leaves the waiting to the Runtime: this computer may
sleep or quit meanwhile. **Change now** says what ends and asks once. Both need a full-control pairing. On the Runtime
itself, `astera runtime update` and `astera runtime update --now` do the same, and `astera runtime update --cancel` calls
a waiting change off.

- **What it waits for.** Work of Jobs (work agents, checks, repairs, reviewers), a session or chat in the middle of an
  answer or stopped at a permission prompt, and every run. A session whose state cannot be read, such as Codex in a
  terminal after a turn that failed, counts as at work until its screen has been still for a minute. A run that never ends, such as a dev server,
  keeps it waiting: the block names it, and stopping it or **Change now** lets the change go on. A Task that waits for
  checks on GitHub does not hold the change; that wait goes on after it.
- **Meanwhile** new Job work waits, its Tasks stay ready and start on the new version. What you start yourself is not
  held, and is waited for too.
- **What ends.** With the change, idle sessions and terminals end, and with **Change now** everything that runs does. Jobs
  go on in the new version with Job Continuity on; a Job led by a coordinator needs its coordinator started again. A
  file being saved or a commit under way is let finish first, for at most 20 seconds. The link drops for some seconds and
  comes back by itself, and previews with it.
- **Who starts the new version.** The `astera-runtime` service, or any supervisor that starts `astera runtime serve`
  again after exit 75. With none, the Runtime starts the new one itself.
- **The first time.** A Host from before this command cannot wait: `astera runtime update` says so, and only
  `astera runtime update --now`, run on that computer, changes it.

**The copy from before.** The first time a newer version starts, it copies the Job records and settings into
`version-copies/` in the profile before it opens them, and keeps the three newest copies. A copy holds
`orchestration.json`, `orch/continuity.sqlite`, `worktrees.json`, `accounts.json`, `app-settings.json`,
`agent-profiles.json`, `agent-profile-conversations.json`, `model-profiles.json`, `audit-policy.json`, `run-configs.json`,
`workUnits.json` and `host/rolling.json`. It never holds keys, pairings, logins or secrets, `remote-runtime.json`, logs or
conversations, so a copy put back does not bring back a computer you unpaired or open a Runtime you closed. A value you
typed into a run configuration's environment is in the copy as it is in the configuration.

**Going back.** An older version does not start on records a newer one wrote: it would drop what it does not know. It
says which version wrote them, on the command line and in the app when you turn it on. Install that version or a later one
again, or go back:

```text
systemctl --user stop astera-runtime     and astera host stop, so that nothing runs
astera runtime restore                   the copies, and which version wrote each
astera runtime restore --copy 2026-12-26-0410
systemctl --user start astera-runtime
```

What was there is kept as a copy of its own first. Work folders, branches and files made since stay as they are, and
permission settings are as they were in the copy. If the new version does not start, nothing goes back by itself: the
older program is no longer there. Install the older package and put the copy back.

## Set up a Runtime with no desktop

On a machine where the Astera app does not run, such as a server you reach over SSH, the Runtime's shell does what the
app's Settings would. Each command below is this machine's profile only: `--runtime` never reaches them. The ones that
change it are refused in an agent session, and while the app is running on this profile it owns these files, so they
are refused with "the Astera app is running on this profile" and point at the app's Settings instead.

**Accounts.** Register each account, then sign it in on this machine with the line the answer gives:

```text
astera accounts add --provider claude --label work
astera accounts add --provider codex --label work
astera accounts add --provider claude --label second --config-dir ~/.claude-second
astera accounts remove --id <accountId>
```

Without `--config-dir`, an account uses the provider's own folder (`~/.claude`, `~/.codex`). The answer carries the
account's `id` and a `signIn` line, such as `CLAUDE_CONFIG_DIR=~/.claude-second claude`; run it and sign in. A folder
that already belongs to an account is refused with that account's id.

**What `runtime start` writes.** The first `astera runtime start` on a profile with no settings file writes one, and
its answer says `settingsCreated: true`. A Runtime starts in ask mode: workers run with the agents' own permission
checks, which Claude meets in its own auto mode. Job Continuity is on. A settings file that exists is never changed.
That includes the one the app writes when it opens on the profile, even once to turn the command line on: the app's
own defaults are skip and Job Continuity off, and `runtime start` then says nothing about settings. Run `astera settings
get` after `runtime start`, and if it says `skip` or Job Continuity off, set them as below.

**Settings.** `astera settings get` shows the permission mode, Job Continuity, and whether this Host may place work
(`migrated` means it may; `not-migrated` means the app has not run its one-time migration on this profile yet, so open
the app once). Change them with:

```text
astera settings set --permission-mode skip
astera settings set --permission-mode ask --job-continuity on
```

Skip runs Claude and Codex workers without their permission checks. A Claude account that has never accepted Claude's
own consent for skipping permissions stops at that consent: run `claude` once with that account's folder on this machine
and accept it, or stay in ask mode.

**A worker waiting on its screen.** When a worker or a Run's coordinator stops at a screen only a person can answer
(Claude's consent for skipping permissions, a folder trust question, a sign-in, a permission question, a Codex
approval), the Run shows `BLOCKED` in `runs list`, and `runs get` lists who waits, in which session, at what and since
when, with a sentence on what to do. Astera never answers these screens for you. `runs wait` and `runs follow` stop on it and exit 8, with one sentence saying what to do.
Answer it on the session's screen, or change what caused it (sign the account in, or set ask mode) and then `astera runs
stop` and `astera runs resume`. The mark goes away once the screen is gone.

**Cleaning up.** Every Run leaves its worktree folders on the Runtime. Delete a Run you are done with, from the Runtime
or from a paired controller with full control:

```text
astera --runtime office runs delete --id <runId>
astera --runtime office runs delete --id <jobId> --merge
```

The Run's record goes with its clean folders. A folder with uncommitted changes stays (`worktreesKept`), and a branch
whose commits were never merged stays (`branchesKept`). The videos and images Astera kept from its folders are deleted
with it. `--keep-folders` deletes the record only; `--merge` merges the
work into the project first and deletes nothing if that fails. A Run with a worker still open is refused: stop it first.
A kept folder is yours to look at; once you have what you need from it, `git worktree remove` in the project removes it.

## Connect over SSH

When you already reach the Runtime's computer with `ssh`, pair over SSH. Astera runs the server's own `astera` over
your SSH (your `~/.ssh/config`, your keys and ssh-agent), fetches a pairing there and redeems it, and every later
connection goes through `ssh -W` to the Gateway on the server's own 127.0.0.1. No port is opened on either computer's
network, and no code is copied, pasted or printed.

```text
astera runtimes add --ssh build-box
astera --runtime build-box jobs list
```

`--ssh` takes what `ssh` takes: an alias from `~/.ssh/config`, `user@host`, or `ssh://user@host:port`. Keys only: ssh
runs with `BatchMode=yes`, so a server that asks for a password or a one-time code is refused (`ssh-auth`). Add the
key to ssh-agent first. On Windows, Astera uses the OpenSSH client that ships with Windows (`ssh-missing` when it is not
installed: add the Windows optional feature OpenSSH Client).

The other options Astera gives ssh keep your config from changing what the Runtime's own connection does: no terminal,
no agent or X11 forwarding, no forwards or commands from the config, no shared master connection, and a host key that
is unknown or changed refuses, whatever the config says. A preview's connection differs in one thing, the forwards:
see [Preview a web address on the remote](#preview-a-web-address-on-the-remote).

### The server's host key

ssh checks the server's host key. A key you confirmed in a terminal (in your own `known_hosts`) counts. When this
computer knows no key for the server, the first `runtimes add --ssh` is refused with `RUNTIME_AUTH_FAILED`,
`details.reason` `ssh-host-key-unknown`, and the fingerprints the server offers (`details.fingerprints`, read with
`ssh-keyscan`, or with `ssh` itself, offering no key or password, when `ssh-keyscan` reads none: Windows' own
`ssh-keyscan` cannot agree on a key exchange with some servers, Ubuntu 22.04's among them). Ask the server's administrator which is right (on the server, `ssh-keygen -lf
/etc/ssh/ssh_host_ed25519_key.pub` prints it), then confirm it:

```text
astera runtimes add --ssh build-box --host-key SHA256:...
```

Only the key that matches is kept, in this profile's `runtimes/ssh_known_hosts`. Astera never writes your `~/.ssh`
files. A key that changed is refused with `RUNTIME_IDENTITY_CHANGED`, `ssh-host-key-changed`, and nothing is sent. If you
know why (the server was reinstalled), `--replace` without `--host-key` lists the keys it now offers, and
`--host-key SHA256:<new> --replace` confirms one; a changed key in your own `known_hosts` is yours to fix
(`ssh-keygen -R <host>`). In the app, reviewing a changed key does the same for the SSH key only: it never lets another Runtime key
take a paired Runtime's place.

**Jump hosts.** A destination reached through `ProxyJump` or a `ProxyCommand` cannot be scanned from here: connect once with
`ssh <destination>` in a terminal and confirm its key there, then pair. OpenSSH checks each jump host as your own
config says, as it does in your terminal. The destination's key is still checked as above, end to end through the jump.

### Astera on the server

Astera runs `astera` there. A command run over SSH gets a short PATH (on Ubuntu it does not include `~/.local/bin`), so
when the server's shell does not find it (`RUNTIME_NOT_FOUND`, `not-installed`), give its path with
`--remote-command ~/.local/bin/astera` (a leading `~/` is the home folder there; any other path is taken as written).
On a server with the Astera app, the `astera` on `PATH` is the app itself, which answers nothing over SSH and reads as
`not-installed` too: turn on its command line there (Settings › CLI) and name that one. It is kept for later
connections. Both computers need Astera versions
that speak the same command line protocol: another is refused (`RUNTIME_PROTOCOL_MISMATCH`, `cli-protocol`), naming the
side to update.

### Remote off there

A pairing needs the Runtime's Remote on. When it is off, `runtimes add --ssh` is refused (`RUNTIME_OFFLINE`,
`remote-off`) and changes nothing there. `--start` turns it on, listening on the server's own 127.0.0.1 only, which no
other computer can reach:

```text
astera runtimes add --ssh build-box --start
```

When the server has another address saved (a LAN or Tailscale address from a direct pairing), `--start` is refused with
that address named: Astera neither opens that port nor overwrites the address. A Runtime that is on already, on any
address, pairs as it is, and the answer says where it listens.

After a start, the answer carries the server's `agents` and `service` checks. A Host started from a command over SSH has
that command's short PATH, so an agent it cannot find shows here at once. When the `astera-runtime` unit is installed
there and did not start the Host itself, `nextSteps` gives the three commands that hand the Host to the service, to run
on the server:

```text
astera host stop
loginctl enable-linger $USER
systemctl --user enable --now astera-runtime
```

The new Host has the unit's PATH. The second line is what keeps it: without lingering a service ends when you log out,
and the Host and its Jobs with it.

A pairing is read-only unless `--full-control` is given, as with `astera runtime pair`. Before any code is made, one
`ssh -W` proves the server lets Astera reach its Gateway: a server whose administrator turned TCP forwarding off
(`AllowTcpForwarding no`) is refused with `RUNTIME_PERMISSION_DENIED`, `ssh-forwarding-refused`, and Astera does not work
around it.

### Agents and sandboxed sessions

`runtimes add --ssh` is a person's command, refused in an agent session. A Runtime paired over SSH is then used as any
other: an agent session outside a sandbox reaches it as your shell does, with the pairing's permission and Astera's
commands only (no shell there, no forward of its own). A sandboxed session is refused before ssh runs
(`RUNTIME_PERMISSION_DENIED`, `sandboxed`): its sandbox keeps your SSH keys out.

### When it fails

| case | code (exit) | `details.reason` |
|---|---|---|
| no OpenSSH client on this computer | `RUNTIME_OFFLINE` (3) | `ssh-missing` |
| the name does not resolve | `RUNTIME_OFFLINE` (3) | `ssh-dns` |
| refused, timed out, no route | `RUNTIME_OFFLINE` (3) | `ssh-network` |
| host key unknown | `RUNTIME_AUTH_FAILED` (5) | `ssh-host-key-unknown`, with `fingerprints` |
| host key changed | `RUNTIME_IDENTITY_CHANGED` (5) | `ssh-host-key-changed` |
| login refused (no key, or a password or code asked) | `RUNTIME_AUTH_FAILED` (5) | `ssh-auth` |
| `astera` not found on the server | `RUNTIME_NOT_FOUND` (4) | `not-installed` |
| Remote off there, without `--start` | `RUNTIME_OFFLINE` (3) | `remote-off` |
| `--start` with another address saved there | `RUNTIME_OFFLINE` (3) | `remote-off`, with `listen` |
| another command line protocol there | `RUNTIME_PROTOCOL_MISMATCH` (9) | `cli-protocol` |
| the server refuses TCP forwarding | `RUNTIME_PERMISSION_DENIED` (5) | `ssh-forwarding-refused` |
| a sandboxed session uses a Runtime paired over SSH | `RUNTIME_PERMISSION_DENIED` (5) | `sandboxed` |

The same `details.reason` reaches `--json`, an MCP answer and the app.

### Older versions

The SSH route is kept beside the Runtime's address, which is the Gateway's address on the server. An older Astera on
this computer reads only the address and connects to it directly: from here that is this computer's own loopback, so it
reaches nothing, or a Gateway whose key does not match, and fails without sending anything. Update Astera on both
computers.

## Pair a controller

Over SSH no string is needed (see [Connect over SSH](#connect-over-ssh)). Otherwise, pair with the string the Runtime prints. `astera runtime pair` prints one string,
`astera-pair:v1:<address>:<port>:<code>:<fingerprint>`, and its parts. The code is a secret that works once, for 10
minutes, and five wrong tries burn it. Give the string to the controller directly; do not paste it into a chat or a
ticket. A pairing is read-only unless `--full-control` is given: a read-only controller may read but not change
anything. Give full control only to a controller that runs Jobs or sessions there.

In the app: Settings › Remote Runtimes, paste the string, Pair. From the command line:

```text
astera runtimes add --pair -
astera runtimes list
```

`--pair -` reads the string from standard input: paste it and end the input (Ctrl+D, or Ctrl+Z then Enter on Windows),
or pipe it in. Prefer it to `--pair '<string>'`: a value on the command line is in the process list, where another user
of the machine can read it and redeem the code first, and in your shell history. `--code -` and `--fingerprint -` work
the same way.

A Runtime names itself with an id, and makes a new id whenever it makes a new key, so a reinstalled Runtime pairs as a
new one. If a Runtime paired here already has that id under another key, another machine is claiming to be it: the
pairing is refused with `CONFLICT` and the paired one is left as it was. Only if you know why, `astera runtimes add`
with `--replace` lets it take that place.

`--name` is what this computer calls the Runtime (the Runtime's own name when left out). The Runtime lists this
computer among its paired controllers by this computer's host name, whatever `--name` says; `astera runtime clients`
there shows it.

The controller checks the Runtime's key against the fingerprint in the string **before** it sends the code. A different
key is refused with `RUNTIME_IDENTITY_CHANGED` and nothing is sent. `--address` reaches the Runtime at another address
than the one in the string (a Tailscale name, a NAT). Without `--pair`, give `--address`, `--code` and
`--fingerprint`; the fingerprint is required, since the command line cannot show you a key and ask.

The token the Runtime issues is kept in the controller's profile, readable by its user only. It is never printed, and
never read from an argument or an environment variable.

## Use it from the Astera app

- **Connect.** Settings › Remote › Connect a Runtime: an SSH destination (or a pairing string), a name and the
  permission. A server key seen for the first time is chosen from the keys the server offers; a Remote that is off is
  turned on when you say so, on the server's own 127.0.0.1 only. Each failure says what to fix in one line. The list
  of paired Runtimes says how each is reached: SSH and its destination, or the pairing string's address.
  On a computer with no agent of its own the app opens on a list of agents to install; its last row, **Use a remote
  computer**, leads here, and with a Runtime paired that list no longer shows.
- **Jobs.** The Jobs view has a runtime selector: pick the Runtime, then one of its projects. Its Jobs, Runs, Tasks,
  timeline, completion checks and questions show as they are on the Runtime; with a full-control pairing you create,
  run, pause, resume, merge and delete them there. A read-only pairing shows the same screens with the controls off
  and says why.
  A Job of this computer can also give its Tasks to its paired computers, one Job across several of them: choose them in
  **Computers to run on** when you make it. Each needs a full-control pairing and the same repository as a project there.
  A Runtime shows what it was given as a small Job of one Task. [Jobs](jobs.md) says how it runs and what happens when one of
  them is lost.
- **Changed files.** A Run's detail lists the files it changed, from git on the Runtime, beside what its workers
  reported, and opens a file's diff.
- **Sessions.** In the new session dialog, choose where it runs. On a Runtime you open one of its running sessions or
  start a terminal or chat session in one of its projects, on one of its accounts. An account whose agent is not
  installed there starts nothing, and says so. A remote tab streams the Runtime's
  terminal or conversation; closing the tab leaves the session running there. A roll to another account moves the tab
  with it, and a session that starts waiting for you notifies you here. A terminal session open on both machines has
  one size: the window of the side that typed last. The other side shows the whole screen at a smaller font and says
  so, until someone types there.
- **Workspace.** A paired Runtime's projects are listed in the explorer's folder picker (after connecting, **Open a
  project** opens it there). Choosing one makes that server project the workspace: the explorer lists its folders with
  each change's letter, a file opens in an editor tab named by its Runtime, quick open finds its files by name and text
  search its lines, and the Git view shows its branch and what changed since the last commit, each diff in a tab. The
  explorer moves with the arrow keys, Home, End and Page Up/Down; Enter opens a file, Right and Left open and close a
  folder. A folder it could not read, or listed only in part, says so under its name.
- **Markdown on a server.** A markdown file previews as a local one does, with the project's pictures read from the
  Runtime (a Runtime from before this shows each picture's description instead, and so does a picture outside the
  project or one asked for while the link is down). A link to another file of the project opens it in its own tab; a
  link, or a link entry in the explorer, that points out of the project opens nothing and says so. A link to a web
  address on the Runtime's own computer opens its preview.
- **Saving and the link.** A save goes through the revision the file was read at: when the file changed on the server
  meanwhile, you choose to take the server's text, overwrite it with yours, or cancel. A read-only pairing opens files
  read-only. When the link drops, what was read stays on screen, editing stops until it is back (your unsaved text and
  undo history stay), and the status bar says when the screen was last read. A Runtime removed in Settings leaves its
  tabs read-only, saying so, until it is paired again. The explorer's ✕ closes that server project: its file and diff
  tabs close (asking once if one has unsaved text); agent sessions and this computer's tabs stay.
- **Files.** With a full-control pairing, a server project's explorer has the local one's new file or folder, rename and
  delete, with its keys (F2, Delete, Ctrl+Z). A delete keeps a copy on the Runtime first, which Ctrl+Z or the deleted
  items dialog brings back; past the size it keeps, the question says the delete cannot be undone. A change
  made on the Runtime, by an agent, a build or a shell, shows in the explorer and in an open tab within about a second
  while the link is up. Any file downloads to this computer in checked pieces, going on after a dropped link; a text
  file over 1 MiB opens its first 1 MiB read-only. It does not move by dragging, copy and paste, or upload from this
  computer.
- **Git.** With a full-control pairing, a server project's Git view does the daily loop: changes split into staged and
  unstaged; stage, unstage and discard, a file or all at once; commit with a message, or amend; fetch, pull and push.
  Pull and push use only the remotes and credentials set up on the Runtime's computer: this computer's tokens and SSH
  keys are never sent, and a missing credential says so in one line. A discard keeps a copy on the Runtime that the
  deleted items dialog brings back. History, branches, merge, rebase and stash are done in a terminal there.
- **Terminal.** With a full-control pairing, the bottom panel opens a shell on the Runtime beside this computer's
  terminals, marked with the Runtime's name. Opened while a server project is in view, it starts in that project's
  folder, as the Runtime's user. It keeps running there when the link drops or the app closes, and its tab attaches
  again with the output in between. Closing the tab ends the shell, and so does a restart of Astera on the Runtime. While
  the Runtime is out of reach the terminal button opens nothing and says so, so that nothing meant for the Runtime is
  typed into a shell of this computer; the panel's **+** still opens one here. A read-only pairing opens none, and neither
  does an agent or an MCP client.
- **Problems.** TypeScript, JavaScript and Python files of a server project that are open in the editor are checked by
  language servers on the Runtime, and their problems show in the Problems tab while that project is in view.
  Settings › **Language servers** installs, removes and restarts a Runtime's servers from here, with the same approval
  as for this computer.
- **Run and Tests.** A server project has the same Run tab. Its configurations are stored on the Runtime, ▶ runs them
  there, and each run has a console with its output, input and links. A run belongs to the Runtime: it goes on when this
  computer drops off, its console continues when the link is back, and another computer paired with the same Runtime
  sees the same configurations and runs. A configuration that names its test report fills the Tests tab, with the
  failures in Problems, and reruns all of it or only the failures there. Runs end with a restart of Astera on the
  Runtime. Docker Compose and Dockerfile configurations are not made from this computer. A read-only pairing sees all
  of it and starts nothing.
- **Preview.** A web address on the Runtime's own computer, such as a dev server's `localhost:5173`, opens in a
  preview tab here: see [Preview a web address on the remote](#preview-a-web-address-on-the-remote).
- **Status.** A paired Runtime's **Details** in Settings › Remote opens with what that computer is doing now, and the
  Runtime's name in the status bar opens the same at a glance: see
  [What a Runtime is doing now](#what-a-runtime-is-doing-now).
- **Offline.** When the Runtime cannot be reached, its screens show the last state they read, marked as not current,
  and never as failed. Work on the Runtime goes on.

### What a Runtime is doing now

Two places show it. In Settings › Remote, a paired Runtime's **Details** opens with **Now**: how long Astera has been
on there, the computer's CPU, memory and disk, a table of what runs there, the Runtime's checks, and three actions.
While a remote project is the workspace, the Runtime's name in the status bar is a button: it opens a small window with
the same three meters, how many Jobs, sessions, runs, terminals and previews there are, the busiest of them when one
uses half a core or more, **Disconnect** and **Details**.

- **The meters.** CPU is the whole computer's, with its core count. Memory is what is used of the total. Disk is what is left on the tightest of the disks that hold Astera's own folder and the registered
  projects, and the card says which.
- **The table.** One row for each running Job, session, run and terminal on the Runtime, and for each preview tab this
  app has open to it: its name, where it was started (this PC, that computer, or another computer, which is never
  named), how long ago by the Runtime's own clock, and the CPU and memory of its processes. A row's CPU is a share of
  one core: 100% is one core used in full, and four busy cores read 400%. With a full-control pairing a row has
  **Stop** (a Job, a session, a run) or **Close** (a terminal you opened, a preview), which asks nothing first, as the
  same button on its own screen asks nothing. Under the table is what Astera itself and its language servers hold,
  and, when a Job's work agents wait to start there, how many and why.
- **Limits.** What the Runtime keeps free and how many Job work agents it runs at once, with **Change** on each for a
  full-control pairing: see [When a Runtime runs short](#when-a-runtime-runs-short).
- **Checks.** The checks `astera runtime status` runs on that computer, judged by its Host: how many passed, one block
  for each that did not, with what it means, and **Check again**. They are read when the section opens and when you
  ask, not at every refresh. With them come whether that computer reaches the internet addresses its agents need, and
  the versions of Git, Node, ffmpeg and the agents' own programs there: see [Logs and diagnosis](#logs-and-diagnosis).
- **Logs and diagnosis.** What Astera wrote down there, and one file for whoever helps you with a problem: see
  [Logs and diagnosis](#logs-and-diagnosis).
- **Refresh.** The section and the window read the Runtime every 5 seconds while they are open and the app's window is
  shown. The status bar reads it once a minute.

A meter takes the warning colour and then the danger colour by this table. The status bar speaks only at danger, for
the disk or the memory (the disk first): a red dot beside the name and what is left.

| | warning | danger |
|---|---|---|
| disk left | below 20 GiB | below 5 GiB |
| memory used | 85% or more | 95% or more |
| CPU of the whole computer | 85% or more | 95% or more |

The disk and the memory turn to danger where that Runtime starts to hold new Job work back, which is this table's
line until its limits are changed ([When a Runtime runs short](#when-a-runtime-runs-short)).

Where the figures stop:

- A process that left its parent's tree (it went on after its parent ended, or was started through a service manager)
  is not counted in the row that started it.
- A Windows Runtime's rows carry no figures: the CPU and memory cells are empty, and the busiest line and the line
  under the table are not shown. The three meters are there.
- The GPU is not read.
- The table lists 200 rows at most; the count beside its title is of all of them.
- A read-only pairing sees the same without **Stop** and **Close**, and is not told how many terminals there are.
- A Runtime whose Astera is from before this shows one line saying so in the place of all of it.

### When a Runtime runs short

A computer used as a Runtime keeps some room for itself. When its disk or its memory falls under what it keeps, or it
already runs as many of the Jobs' work agents as it is set to, a Job's next work agent waits to start. Nothing has
failed: the Task stays ready, no worktree is made for it, and it starts by itself once there is room, within about 15
seconds or at once when another work agent ends. This holds only while Remote is on for that computer; an Astera that
is not used as a Runtime measures nothing and holds nothing.

| limit | flag | default | range |
|---|---|---|---|
| Job work agents at once | `--job-workers` | 6 | 1 to 32 |
| disk to keep free | `--free-disk` | 5 GiB | 0 to 1000 |
| memory to keep free | `--free-memory` | 5% | 0 to 50 |

- **Which disk.** The disks that hold Astera's own folder, each registered project and the folder Job worktrees are made
  under are each read, and the one with the least free space is the figure. So one project on a small disk holds every
  Job's work on that Runtime. A disk that answers no size, or that does not answer within a few seconds, is left out,
  and a figure that cannot be read never holds work back.

- **What waits.** Work agents that Jobs start: a Task's first start, the restart of one that ended with no report, a
  repair after a failed check, and a reviewer. The count of work agents never holds a repair or a reviewer, which
  finish a Task that is already counted; a short disk or memory holds them too. What you started yourself (a session,
  a run, a terminal, a preview) is never held and never counted. One more repair that you ask for at the question a
  Task stopped at starts at once too, and is counted as a work agent while it runs.
- **On the command line.** A start that is held (`astera worker start`, `astera tasks dispatch`) answers `CONFLICT`
  with `details.code` `RUNTIME_HOLDS_WORK` and the figures in `details.hold` (`why` is `disk`, `memory`, `limit` or `update`), so
  a script or a coordinator tells a wait from a conflict without reading the sentence.
- **Who gets the room.** With more Jobs waiting than there is room for, each free place goes to the Job that has the
  fewest work agents open, so a large Job does not keep a small one waiting until it ends.
- **A limit of `0`.** For the disk or the memory, `0` means the Runtime never waits for that reason.
- **Where it shows.** In the Jobs view of that Runtime: a line at the top while its disk or memory is short, with the
  figure and **Details**, and **Waiting 2** on each Job with work agents held, whose tooltip says why. A Job's count of
  Tasks that can start leaves the held ones out. The count of work agents being full draws no line at the top: that is
  the Runtime working as it is set. In Settings › Remote, **Now** says how many wait and why under the table, and the
  small window from the status bar counts them beside what runs. The Runtime's own app shows the same line and counts
  in its Jobs view, as "this computer" and with no **Details**.
- **Colours.** A meter turns to danger exactly where the Runtime holds work back: the disk under what it keeps, the
  memory under the share it keeps. With a limit of `0` the usual danger line stays.
- **Changing them.** In **Now**, **Limits** lists the three values. A full-control pairing has **Change** on each row:
  it takes a whole number in the range, and the Runtime uses it at once. A read-only pairing sees the values. An agent
  session or an MCP client cannot change them and is refused. On the Runtime's own computer, `astera runtime limits`
  prints them with what waits now, and `astera runtime limits --job-workers 4` (or `--free-disk`, `--free-memory`)
  changes them; a running Host takes them at once. They are kept in `remote-runtime.json` in the profile, where a
  value that is not a whole number in its range reads as its default and never closes the Runtime.
- **Checks.** Under the kept amount the `disk` check fails with `disk.holding` in place of `disk.critical`, and a new
  check, `memory`, fails with `memory.holding`; both say that new Job work waits. Another new check, `worktrees`,
  warns when work folders could not be removed (below).

What a short Runtime does to work that is already running:

- **A work agent that fails there.** Failures are counted as before: a Task still has its three tries, so one that
  fills the disk by itself does not run for ever. Each further try waits for room first, so the tries are not spent in
  a few seconds. When a work agent ends failed, or ends without reporting, while the disk has under 100 MiB left or
  the memory is under the kept share, the Task's record says so with the figure.
- **Your own save or commit.** A write the disk has no room for is refused with `DISK_FULL`, the window says that the
  remote's disk is full, and the file is left as it was. A commit, a pull or a discard that git could not write says
  the same. A terminal and a run still start on a full disk, since starting them writes nothing; a program that then
  runs out of space says so in its own output.
- **A work folder that will not go.** A Runtime removes a Job's worktree when the work is done. One that cannot be
  removed is tried again with longer waits, and after six rounds at the longest wait the Runtime stops trying. The
  `worktrees` check then lists up to five of those folders: remove them there by hand. **Check again** and
  `astera runtime status` give each one more try first, and a folder that is gone is forgotten; nothing else that reads
  the status does.
- **A Runtime restarted while work waits.** A wait is not written down. After a restart each Task is found as it was:
  a Task that had not started, a repair or a review that had not begun waits again or starts, and nothing is asked of
  you for it. A work agent that was running when the Runtime stopped is started again through the same wait; when
  another work agent starts in that same moment, the Runtime can run one more than its limit until one of them ends.
- **A preview that keeps dropping** also stops being restarted, after about ten minutes:
  [Preview a web address on the remote](#preview-a-web-address-on-the-remote).

Memory on a Mac counts what the system would give back (free, speculative and inactive pages, from `vm_stat`), so
file cache does not make a Mac read as short.

Across versions:

- **An older app, a newer Runtime.** Work still waits there. The older app does not say why: its Jobs view shows ready
  Tasks that do not start, and the red disk or memory meter is the hint. The two new checks are not sent to it.
- **A newer app, an older Runtime.** Nothing waits there, so there is no **Limits**, no waiting line and no line at
  the top of Jobs. A save refused for lack of space still shows the full-disk sentence.

### Logs and diagnosis

When something goes wrong on a Runtime, the reason is usually in a file on that computer. In its **Details**, **Logs and
diagnosis** has two buttons. Both need a full-control pairing, since a log names what other people run there. A Runtime
from before this shows neither: update Astera there.

**View logs** opens a window with that computer's logs. The last lines come first; **Show earlier lines** goes back, a
search reads the whole log, and new lines are added every 5 seconds while the window is open (every 20 seconds over SSH).
Where a log started again while you read it, a ⋯ stands between the old lines and the new. Times are shown in this
computer's zone. The logs are:

| Log | What is in it |
|---|---|
| Astera (`host`) | what the Host did: starts and stops, connections, Jobs, failures |
| Error output (`host-stderr`) | what the Host's own process printed as it failed |
| Connection (`gateway`) | the part other computers connect to |
| MCP server (`mcp-http`) | the entrance for MCP clients over HTTP |
| Account switching (`rolling`) | sessions moved to another account at a usage limit |
| Slack (`slack`) | the connection to Slack, not the messages |
| Plugins, Language servers | one for each plugin, and one for each folder a language server ran in |

Secrets are taken out on that computer before a line leaves it: every value Astera keeps as a secret there, a value beside
a name such as `password` or `GITLAB_TOKEN`, and anything with the shape of a token or a private key.

**While Astera there is off**, a Runtime reached over SSH has **View logs** and **Save a diagnostic file** on its row,
beside **Turn on**: its own command line reads the files, so you can see why it stopped. An open log goes on through a stop
and a start. The same way is taken when Astera there hangs and does not answer in 15 seconds. A computer that does not
answer at all has neither button.

**Save a diagnostic file** asks where, then has that computer make one zip and writes it on this PC. It is sent nowhere:
you decide who gets it. It holds the checks, versions, the computer's specs and Astera's own logs. Left out are logins, keys,
source code, conversations and terminal contents, and what other programs wrote (agents, MCP servers, plugins, language
servers) unless you tick the box for it, since that can hold pieces of code. Hidden are the login name, the computer's
name and those of the computers paired with it, e-mail addresses and IP addresses. Project and folder names stay, and so does a short account name such as `work`,
which cannot be told from the word; an account named by an e-mail address is hidden. `left-out.txt` in the file lists what
is not in it.

On the computer itself, `astera runtime logs --list --human` names the logs, `astera runtime logs --follow` prints the
Host's log as it grows, and `astera runtime diagnose` writes the same file there (`--all-logs` is the box). They work with
no Host running.

**The addresses that are tried.** To say whether an agent can work, the Runtime tries to connect to the address its
registered accounts use: `api.anthropic.com` for Claude, `api.openai.com` and `chatgpt.com` for Codex, and `github.com` when
a registered project is there. It is a connection on port 443 that is closed at once: no request, no login and no name of
yours is sent. It happens when the section opens, when you press **Check again**, and for a diagnostic file;
`astera runtime status` never does it. An account that uses another address, Bedrock or Vertex is left out, and
`HTTPS_PROXY` in the Host's environment counts.

**What is kept.** Each log goes on in a new file at its size limit, and one older file is kept. The Host's error output is
moved aside at 2 MB while it runs. A language server's log goes 30 days after its last line. The transcripts of reviews
and work by outside agents go after 14 days, past 200 of them, or past 200 MB together, the oldest first.

### Disconnect, stop everything, turn off

Three actions end three different things. **Disconnect** is in both places; the other two are in Settings › Remote,
under **Now**.

| | What ends | What goes on | To undo |
|---|---|---|---|
| **Disconnect** | Nothing on the Runtime. This computer stops asking it anything: its previews, downloads and playing media end here, and its tabs say Disconnected | Every Job, session, run and terminal there, and the pairing | **Reconnect**, on its row in Settings › Remote, in the status bar's window or on a tab's band; or `astera runtimes reconnect --id <name>` |
| **Stop all** | Running Jobs (each is paused, as its own Stop pauses it), sessions, runs and terminals on the Runtime, whoever started them. It asks first, with how many of each | Astera there stays on. Scheduled Jobs keep their schedules, language servers stay, and a chat the Runtime's own app holds is left | Nothing to undo: resume a paused Job from its screen and start the rest again |
| **Turn off Astera** | The Runtime's Host, and with it every session, run and terminal. It asks first | Nothing runs there, and nobody connects from any computer, until it is turned on. With Job Continuity on there, interrupted Jobs resume then | **Turn on** on its row, or `astera runtime start` on that computer |

A read-only pairing has **Disconnect** alone. **Stop all** needs full control. **Turn off Astera** needs full control
and a pairing made over SSH, as **Turn on** does: the app runs `astera runtime shutdown --force` there over that route.
While the Astera app is open on that computer it is refused, from the button and from the command, with `--force` or
without: that app would start a Host again within seconds, and the person sitting there would lose their sessions to a
button pressed elsewhere.

Stopping a run, from its row or with **Stop all**, ends everything it started, not its shell alone. On a Linux Runtime
that includes a command that moved to a process group of its own (`timeout` does) and a child the command left behind
by ending first. One thing is not found: a process that started a session of its own and whose parent had already
ended. It stays, and is ended on that computer.

**Disconnect** asks nothing first, and it lasts: the mark survives a restart of the app and of this computer. While it
stands, the app, `--runtime`, `astera runtimes ping` and the MCP server on this computer answer `RUNTIME_DISCONNECTED`
for that Runtime without connecting. From a shell it is `astera runtimes disconnect --id <name>`, and
`astera runtimes reconnect --id <name>` to undo it; `astera runtimes list` shows the state, and pairing with the
Runtime again clears the mark too.

**Turn off Astera** is `astera runtime shutdown` on the Runtime. Run in a shell there without `--force`, it refuses
while anything is running and says how many. It sets `shutDown` in `remote-runtime.json` and asks the Host to leave.
While the mark is set, `astera runtime serve` starts no Host, and a Host that starts anyway, because someone opened the
app there or ran `astera host start`, comes up with its Gateway closed, so nobody connects from outside. Remote stays
enabled and the address and port are kept. Only `astera runtime start` clears the mark, and that is what **Turn on**
runs; `astera runtime stop` leaves it. `astera runtime status` says the Runtime was shut down.

## Preview a web address on the remote

A program on the Runtime's computer that listens on its own loopback, such as a dev server on `localhost:5173`, cannot
be reached from this computer by that address: `localhost` here is this computer. The app shows such an address in a
preview tab by forwarding the port over SSH.

- **Who may.** A full-control pairing that is reached over SSH. A read-only pairing, and a Runtime paired with a
  pairing string, say so in one line and open nothing. Only a person's action in the app opens a preview: no CLI command,
  MCP tool, agent or plugin does.
- **Where.** Click the address where the Runtime printed it: a remote run console, a remote terminal (the bottom
  panel's or a session's), a remote chat, or a remote file's Markdown preview. A run configuration's preview URL opens
  by itself once a run you started from this window is running. Ctrl or Cmd makes no difference for such an address;
  any other address opens as it does from this computer. The tab carries the Runtime's name beside its address field.
- **One connection per port.** Each remote port is a separate ssh connection with one forward added, apart from the
  Runtime's own connection, and it lasts as long as its tab: closing the last tab that uses that port ends it, and so
  does quitting the app. There is no list of forwarded ports to manage.
- **Your config's forwards.** That connection cannot clear forwards as the Runtime's own connection does: the option
  that clears them would clear its own. So the forwards your `~/.ssh/config` has for that host open with it
  (`LocalForward`, `RemoteForward`, `DynamicForward`), as they do when you run `ssh` there yourself. One of yours that
  fails to bind does not count against the preview, and does not end its connection, whatever `ExitOnForwardFailure`
  says in your config. `LogLevel` there is not used either: the app reads what ssh says about a forward.
- **The port number.** The tab's address is this computer's: the same number as on the remote when that port is free
  here, and another free port when it is not. It is another one too when the remote shares this computer's ports, as WSL2
  does with mirrored networking: that number is then the dev server's to take. The Runtime's name beside the address then carries the remote's number
  too (`build-box :5173`), and its tooltip says the port moved.
- **Reach.** The forward listens on this computer's loopback only (`127.0.0.1`, and `::1` where this computer has it).
  Any program on this computer can reach it while the tab is open, your own browser included (**Open in browser**).
  Another computer on your network cannot.
- **Other ports.** A page never opens a port. When a page asks for a new window, or moves the whole tab, to another
  port of `localhost`, it goes there only when you already opened that port of the same Runtime, whatever number it
  has here: a new window shows that port in a tab, and a move stays in the tab. Otherwise the app says the remote's
  port is not open here yet, and offers to open it. A tab that moved to another port is a tab on that port from then
  on, and it keeps the connection of the port it came from until it closes, so going back in it works. A remote tab
  never loads a port of this computer under the Runtime's name, whoever starts the load (the page, Back and Forward,
  a reload): the app refuses a `localhost` address in the tab unless one of that Runtime's connections listens there.
  Going back to an address from before the connection took another number shows the same page on the number it has
  now. A page's own requests to another port (a script,
  an API call, a socket) are not intercepted: they go to this computer's port of that number, which is the remote's
  only while that port's own tab is open on the same number. When a page needs an API on another port, open that port
  in its own tab first.
- **When it cannot show the page.** The tab says which: connecting; waiting for the port while the run it belongs to
  starts; nothing is answering on the remote's port, with Retry; the connection dropped, said over the page it was
  showing, and it comes back by itself (Retry there starts it at once); or the server blocks the tunnel to that port
  (`AllowTcpForwarding` or `PermitOpen` in its sshd settings, or a `permitopen` on the key), said when the page could
  not load, with Retry once that is changed. Astera asks for the tunnel as `localhost:<port>`, whether the address
  you pressed said `localhost` or `127.0.0.1`, and sshd compares that name as it is written: a `PermitOpen` or
  `permitopen` of `127.0.0.1:<port>` does not match it. A connection that keeps dropping is started again twenty times in a row
  (about ten minutes), then the tab says it stopped reconnecting and waits for your Retry; one that stayed up a minute
  starts that count over, and the time spent waiting for the Runtime itself to be reachable again is not counted.
  Any other ssh failure is named as it is when pairing ([When it fails](#when-it-fails)).
- **What it keeps.** A page's cookies and storage are kept per Runtime, apart from this computer's previews and from
  other Runtimes, and are cleared when the Runtime is removed. A preview tab comes back with the window and connects
  again when you select it.

## Play a video or image on the remote

A video or an image in a project on the Runtime's computer plays in a tab on this computer, and the app reads only
the parts the player asks for, over the Runtime's link. The file stays where it is, a long video starts at once, and
you can seek anywhere in it. Nothing of it is kept on this computer.

- **Who may.** Every pairing: a read-only pairing, one made with a pairing string and one reached over SSH. Playing
  only reads the file.
- **Where it opens.** Wherever a file of a remote project opens: the remote explorer, quick open, a path in a remote
  run console, a link in a Markdown preview, and the list under a finished run (below). A video or an image there opens
  in the viewer instead of the editor.
- **What plays.** What the app's own player plays: `mp4`, `mov`, `m4v` and `webm` video, and `png`, `jpg`, `webp`,
  `gif`, `avif`, `bmp` and `ico` images. A video in a codec the player does not have (ProRes, for one) says it cannot be
  opened. **Download** in the tab's bar saves the file to this computer, where another program can play it.
- **The tab's bar.** The Runtime's name, the file's name and folder, then what is known of the file: its length, its
  size in pixels, its codec and its size on disk.
- **A file rendered again.** A tab that is open follows its file. When the file changes, the tab loads it again once it
  has stopped changing, and a video goes on from where it was when the new one is long enough.
- **A dropped link.** When the link drops, the tab says so in a line above the picture and the picture stays: what
  the player already holds plays on. The tab comes back by itself with the link. A video that ran out meanwhile is
  loaded again where it stopped.

**What a run made.** When a run ends, the Run tab lists under its console the videos and images that were written
while it ran, in the run's folder and the folders under it. Each row has the file's name, its folder and what is known
of it, with **Open** and **Download**. A run that failed or was stopped says its files may be incomplete.

- The list shows twenty files, videos first, and counts the rest.
- A folder whose name starts with a dot is not searched, nor are `node_modules`, `venv` and `__pycache__`. The search
  goes eight folders deep and stops after two seconds or twenty thousand entries, so a very large tree may not be
  searched whole.
- A link to a folder or a file is not followed, and a file the project's read rules keep from an agent is not listed.
- Only a run started from the Run tab has the list. A command typed in a terminal, and what an agent session writes,
  have none: open those files from the explorer or by the path they print. A Task's have a list of their own.

**What a Task made.** Choose a Task in a Run's window, and **Result files** lists the videos and images written in its
work folder while it worked. It is there for a Run of a paired Runtime, and for a Task of a Run here that another computer
ran. **Open** plays one as above. Astera keeps up to twenty of them when it removes the work folder, for as long as the Run
is there and 30 days at most after it ended.

**Length, size and codec.** The remote reads them with `ffprobe` when it is on the `PATH` of the account Astera runs
as. Astera does not install it. Without it a row in the list shows the file's size on disk only, and an open tab shows
the length and the size in pixels the player itself reports, with no codec.

**A path printed there.** A path printed in a remote terminal, a session's or the bottom panel's, is a link when it
names a file inside a registered project: the project that holds the session's folder, or the bottom panel terminal's
own project. A relative path is read from that folder (the project's root for the bottom panel's terminal). Pressing
it opens the file in a tab, a video or an image in the viewer. A file an agent sent in a remote chat opens the same
way from its row. A path inside the text of a chat stays plain text, as it does on this computer, and so does every
path of a session that no registered project holds. A folder is never a link, and neither is a file the project's read
rules keep from an agent, such as a credentials file.

An older Astera on the remote still plays a video or an image when it can already send a file in pieces. The list
under a run, what `ffprobe` reads and the links on printed paths appear once the remote is updated.

## Use it from the command line

Put `--runtime <id|name>` before the command:

```text
astera --runtime office projects list
astera --runtime office accounts list
astera --runtime office jobs create --objective "fix the flaky test" --cwd 'D:\work\repo'
astera --runtime office jobs run --id <jobId>
astera --runtime office runs follow --id <runId>
astera --runtime office questions answer --id <questionId> --answer yes
astera --runtime office runs-changed-files --id <runId>
astera --runtime office files read --root web --path src/app.ts
astera --runtime office files changes --root web
```

What a Runtime offers is the same list its pairing is checked against:

- **Reads**, at either permission: projects, accounts, Jobs, runs, tasks, a task's result (`tasks result`, without the
  command line of an external agent), questions, run configurations, checks and output, `runs wait`, `jobs wait`, `runs follow`, a Run's changed files and diffs, sessions (list, read and their
  facts), GitHub reads, a GitHub lifecycle Run's GitHub side (`runs get`), the New Job window's check of a folder
  inside one of the Runtime's projects (`github-preflight`), `requests show` for your own requests, and a project's
  files listed, read, searched and found by name with its uncommitted changes and one file's diff (`files list`,
  `read`, `search`, `find`, `changes`, `diff`).
- **Changes**, with a full-control pairing only: creating, running, stopping, resuming and deleting Jobs and runs
  (`runs delete`), adding tasks,
  answering questions, creating, typing into, resizing and ending sessions, writing a file in a project on the revision
  you read (`files write`), a Job carried through GitHub
  (`jobs create --github-lifecycle`, made from an objective: issue → Job is not offered remotely) and carrying a run
  through GitHub again (`runs reconverge`). Such a Job takes the Runtime's own Settings › GitHub defaults, and the
  pushes, pull requests and CI reruns it leads to are the Runtime's Host's, with the Runtime's own `gh` login; your
  credentials never reach it.
- **Never remotely**: anything on this machine only (`host`, `skills`, `higgsfield`, `mcp`, `runtime`, `runtimes`,
  `projects add`, `settings`, `accounts add`, `accounts remove`, `browser js`, `app js`), How It Works records, GitHub writes of your own (`github-pr-create`,
  `github-ci-rerun`, Jobs from issues and job sources), and the Host's own management.

A command with no remote form is refused with `RUNTIME_CAPABILITY_MISSING` before it reads anything on this machine. In
particular, `--runtime` never falls back to this machine's state file or report queue when the Runtime cannot be
reached: you get `RUNTIME_OFFLINE` instead.

Paths are the Runtime's. `--cwd` and `--project` are sent as typed, and a remote `jobs create` needs `--cwd`: the
controller's own folder means nothing on the Runtime.

## Use it from MCP

Every MCP tool takes an optional `runtimeId` (an id or a name from `list_runtimes`). A tool given one runs on that
Runtime; `list_runtimes` and `get_runtime` list the pairings. A remote tool call is allowed only when all three agree:

1. this machine's MCP settings (MCP access, sessions, GitHub writes), checked here before anything is sent;
2. the list above of what a Runtime offers;
3. the Runtime's pairing of this machine (read-only or full-control), checked on the Runtime.

For a remote call, an MCP access value Astera does not recognize counts as off.

The first check runs on this machine. An agent that can run `astera --runtime x` directly has the command line's
authority, which is the pairing's: the MCP settings limit MCP clients, not the person's own shell.

## What this computer can see of a Runtime

A paired Runtime answers a report of how it is set up for agents: its extensions (MCP servers, skills, commands and
agents, each with whether it is on and for which providers), its agent profiles, whether "Run agents without permission
checks" is on there, its policy (mode, how many Rules, and whether Enforce can start for each provider), what its
sandbox gives each provider, the names of its credentials and of each MCP server's secrets with whether they are
hidden, its secret store's check, and how many findings it has. The report holds names, states and counts, and
never a value, a path, a command line or a Rule's text. A Runtime on an older Astera cannot report, and this computer
says to update Astera there.

The Runtime keeps two slow answers for up to 10 minutes. Whether the sandbox runtime can run is kept either way, so a
fix there can take that long to show. Whether a Codex account is ready on Windows is kept only when it is ready, so a
fix to Codex setup shows at once, and an account that stops being ready can take up to 10 minutes to show. Both are
dropped when a setup runs from Astera on the Runtime. It works out a skill's hash again only when the skill changed.
A Runtime that cannot read its own extensions says "Could not read its extensions", never an empty list, and nothing
is compared against it.

### Read it

- **In the app.** Settings › Remote Runtimes, Details beside a Runtime: its identity, health (last seen, whether it
  answers now, Astera there and here, OS), agents, protection, extensions, credentials, secret store and findings
  there. The detail says when its report was read. The app reads a report when Settings › Remote Runtimes or the
  Findings section opens, at most once every five minutes per Runtime, failed attempts included, and at once when you
  press Refresh. It never reads one in the background. When the Runtime does not answer, the detail shows the last
  report kept, with its read time, under the line that says so.
- **From the command line:**

  ```text
  astera runtimes ping   --id office                  does it answer now, and with which Astera and OS
  astera runtimes get    --id office                  its report, read now and compared with this computer
  astera runtimes expect --id office --add skill-a    expect this computer's skill-a there too
  ```

  `get` keeps the report as the last one read. When the Runtime is offline, does not answer in time, or is too old to
  report, `get` shows the last report kept with its read time and still exits 0. When the Runtime refuses the asker, or
  sends a report this computer cannot read, `get` exits non-zero and the report kept stays as it was. `ping` exits 0
  whether the Runtime answers or not, and non-zero when the Runtime no longer accepts this pairing, a different computer
  answers at that address, or the two Astera versions cannot talk to each other. `--json` is described in
  [cli.md](cli.md).
- **From MCP.** `list_runtimes` and `get_runtime` say each Runtime's Astera version and platform as it last said them,
  and when this computer last reached it. They never carry the report.

### Expect extensions there

For each Runtime, choose which of this computer's extensions it should have too: tick them in the Extensions part of
its detail, or run `astera runtimes expect --id <runtime> --add <ids>` with ids from `astera ext list`. The list can be
set before the first report is read, and for a Runtime too old to report. `--add` refuses an id this computer does not
have; `--remove` also takes an id that is still in the stored list. An id that is no longer on this computer is left
out of what is shown and compared, but stays in the stored list: it comes back if the extension returns here, and
`--remove` clears it. An agent session can list the ids but not change them: taking one off the list hides what `get`
would say of it, as ignoring a finding does.

Each expected extension reads as missing, different, off, secret missing or same there:

- **missing:** it is not there.
- **different:** a skill, command or agent whose content differs from this computer's. Line endings and OS files
  (`.DS_Store`, `._*`, `Thumbs.db`, `desktop.ini`) do not count, so the same skill checked out on Windows and on macOS
  reads the same. It does not say which side is newer: updating it here makes every Runtime that expects it different
  until it is updated there.
- **off:** it is there but turned off, or not given to a provider this computer gives it to.
- **secret missing:** an MCP server with a stored secret here whose name its entry there lacks. Only names are
  compared.
- **same:** none of these.

Each state but same is a `runtime-missing-extension` finding, in Settings › Security & Access › Findings and
`astera agent-profiles audit`. It is read from the report kept on this computer, names the state and when that report
was read, and opens the Runtime's detail. A Runtime with expected extensions and no report kept gives a "Not read yet"
line instead. A Runtime that said, when this computer last reached it, that it runs an older Astera than this one is an
`outdated-runtime` finding. A new report shows in Findings the next time they are read. Ignoring a
`runtime-missing-extension` finding holds for that Runtime and extension even when its state changes, from missing to
different for example, and ignoring `outdated-runtime` holds for that Runtime through later versions.

Nothing installs from here. Install, update, turn on or add the secret on that computer, in its own Settings › MCP &
Skills. This computer never changes a Runtime's extensions, profiles, Rules or credentials.

### Who counts as an agent there

An MCP client or a CLI inside an agent session counts as an agent on the Runtime, as the same caller would on that
machine itself, and so does a client that does not say which it is. The Astera app and the command line in a person's
own shell are a person. The CLI knows it is in an agent session from `ASTERA_SESSION` or `ASTERA_GATEWAY_TOKEN`.

An agent controller meets every rule an agent meets on the Runtime itself. It cannot start work as a profile that runs
without permission checks while the Runtime's own "Run agents without permission checks" is off, answer a permission
request, or type into a terminal that waits at a permission prompt or a question. It cannot read the report either:
that answers a person only, and an agent controller gets `RUNTIME_PERMISSION_DENIED`.

An older Astera CLI, from before this release, cannot say whether it runs in an agent session, so it counts as an agent
until you update Astera on the computer that CLI runs on; its refusals say so.

On the Runtime, Settings › Remote Runtimes › This computer shows each paired controller's surface (app, CLI or MCP),
its Astera version and when it was last seen.

### A sandboxed session only reads a Runtime

A sandboxed session can only read a Runtime. From a session Astera runs in a sandbox, `astera --runtime …` and the MCP
tools given a `runtimeId` read as usual, but a command that starts or changes work there is refused on this computer
before anything is sent, and so is every `files` command, a read included: the sandbox decides what the session
reaches, and the Runtime's files are past it. When this computer's Host cannot say whether the session is sandboxed, it counts as
sandboxed, and so does an `ASTERA_SESSION` that names a session the Host does not hold. An MCP server whose client
passed it neither `ASTERA_SESSION` nor `ASTERA_GATEWAY_TOKEN` cannot tell which session it serves, so it refuses every
remote change: send the change with `astera --runtime <id|name> …` from the session's shell instead. A shell with
neither variable is a person's own and is not limited.

This rule guards against accidents and defaults. An agent that clears its environment, or speaks the remote protocol
with the pairing's token directly, is not stopped by it, so it is not a hard boundary. Only revoking the pairing stops a
controller you no longer trust.

### What it does not do

- It installs, updates, turns on or removes nothing on a Runtime, and edits none of its profiles, Rules or
  credentials.
- It reads nothing in the background: a report is read when you open Settings › Remote Runtimes or Findings, press
  Refresh, or run `astera runtimes get`.

## Phones (not released yet)

The Astera phone app is not released yet. The computer's side of it is here first: until the app is out, a release shows
no page for it in Settings, and `astera phones` answers only with `ASTERA_PHONES=1` in the environment. What follows may
still change.

A phone connects straight to the computer that does the work, over the same private network and the same port as a
controller. There is no Astera server between them, so away from home the phone needs a VPN or Tailscale.

It has a switch and addresses of its own. Letting phones in lets no computer in: other computers still cannot connect
unless Remote is on too, and then only at their own address, which stays as it was. A phone cannot reach `127.0.0.1`, so
phones get the computer's private addresses (Wi-Fi, LAN or Tailscale). When one address is gone, because a laptop is on
another network, the others are served all the same, `127.0.0.1` for computers paired over SSH among them, and Astera
tries that one again.

Choose two of them, the one at home and Tailscale's, and a phone finds the computer in both places. The first time phones
are let in, Astera takes the first private address and Tailscale's when there is one; change them in Settings or with
`astera phones on --listen 192.168.0.10,100.64.0.5`. The QR code names them all, and a phone learns them again at every
sign-in, so one you add later needs no new QR code. The phone goes first to the address that worked last, and tries the
next beside it when that one says nothing for a moment.

```text
astera phones on
astera phones pair
astera phones approve 482190 --project shop-api --allow reply,approve
astera phones status
astera phones set --id <phone> --allow none
astera phones revoke --id <phone>
astera phones off
```

`pair` draws a QR code that works once and for two minutes. The phone that reads it shows six digits, and so does this
computer. **Compare them before you approve**: other digits are another phone's. Nothing is paired until a person
approves it here, in Settings or with `approve`.

The phone makes its key in its own secure store and sends only the public half. It pins this computer's key from the QR
code and signs a fresh challenge at every sign-in, so nothing kept on the computer can be used to sign in as the phone. A
phone that is not used for 30 days is unpaired.

A phone sees the projects you choose and no others: their Jobs, Runs, sessions, changes and results. It may do nothing
else until you allow it.

You choose among the projects you have opened in Astera on this computer, whether or not they have a Job. One whose folder
is gone is marked in Settings: nothing can be started in it, so it can only be taken away from a phone.

| `--allow` | What the phone may do |
|---|---|
| `reply` | Send a message to a session. A Claude or a Codex terminal takes one only while it waits for its next message. There, a message that starts with `!` or `/` is a command and needs `approve` too |
| `approve` | Answer permission requests and questions. A command it allows runs at once on this computer |
| `control` | Stop and resume a Run, stop a session or its turn |
| `start` | Start a session in a chosen project, or a Job that is there |

`--names-only` sends the phone names and states only: no code, conversation or log. A phone never gets a terminal, never
edits a file (it reads pictures and videos only), and never changes settings, accounts or other pairings. It cannot name
a folder, nor ask for a session without permission checks: whether a session asks first is this computer's own setting.

A change to what a phone may do closes its connection, and it signs in again with the new rules. `revoke` closes it for
good. What a phone asked to change is in the Host's log, by phone, command and result, never with a text. `astera phones`
is refused inside an agent session, and to MCP clients and paired computers: letting a phone in is for a person.

## Keep it running: OS recipes

`astera runtime serve` keeps exactly one Host running on this profile while Remote is on and restarts a Host that
crashes (after 1, 2, 5, then 30 seconds). It exits 0 when it is stopped (SIGTERM, Ctrl+C); 75 when an update begins
while it runs (the app writes an update hold and retires the Host) or its Host left for a newly installed version, so
nothing of the old version stays open and its supervisor starts the new one; and 78 when this machine cannot start a Host
at all (Astera's command line was never set up there), or when a newer version wrote the records
([Upgrading and going back](#upgrading-and-going-back)). A `serve` started during an update waits for it to finish. It
never turns Remote on by itself: run `astera runtime start` once, on Linux after the service is on. Each recipe below
starts `serve` and starts it again after any exit but 0 and 78.

`serve` starts a Host only when none answers. One that already runs when a recipe is turned on is watched, not replaced:
it keeps the `PATH` it was started with until it ends. End it with `astera host stop`, and `serve` starts its own within
ten seconds.

On a Runtime supervised this way, run `astera runtime stop` before `astera host stop`: while Remote is on, `serve`
starts a new Host after a stop.

### Windows

A logon task for your own user that runs a small PowerShell script around `astera runtime serve`. Save the script as
`%LOCALAPPDATA%\astera\runtime-serve.ps1`:

```powershell
param([string]$Astera = "$env:LOCALAPPDATA\astera\bin\astera.cmd", [string]$Hold = "$env:APPDATA\astera\host\update-hold")
while ($true) {
  # An update in progress: start nothing until its hold ends, so no file of the old version is held.
  if (Test-Path $Hold) {
    $until = (Get-Content $Hold -Raw | ConvertFrom-Json).until
    if ($until -gt [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()) { Start-Sleep 10; continue }
  }
  # Astera's command line is gone (uninstalled, or turned off in Settings): stop rather than retry.
  if (-not (Test-Path $Astera)) { exit 1 }
  & $Astera runtime serve
  # 0: stopped on purpose. 78: a configuration no restart changes. Anything else (75 after an update, a crash): again.
  if ($LASTEXITCODE -eq 0 -or $LASTEXITCODE -eq 78) { exit $LASTEXITCODE }
  Start-Sleep 5
}
```

Then register the task, in PowerShell:

```powershell
$script   = "$env:LOCALAPPDATA\astera\runtime-serve.ps1"
$action   = New-ScheduledTaskAction -Execute 'powershell.exe' `
            -Argument "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$script`""
$trigger  = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) `
            -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName 'Astera Runtime' -Action $action -Trigger $trigger -Settings $settings
```

The script is the restart: Task Scheduler's own "restart on failure" does not restart a task whose program exits with
an error code. `astera.cmd` runs from the app's install folder, so the script waits out an update's hold and `serve`
leaves when one begins: the installer then finds no Astera program running. A task for your own user needs no
administrator. A task that runs before you log in (the "run whether the user is logged on or not" kind, S4U) needs an
administrator to register, so this recipe starts at login. Measured on Windows 11 with a standard user: the task
registers and runs with no window; `serve` brought a killed Host back within 20 seconds and the loop a killed `serve`
within 12; the script waited out a hold, ran again after a 75, and stopped at 0, at 78 and when `astera.cmd` was gone.

To remove it, unregister the task first (`Unregister-ScheduledTask -TaskName 'Astera Runtime'`), then delete the script;
do this before you uninstall Astera or turn its command line off.

### macOS

A LaunchAgent that runs `astera runtime serve`, `~/Library/LaunchAgents/run.astera.runtime.plist` (replace `you` with
your user name):

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>run.astera.runtime</string>
  <key>ProgramArguments</key>
  <array><string>/Users/you/.local/bin/astera</string><string>runtime</string><string>serve</string></array>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>/Users/you/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
</dict>
</plist>
```

```text
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/run.astera.runtime.plist
```

A LaunchAgent runs once you log in. Claude keeps its sign-in in your login keychain, which is locked until you log in,
so Claude sessions and workers on a macOS Runtime start only after a login. `PATH` must include the folders `claude`
and `codex` are installed in. Remove it with `launchctl bootout gui/$(id -u)/run.astera.runtime` and delete the file.

This recipe has not been measured on a Mac yet; the Windows and Linux ones have.

### Linux

The Host package's deb installs this unit at `/usr/lib/systemd/user/astera-runtime.service`, running `/usr/bin/astera
runtime serve`: give its `PATH` the folders of `claude` and `codex` with `systemctl --user edit astera-runtime` (an
`[Service]` section with its own `Environment=PATH=...` line), then enable it as below. The tarball carries it as
`share/systemd/astera-runtime.service`, to copy into `~/.config/systemd/user/`. Otherwise, a systemd user unit,
`~/.config/systemd/user/astera-runtime.service`:

```ini
[Unit]
Description=Astera Runtime

[Service]
ExecStart=%h/.local/bin/astera runtime serve
Restart=on-failure
RestartSec=5
RestartPreventExitStatus=78
Environment=PATH=%h/.local/bin:/usr/local/bin:/usr/bin:/bin

[Install]
WantedBy=default.target
```

```text
systemctl --user daemon-reload
systemctl --user enable --now astera-runtime
loginctl enable-linger $USER      start it at boot, before you log in
astera runtime start              once: the service starts the Host within seconds
```

In this order the Host is the service's from the start. A Host started before the service keeps the `PATH` it was started
with, whatever the unit says, until it ends: run `astera host stop`, and the service starts its own.

A user unit does not read your shell's profile: add to `PATH` the folders `claude` and `codex` are installed in (the
npm global folder, for example), or they are not found; the Host and its workers get exactly this `PATH`. Remove it with
`systemctl --user disable --now astera-runtime` and `loginctl disable-linger $USER`.

Measured on Ubuntu 22.04 with systemd: with linger on, the unit started at boot with no one logged in; systemd brought a
killed `serve` back (`Restart=on-failure`) and `serve` brought a killed Host back within 20 seconds; a Windows
controller paired with it listed its project, and each file's diff matched `git diff` on the Runtime, case-only
renames and Unicode names included.

## When the Runtime sleeps, reboots or the link drops

Work on the Runtime does not depend on this computer: a Job, a session, a run or a terminal there goes on whatever
happens to the link. What changes is what this computer can see.

- **The link drops** (Wi-Fi, a VPN, this laptop asleep). The app's screens of that Runtime keep the last state they
  read, marked as not current, and editing waits. While one of its projects or tabs is in view the app asks again every
  10 seconds, and everything attaches again by itself when the Runtime answers: a terminal shows the output in between,
  and a chat and a run's console go on from where they were. A change that was on its way is never sent twice
  ([When an answer is lost](#when-an-answer-is-lost)). After **Disconnect** nothing is asked until you reconnect.
- **Over SSH.** The `ssh` behind each link to a Runtime is started with `ServerAliveInterval=15` and
  `ServerAliveCountMax=3`: something crosses the link every 15 seconds, so a router or firewall that drops idle
  connections does not drop this one, and a link that died without a word is noticed after about 45 seconds and treated
  as dropped. They are passed on the command line: your own SSH configuration does not need them.
- **The Runtime sleeps.** A sleeping computer runs nothing: its Jobs, sessions and runs stand still until it wakes, and
  the controller sees a dropped link meanwhile. Turn sleep off on a computer that is meant to work unattended.
- **The Runtime reboots.** Everything that was running there ended with it. When the Host is back depends on how the
  Runtime is kept running ([Keep it running: OS recipes](#keep-it-running-os-recipes)): with the `astera-runtime` unit
  enabled and `loginctl enable-linger` set, at boot with nobody logged in; without lingering, when its user logs in;
  with no service, after `astera runtime start` or when the app is opened there. With Job Continuity on there
  (`astera settings get`), Jobs that were interrupted resume by themselves when the Host is back; with it off they wait
  for you. Terminals, runs and live terminal sessions do not come back: start them again. A Runtime that was shut down
  with **Turn off Astera** stays off through a reboot, until `astera runtime start`.
- **This computer sleeps, or the app closes.** Nothing on the Runtime changes. When the app is back it reads the
  Runtime's state as it is now, and its tabs attach again.

## Security

- The Runtime listens with a TLS key made on that machine; a controller pins its fingerprint at pairing and refuses a
  different key from then on.
- Each controller has its own token, kept owner-only on both sides, never printed, never in an argument or the
  environment. Revoking it closes its connections at once.
- A controller reads and changes Jobs, Runs, Tasks and sessions by their ids, and reaches files only inside a project
  registered on the Runtime (`files`): by a path relative to that project, checked on the Runtime against the real path
  on every call, so a link out of the project, `..` and `.git` in any case are refused, list, read and write never
  name a link's target, and a name is taken only as its folder lists it (another case, or a Windows short name, is
  not found). A read-only pairing lists, reads, searches and finds files and reads a project's changes; writing needs full
  control, and a write lands only on the revision the controller read, checked again just before the file is
  replaced (a program on the Runtime that writes the file between that check and the replace is not seen). A folder that
  is swapped for a link out of the project while a file in it is written, renamed or removed does not lead the act
  outside: a Runtime on Linux acts in the folder it checked, whatever stands in its place, and one on macOS or Windows
  looks again right before the act, which leaves the moment between that look and the act. A
  controller that does not say it is a person (an MCP client, a CLI in an agent session, an older CLI) gets no
  credential file, such as `.env` or a private key. It has no command to run a shell on the Runtime. A Run's changed
  files and diffs come from git, by file ids the Runtime gave.
- A log and a diagnostic file go to a person with full control, never to a read-only pairing, an agent or a client that
  does not say it is a person. A log is asked for by a name from a fixed list, never by a path, and its secrets are taken
  out before it leaves the Runtime ([Logs and diagnosis](#logs-and-diagnosis)).
- Two reads make the Runtime do a little work for a person at a paired computer, a read-only pairing included. An
  agent, or a client that does not say it is a person, is refused both. The person's computer may ask for the length,
  size and codec the Runtime's own `ffprobe` reads from a video or image of a registered project, under the same file
  rules as a read, and only for a regular file. The file's extension decides how `ffprobe` reads it, and it is told to open local files only and to
  follow no reference inside the file, so a file cannot make it open another file. A probe is stopped after five
  seconds, runs two at a time at most, and its answer is the few facts named above, never the program's own output.
  And it may ask which file of a registered project a printed path names: the answer is that file's path inside the
  project or nothing, never one outside it, and never a credential file.
- The credential-file rule is as strong as the person and agent distinction: a controller says what it is at sign-in,
  and every client on the controller's computer shares the pairing's token. It stops an MCP client or an agent that says
  what it is, not a hostile process holding the token. A sandboxed session's refusal is made on the controller's
  computer only.
- A call larger than one frame (1 MiB), such as a large file written or a long message, is refused on the controller
  before it is sent (`INVALID_ARGUMENTS` with `details.code: REMOTE_CALL_TOO_LARGE`), so the connection and the other
  calls on it stay.
- **Full control is the Runtime user's power.** A full-control controller starts agents and terminal sessions there and
  types into them, and those run any command the Runtime's user can, in any folder that user can reach. Pair with full
  control only a controller you would trust with that user account; the rest keep the read-only default.
- Logs on both sides never carry tokens or pairing codes. Terminal output is not logged either, with one exception:
  when a session ends with an error within 30 seconds of its start, the last 400 characters of its screen go into
  that computer's Host log with secrets removed, so that a session that dies as it starts says why. A diagnostic file
  leaves them out. A remote
  terminal's screen and a remote run's output are never logged, not even then.
- **What the report never carries.** A Runtime's report never carries secret values, tokens or keys; paths, command
  lines, an MCP server's command, arguments, folder or URL, environment values, Rule text or the Gateway's error text;
  or account labels and config folders beyond what `accounts list` gives. A probe's own words, which can name a path,
  stay in the Runtime's Host log; only its code crosses. Values stay on that computer. Astera never copies them.
- Astera copies no secret, login or credential between computers, in either direction, so there is no replication to
  approve. Each machine keeps its own, signed in there.
- A controller's Job reads leave out which controller made a Job and whose revoke paused it, so one controller never
  sees another's pairing.
- The sandboxed session rule above is a guard against accidents, not a boundary against a hostile controller. Revoke a
  pairing you no longer trust.
- Connections that have not signed in have a budget of their own, and few from one address, so sockets that say nothing
  cannot hold paired controllers off. One pairing holds at most twelve connections at once, and a controller closes a
  connection it has not used for two minutes, so idle agent sessions with Astera MCP do not hold them. More than 32
  sockets from one address are dropped before TLS, which the controller reports as `RUNTIME_OFFLINE`.
- A controller that asks and never reads its answers is closed: once its output has not moved for 45 seconds, or when
  answers waiting for every controller pass their budget and it holds the most. An answer that cannot be sent for that
  budget is `RUNTIME_BUSY` for a read, and `RUNTIME_OUTCOME_UNKNOWN` for a change, which ran: ask again with the same
  request id to read its answer.
- `astera runtime start`, `astera runtime pair` and `astera projects add` are refused inside an agent session Astera
  started (`ASTERA_SESSION` is set): opening this machine to the network is for a person, at their own shell or in the
  app.
- `astera runtime status` and `astera runtime clients` carry `health`. `burnedCodes` counts pairing codes that wrong
  guesses used up since the Host started: if it is not 0 and you did not mistype, someone who can reach the port is
  guessing. `unsavedRevocations` names controllers revoked here whose revocation could not be written to disk yet; the
  Host keeps trying, and they stay refused meanwhile, but a Host restart before it lands would let them back in.

## When an answer is lost

A command that changes something carries a request id. If the connection drops before its answer comes back, the
controller reconnects (waiting 1 s, 2 s, 5 s, 10 s, then 30 s, with jitter) and sends the same command again with the
same id, marked as a retry. The Runtime then answers with what the first attempt did, and never runs it twice. When it
cannot say (the first attempt never arrived, or the Runtime restarted since), the answer is `RUNTIME_OUTCOME_UNKNOWN`:
list the newest Jobs or runs on that Runtime before trying again.

A save in the app says so too, and the tab stays unsaved. The file is read again at once, or as soon as the link is back.
When it holds the text of that save, it is taken as saved, the message goes, and only what you typed since is left to
save. When it does not, the app says that the file is unsaved, and nothing is saved until you save it.

## Revoke and remove

- On the Runtime: Unpair beside a controller in Settings › Remote Runtimes › This computer (on or off), or list
  them with `astera runtime clients` and unpair one with `astera runtime revoke --id <clientId>`. Its next command
  is refused with `RUNTIME_AUTH_FAILED`, and its open connections close.
- **Scheduled Jobs.** Revoking a controller's pairing also pauses the scheduled Jobs it made, as a person's pause
  does: their open workers end, and a fire already running stops. The Runtime's Jobs view says "Paused: made from
  {name}, which was unpaired". Only a person on the Runtime can resume them, in the Astera app there or at that user's
  own shell. Every controller, and an agent on the Runtime itself, is refused resuming, running, starting or deleting
  such a Job, starting a worker or reopening a Task of it, and `runs resume` and `runs reconverge` on it.
- The revoke's answer says how many scheduled Jobs it paused, and how many scheduled Jobs on the Runtime have no maker
  on record. Every Job made from this release on records who made it, a controller or the Runtime itself, so only Jobs
  made before this release have no maker. None is guessed: they are counted and left as they are, paused or not, so
  review them on the Runtime. Jobs made on the Runtime itself are never paused by a revoke, and are not counted.
- A Job with a worker held by `worker-retain` is not paused, and the answer and the Host log name it: release the worker
  and pause the Job yourself. A Job whose worker is still starting is named too, and its pause is tried again once
  after the start window, about two minutes. If that retry also fails, or the Host restarts before it, the Job keeps
  its schedule until you pause it; the Host log names the Job, so pause it by hand.
- Sessions the controller started and its Jobs without a schedule keep running, as a disconnect leaves them. The
  person on the Runtime can stop them.
- On the controller: `astera runtimes remove --id <runtimeId|name>`, or Remove in Settings › Remote Runtimes, forgets
  the Runtime here. It does **not** revoke the pairing on the Runtime.
- Turning off (in Settings › Remote Runtimes › This computer, or with `astera runtime stop`) stops listening and
  spends any pairing string not used yet. Pairings stay, the Host and its Jobs keep running.

## Troubleshooting

- **`RUNTIME_OFFLINE`.** Check that the Runtime machine is on and reachable at that address (`ping`, your VPN's
  status), and that `astera runtime status` there says the Gateway listens. A Runtime listening on `127.0.0.1` is not
  reachable from another machine: start it with `--listen` on its LAN or VPN address.
- **`RUNTIME_DISCONNECTED`.** You disconnected this computer from that Runtime. Nothing is wrong there and nothing
  is dialled: reconnect it with `astera runtimes reconnect --id <name>`, or with Reconnect on its row in the app's
  Settings.
- **`RUNTIME_IDENTITY_CHANGED`.** The machine at that address is not the one you paired, or its profile was replaced.
  If you trust the change, remove the Runtime and pair again with a new string.
- **`RUNTIME_AUTH_FAILED`.** The Runtime revoked this controller, or its profile lost the pairing. Pair again.
- **A pairing string is refused.** It works once, for 10 minutes, and five wrong tries burn it. Run
  `astera runtime pair` again, with `--full-control` if this controller is to change things there.
- **You cannot tell why.** Read the Runtime's log, also while Astera there is off, or save a diagnostic file for whoever
  helps: [Logs and diagnosis](#logs-and-diagnosis).
- **Something is missing on a new Runtime.** `astera runtime status` there lists its checks, each `warn` and `fail` with
  the line that fixes it: the terminal module, settings, accounts, where `claude`, `codex` and `git` are looked up, the
  service, the sandbox, and the running Host's version.
- **The Runtime does not come back after a reboot.** Check the OS recipe: the task, LaunchAgent or unit exists and
  runs `astera runtime serve`, and Remote is on (`astera runtime status`).
- **Sessions or workers fail to start on the Runtime.** Sign the Runtime's accounts in there, in the Astera app or with
  the `signIn` line `astera accounts add` gave; under a service, `claude` and `codex` must be on the recipe's `PATH`.
- **A Run says `BLOCKED`.** A worker waits on its own screen for a person: `runs get` says at what. See
  [Set up a Runtime with no desktop](#set-up-a-runtime-with-no-desktop).
- **`RUNTIME_CAPABILITY_MISSING` for a newer feature.** The Runtime runs an older Astera; update it there.

## Error codes

| Code | Exit | Meaning |
|---|---|---|
| `RUNTIME_NOT_FOUND` | 4 | no paired Runtime has that id or name, or a name matches two; for a remote terminal, the pty is not on the Runtime any more |
| `RUNTIME_OFFLINE` | 3 | the Runtime could not be reached |
| `RUNTIME_DISCONNECTED` | 6 | this computer disconnected from the Runtime on purpose; nothing dials it until it is reconnected |
| `RUNTIME_AUTH_FAILED` | 5 | the Runtime does not know this controller: revoked, or never paired |
| `RUNTIME_IDENTITY_CHANGED` | 5 | the Runtime's key is not the one pinned at pairing |
| `RUNTIME_PROTOCOL_MISMATCH` | 9 | the two machines speak different remote protocols; update the older |
| `RUNTIME_CAPABILITY_MISSING` | 9 | the command has no remote form, or that Runtime cannot do it |
| `RUNTIME_BUSY` | 6 | too many connections or calls in flight on the Runtime; try again shortly |
| `RUNTIME_PERMISSION_DENIED` | 5 | a read-only pairing asked for a change; pair again with `astera runtime pair --full-control` on the Runtime. Or an agent controller asked for the report, which answers a person only |
| `RUNTIME_OUTCOME_UNKNOWN` | 6 | an answer was lost and the Runtime cannot say whether the change ran |
| `REMOTE_TIMEOUT` | 7 | no answer in time; the command may still finish |
| `REMOTE_REPLY_TOO_LARGE` | 1 | the answer was over 64 MiB |

The code is in `error.code` of the envelope; read it from there, never from the sentence. `RUNTIME_PROJECT_NOT_FOUND`,
`RUNTIME_ACCOUNT_NOT_FOUND` and `REMOTE_OPERATION_CONFLICT` are reserved names this version does not send: a missing
project or account, or a refusal because of the Runtime's state, comes back with the Runtime's own error.
