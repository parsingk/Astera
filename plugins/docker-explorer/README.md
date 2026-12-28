# Docker Explorer

An official Astera plugin: see this computer's Docker context, containers, images and Compose projects, with inspect,
logs and stats, and start, stop or restart a container, or run Compose up and down, after you approve the exact command.

## What it does

- Shows the Docker context in use and its endpoint at the top, says whether that endpoint is this computer, and names
  `DOCKER_HOST` or `DOCKER_CONTEXT` when Astera's Host was started with one set. Docker's and the engine's versions
  beside it.
- **Containers**: every container, grouped by Compose project, with a state filter (Running, Stopped, Paused, All) and
  a search by name, image or project. Pick one to see:
  - **Inspect**: `docker inspect`, with secrets masked (see What is masked).
  - **Logs**: the last 500 lines with timestamps; **Follow** streams new lines until you turn it off, pick another
    container, close the panel or the plugin stops. The panel keeps the last 5,000 lines.
  - **Stats**: CPU, memory, network, disk and processes, refreshed every 5 seconds while you look at them.
- **Images**: repository and tag, id, size, when it was made.
- **Compose**: the Compose files in the open project's folder (`compose.yaml`, `compose.yml`, `docker-compose.yaml`,
  `docker-compose.yml`), each with Up and Down; and the Compose projects Docker knows, the ones whose files are in the
  open project marked "this project".
- **Actions**: Start, Stop and Restart a container; Up and Down a Compose file or project. Each one is approved first:
  the panel shows the exact command (`docker --context desktop-linux stop 0b06a13e…`), the context and its endpoint, and
  what it does, and runs nothing until you click Run. Its output streams into the panel, **Cancel** stops it while it
  runs, and the panel says how it ended. An approved action runs to its end even if you close the panel: only Cancel,
  its time limit or turning the plugin off stops it.
- **Agent tools** (see that section): agents read the containers, images, inspect and logs of a context you allow for
  them, and ask for actions you run on a card in the panel; the panel lists what they asked.
- **Where things open**: in the sidebar a click on a container opens it in a tab of its own (Inspect, Logs, Stats); the
  lists, the actions and their output stay in the sidebar. The whole panel side by side opens as a tab from the command
  "Open Docker Explorer" or the button on the sidebar's title row. On an Astera older than 1.5.12 the sidebar draws it all.
- Speaks English, Korean, Japanese and Spanish, following Astera's language.

## What it does not do

- It removes no image, no volume and no container on its own: no `rm`, `rmi`, `volume rm` or `prune`. The one action
  that removes containers is Compose Down, which removes the project's containers and networks and keeps its volumes
  (it is never given `-v`, `--volumes` or `--rmi`), and its approval says so. Compose Up, as Compose does, recreates a
  running container whose configuration or image changed (its writable layer goes with it), and its approval says that.
- A Compose Down of a listed project uses the project's Compose files when every one of them is on this computer;
  otherwise it goes by the project's name alone, run in an empty folder, so no stray Compose file is taken for it.
- It pulls and builds nothing on its own. Compose Up does what Compose does by default: it pulls images that are
  missing and builds services that have `build:` and no image yet. Its approval says so.
- It has no shell into a container and runs no `exec`.
- It does not read Astera's run configurations. It links to them through what Docker records: Astera's Compose run
  configuration runs a Compose file in your project, and Docker labels the project it starts with that file, so the
  project shows here marked "this project".

## Trust level

Docker Explorer is **trusted code**: it has a host program, which runs the `docker` command as you. On many systems,
being able to use Docker amounts to full control of the computer (a container can mount any folder and run as root).
Astera says so when you install it, and the panel says so at the top. The permissions below are what the plugin asks
Astera for, not a limit on what its host program could do.

What the host program does: it runs `docker` with a list of arguments and never through a shell, checks every value
the panel sends before it reaches a command (a container is named by its 12 to 64 hex digit id, a Compose project by a
lowercase name, a Compose file must be one of the four names inside the open project after following links), gives
every call a time limit, and ends the whole process tree it started when it stops one.

## What it asks for, and why

| Permission | Why |
|---|---|
| `panels.register` | its panel |
| `commands.register` | the command "Open Docker Explorer" |
| `workspace.read` | the open project's folder, for its Compose files and to mark its Compose projects |

It asks for no network, file or secret permission: everything comes from the `docker` command its host program runs.
It declares one capability, `agent-tool`: Astera lists its tools to agents (see Agent tools). It needs Astera 1.5.7 or
newer.

## Which computer

The plugin acts on the computer its Astera Host runs on, with that computer's Docker context. A context whose endpoint
is not this computer (`ssh://`, or `tcp://` to an address that is not loopback) is named in the header, and every action
on it asks a second time, naming the address. A project whose folder is not on this computer (one on another Runtime)
is said to be elsewhere, and its Compose files are not offered.

Every action is pinned to the context you saw when you approved it (`--context <name>`), and refused when the current
context's name or endpoint has changed since ("the Docker context changed"): nothing runs, and you look again.

## What is masked

- Inspect shows every environment variable as `NAME=••••`, keeping its name.
- Label values and log driver options (a `splunk-token`, say), in inspect, whose name looks like a secret (it holds
  `pass`, `pwd`, `secret`, `token`, `key`, `auth` or `credential`, any case) are `••••`.
- Command arguments that look like one, in inspect (`Path`, `Args`, `Cmd`, `Entrypoint`, the health check) and in a
  listed container's command: `--api-token=x` becomes `--api-token=••••`, and the argument after a bare `--requirepass`
  becomes `••••`, also inside a shell-form command line (`sh -c "redis-server --requirepass x"`, a health check's
  `CMD-SHELL`).
- Names are matched by part, so `monkey` counts as a key: masking too much is the safe side.
- Logs are shown as Docker gives them, and never kept by the plugin: a container that logs a secret shows it.

## Agent tools

Agents can call five tools through Astera (`list_plugin_tools` and `call_plugin_tool`, or `astera plugins call` from a
session's shell), on a Docker context you allow for them; each names a context, the current one when it names none.

- **Allow AI agents to use this context**, under the context bar, is kept with the context's endpoint as you saw it, and
  ends when that endpoint changes. A context whose endpoint is another computer says so under the switch. Agents then
  read that context at once, and what they read goes to their model provider.
- `containers` and `images` list them; `inspect` gives a container's inspect masked as the panel masks it; `logs` gives a
  container's last lines (200 unless it asks for 1 to 500, from a time on when it names one), stdout and stderr apart,
  their ends kept within 40,000 characters. Logs go as Docker gives them, apart from the credential shapes Astera masks
  in every answer. Every read is pinned to its context (`--context`).
- `action` asks for a start, stop or restart of a container, or a Compose up or down of a project, on a card in the
  panel showing who asked, the target, the context and its endpoint, the exact command and what it does. **Run** runs it
  as your own approved actions run (asking twice for a context of another computer); **Decline** refuses it. The agent
  hears that it finished, with the end of its output; or that nothing ran (declined, not approved in time, not run); or
  a failure when it ran and failed or was stopped part way (a non-zero exit, its time limit, Cancel). A card not decided
  within 10 minutes is refused. At Run, a context switched off, or whose endpoint or command changed since the agent
  asked, is refused, and an action Docker could not be read to run, or that does not start within about 2 minutes of
  Run, ends as not run. Astera shows a notice and a dot on the plugin's sidebar icon while a
  request waits. Contexts are this computer's, so every Docker panel shows every request.
- **Agent activity**, below the tabs, lists what agents asked of the plugin in this project (Astera keeps the last 200
  calls of 7 days).

## Limits

- Each read has 12 seconds (an Astera panel call has 15). Start, Stop and Restart have 2 minutes, Compose Down 5 and
  Compose Up 30. While an action runs, **Cancel** ends its command. A cancelled Compose Up leaves the containers it
  started so far running, and the panel says so; a cancelled Stop or Restart may still finish, since Docker was already
  asked.
- A long list is sent in pages that fit one message; inspect is cut, and says so, past 50 KB.
- A container that logs faster than the panel can take keeps the newest lines, and the panel says how much it skipped.
- Logs and actions run in the plugin's host program and report to the panel that started them. A log follow ends with
  its panel: the panel renews it every 10 seconds, and one not renewed for 30 seconds (the panel closed, or crashed) is
  stopped. A panel in a hidden window (Astera minimized) says so, and its follows are kept 2.5 minutes, since Chromium
  then wakes its timers only once a minute. An approved action is not stopped with its panel: it runs to its end within
  its time limit, and the lists show its result the next time you look. Turning the plugin off stops every one at once.
- A listed field (a container's command, its ports) is cut at 2,000 characters.

## What was verified, and against what

On 2026-12-05, on Windows with Docker Desktop 4.38.0 (Docker 27.5.1, context `desktop-linux`), from a development build
of Astera on a scratch profile, with a container and a two-service Compose project made for the run from the local
`ubuntu:24.04` image and removed after it (every other container and network on the computer checked unchanged):

- the panel in the sidebar and as a tab, in Korean and in English; the context, its endpoint and "this computer";
- the container list, its grouping, filter and search; inspect with an environment password masked; logs, Follow and
  its process ending when Follow is turned off; stats refreshing;
- Stop, Start and Restart, each approved with its exact command; Cancel on the approval leaving the container as it
  was; Cancel while a 10-second Stop ran ending its command;
- the project's Compose file, Up (its output streaming, the project marked "this project") and Down (containers and
  network removed);
- a follow's process stopped about 25 seconds after its panel was made to crash, about 22 seconds after its panel was
  closed (the 30-second renewal), and at once when the plugin was turned off; an approved 10-second Stop ran to its end
  after its panel was closed;
- a password inside a shell-form command (`sh -c '… --requirepass …'`) masked in inspect;
- updating the plugin with its panels open, and removing it with its data.

On 2026-12-06, agent tools, with a `busybox:1.36` container made for the run (its environment holding a secret) and
removed after it with its image (every other container, network, image and volume checked unchanged). The plugin's host
program with the real `docker` command, called as Astera calls a tool (11 checks, all passed): a context not allowed
refused, the panel's allowance, the containers and images listed, inspect with the secret masked, the logs read, a stop
run from its card and the container exited, a start declined and then run, and an allowance whose endpoint no longer
matched refused. Then through a development build of Astera on a scratch profile: the switch, a stop waiting on its card
and run there, a start and a restart declined, the notice and the sidebar dot, and the activity list, in Korean with Umbra
and in English with Sirius. A context on another computer, and its warning under the switch, were not checked on a real
Docker: none was made on this computer.

Checked only against a stand-in for the `docker` command, not a real one: Docker not installed, its daemon not running
(stopping it would have stopped other projects' containers), permission denied (on Linux, and on Windows for a user
outside `docker-users`), `DOCKER_HOST` and `DOCKER_CONTEXT`
set, a context on another computer and its second approval, a context changed between approval and run, refused
input, output that is not JSON, a flood of log lines, and a minimized window's longer renewal.

## License

Apache-2.0. See [LICENSE](LICENSE).
