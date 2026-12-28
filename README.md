<div align="center">

<img src="assets/banner.jpg" width="640" alt="Astera: build beyond the stars" />

**Keep your coding agents working while you are away.**

**Guide: [astera.run](https://astera.run)**

[![CI](https://github.com/parsingk/Astera/actions/workflows/ci.yml/badge.svg)](https://github.com/parsingk/Astera/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/parsingk/Astera?logo=github)](https://github.com/parsingk/Astera/releases/latest)
[![License](https://img.shields.io/github/license/parsingk/Astera?color=blue)](LICENSE)
![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-555)

[Guide](https://astera.run) · [Download](#install) · [What it does](#what-it-does) · [Documentation](#documentation) · [Report a bug](https://github.com/parsingk/Astera/issues/new)

**English** · [한국어](README.ko.md) · [日本語](README.ja.md) · [Español](README.es.md)

<img src="assets/hero.jpg" width="960" alt="Astera running four sessions in one window as a 2x2 grid (three Claude Code and one Codex, on two Claude accounts and a Codex one), with the accounts and the project history in the sidebar" />

</div>

## Supported agents

<div align="center">
<table>
<tr>
<td align="center" valign="top" width="160"><img src="assets/agents/claude-code.svg" width="48" height="48" alt="" /><br /><b>Claude Code</b></td>
<td align="center" valign="top" width="160"><img src="assets/agents/codex.svg" width="48" height="48" alt="" /><br /><b>Codex</b></td>
<td align="center" valign="top" width="160"><img src="assets/agents/antigravity.svg" width="48" height="48" alt="" /><br /><b>Antigravity</b></td>
<td align="center" valign="top" width="160"><img src="assets/agents/opencode.svg" width="48" height="48" alt="" /><br /><b>OpenCode</b></td>
</tr>
</table>
<table>
<tr>
<td align="center" valign="top" width="160"><img src="assets/agents/copilot.svg" width="48" height="48" alt="" /><br /><b>GitHub Copilot</b></td>
<td align="center" valign="top" width="160"><img src="assets/agents/grok-build.svg" width="48" height="48" alt="" /><br /><b>Grok Build</b></td>
<td align="center" valign="top" width="160"><img src="assets/agents/kimi-code.svg" width="48" height="48" alt="" /><br /><b>Kimi Code</b></td>
<td align="center" valign="top" width="160"><img src="assets/agents/qwen-code.svg" width="48" height="48" alt="" /><br /><b>Qwen Code</b></td>
</tr>
</table>
<table>
<tr>
<td align="center" valign="top" width="160"><img src="assets/agents/pi.svg" width="48" height="48" alt="" /><br /><b>Pi</b></td>
<td align="center" valign="top" width="160"><img src="assets/agents/deepseek-harness.svg" width="48" height="48" alt="" /><br /><b>DeepSeek Harness</b></td>
<td align="center" valign="top" width="160"><img src="assets/agents/hermes-agent.svg" width="48" height="48" alt="" /><br /><b>Hermes Agent</b></td>
</tr>
</table>

<sub><a href="docs/usage-guide.md#what-each-agent-supports">What each agent supports</a></sub>

</div>

Astera is a desktop app for your coding agents: Claude Code, Codex, Google Antigravity, OpenCode and seven more. It
puts many sessions side by side, moves a Claude Code or Codex session to your next account when it hits a usage limit,
runs multi-step Jobs across agents and checks them until they pass, and keeps the work going after you close the window.
It also opens projects that are on another computer.

## Install

Download the latest release from **[Releases](https://github.com/parsingk/Astera/releases/latest)**:

| System | File |
|---|---|
| Windows 10 or 11 | `astera-<version>-setup.exe` |
| macOS 13 (Ventura) or later | `astera-<version>-universal.dmg` |
| Ubuntu 22.04 / Debian 12 or later | `astera-<version>-x86_64.AppImage` or `astera-<version>-amd64.deb` |
| Linux server with no desktop | `astera-host_<version>_amd64.deb` or `astera-host-<version>-linux-x64.tar.gz` ([how to set it up](docs/remote-runtime.md#install-on-a-server-with-no-desktop)) |

Astera runs your coding agents rather than replacing them, so put at least one of them on your `PATH`:
[Claude Code](https://claude.com/claude-code), the Codex CLI, Google Antigravity, GitHub Copilot, Grok
Build, Kimi Code, Qwen Code, Pi, DeepSeek Harness, Hermes Agent or OpenCode. All but OpenCode can have several accounts, and the move to the next account at
a usage limit is for Claude Code and Codex. The [usage guide](docs/usage-guide.md#what-each-agent-supports) says what each agent supports. Once installed, the app
updates itself on Windows, and on macOS from 1.5.6.

- **macOS:** signed and notarized from 1.5.6. A Mac on 1.5.5 or earlier moves to 1.5.6 by hand once: the app offers
  the manual install when its update is refused, or download the dmg again.
- **Windows:** SmartScreen may warn on first run. Click **More info → Run anyway**. See the
  [code signing policy](docs/code-signing.md).
- **Linux:** give the AppImage the executable bit with `chmod +x astera-<version>-x86_64.AppImage`, or install the deb
  with `sudo apt install ./astera-<version>-amd64.deb` so its dependencies come with it.

## What it does

Each name links to the page that covers it step by step, most of them in the [guide](https://astera.run/guide.html).

### Sessions and accounts

| | |
|---|---|
| [Terminal or chat](https://astera.run/guide.html#sessions) | Sessions in split panes, each opened as the agent's own terminal or as a chat |
| [Several accounts](https://astera.run/guide.html#accounts) | Several accounts of every agent but OpenCode, each isolated in a folder of its own (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`). When a Claude Code or Codex session hits a usage limit, Astera reads the reset time and carries the conversation on to the next account |
| [Smart Resume](https://astera.run/guide.html#smart-resume) | Starts that next session from a compact checkpoint instead of replaying the whole conversation. Off by default |
| [Other agents](docs/usage-guide.md#use-the-other-agents) | Sessions of Antigravity, Copilot, Grok Build, Kimi Code, Qwen Code, Pi, DeepSeek Harness, Hermes Agent and OpenCode open the same way, on their own sign-ins, and History lists their past conversations. The [agent list](docs/usage-guide.md#check-your-agents-in-the-agent-list) shows which agents are installed and ready |
| [Model profiles](docs/usage-guide.md#start-opencode-on-a-model-profile) | Start OpenCode on a model from Ollama |
| [MCP & Skills](https://astera.run/guide.html#mcp-skills) | Set up MCP servers and skills once and share them across your accounts |
| [Agent profiles](https://astera.run/guide.html#agent-profiles) | Name a way of working: the accounts to roll through, the shared MCP servers to leave out, and how permissions are checked |

<div align="center">
<img src="assets/conversation.jpg" width="820" alt="The same four sessions read as chat threads in a 2x2 grid: three Claude Code and one Codex, on two Claude accounts and a Codex one, each pane with its own composer, model and reasoning effort, and the accounts and project history in the sidebar" />
<img src="assets/rolling-demo.gif" width="820" alt="Screen recording: a session hits a usage limit, Astera switches to the next account with the same conversation restored, and when there is nowhere left to go it says when it will resume" />
<p><a href="https://github.com/parsingk/Astera/blob/main/assets/astera-demo-rolling.mp4">▶ Full recording (28s)</a></p>
</div>

### Jobs

| | |
|---|---|
| [Jobs](https://astera.run/guide.html#jobs) | A graph of dependent tasks that run on Claude Code or Codex, with builds, tests and cross-vendor reviews as completion checks. With **Auto-fix until the checks pass** on, a failed check goes back to the worker for repair until it passes or the retry limit is reached |
| [Issue to pull request](https://astera.run/guide.html#github-lifecycle) | Start a Job from a GitHub issue and Astera carries it to a pull request whose CI is green and whose review found nothing blocking. Merging stays your call |
| [Orchestration](https://astera.run/guide.html#orchestration) | Hand an agent the goal with the `astera-orchestration` skill and let it coordinate the workers |
| [Reviewers and other agents](https://astera.run/guide.html#reviewers) | Choose, for the whole app, which agent reviews the work, and hand a Task to an agent you registered, such as OpenCode ([external workers](https://astera.run/guide.html#acp-workers)) |
| [Several computers](docs/remote-runtime.md#use-it-from-the-astera-app) | Spread one Job's tasks over this computer and the ones paired with it. Each result comes back as a branch, and when one computer drops off, the tasks on the others go on |
| [Checks from plugins](https://astera.run/guide.html#completion-plugins) | A plugin checks a Task's changes by your own rules and reports what it found |

<div align="center">
<img src="assets/jobs-demo.gif" width="820" alt="Screen recording: a job advancing through its dependency graph: a worker hits a usage limit and resumes by itself, both dependencies report, and the last task passes a validation and a cross-vendor review" />
<p><a href="https://github.com/parsingk/Astera/blob/main/assets/astera-killer-demo.mp4">▶ Full recording (30s)</a></p>
</div>

### While you are away

| | |
|---|---|
| [Scheduling](https://astera.run/guide.html#scheduling) | Run a session on a schedule: an interval, or a daily, weekly or monthly rule ([▶ recording](https://github.com/parsingk/Astera/blob/main/assets/astera-demo-schedule.mp4)) |
| [Slack](https://astera.run/guide.html#slack) | A notice when a turn finishes, a limit is hit or your input is needed, and your replies go back into the session |
| [Host](https://astera.run/guide.html#host) | A background process owns the sessions and Jobs, so they keep running after you close the window |
| [CLI](https://astera.run/guide.html#headless-cli), [MCP](https://astera.run/guide.html#mcp), [SDK](https://astera.run/guide.html#sdk) | The `astera` command, MCP and a TypeScript SDK drive the same Jobs from a terminal, CI, an agent or your own code |
| [Remote Runtime](https://astera.run/guide.html#remote-runtime) | Open a project that is on another computer, over SSH or your own LAN, VPN or Tailscale: its files, Git, terminals, runs, previews, sessions and Jobs all work there, with no Astera cloud in between |

### Workspace

| | |
|---|---|
| [Editor and files](https://astera.run/guide.html#workspace) | An editor, a file tree with git state, markdown preview, local history for deleted files, run configurations read from your build files, worktrees and pull requests, and Design Mode for pointing the agent at parts of your web page |
| [Git](https://astera.run/guide.html#git) | Your repository beside the agents working in it: the commit graph, staging by file, hunk or line, branches and tags, merge and rebase, stashes, blame and Git-flow. The panel follows an agent's edits and commits as they happen |
| [Search, problems and tests](https://astera.run/guide.html#workspace-search) | A command palette, go to file and find in files, opened from the search box in the title bar; problems from checks, reviews and language servers, and test results, in the bottom panel ([What's new](https://astera.run/guide.html#development-preview)) |
| [Agent browser](https://astera.run/guide.html#optional) and [agent app workspace](https://astera.run/guide.html#agent-app) | The agent opens your dev server's pages, or runs your desktop app out of your sight, and checks them itself |
| [Kubernetes](https://astera.run/guide.html#kubernetes) | The live cluster beside your manifests, pod logs, a shell in a container and port forwarding |
| [Plugins](https://astera.run/guide.html#plugins) | Connect Astera to your tools through notifications, events, Job sources and completion checks, and add agents, panels, tabs, sidebar views, status bar items and themes |
| [Creative Hub](https://astera.run/guide.html#creative-hub) | Accounts for the creative platforms your agents use, Higgsfield first, kept apart from your Claude Code and Codex accounts |
| [Security & Access](https://astera.run/guide.html#security-access) | A record of what agents' tool calls did, a [sandbox](https://astera.run/guide.html#sandbox) that keeps a session's work within its folder, and [findings](https://astera.run/guide.html#findings) on what needs your attention. The record and the sandbox are off by default |
| [Preferences](https://astera.run/guide.html#preferences) | Seven themes, a UI in Korean, English, Japanese and Spanish, shortcuts you can remap, and updates from GitHub Releases |

### How It Works

Understand a finished change without reading every file: what it does, what users will notice, its flow and the files
behind each step. Start the work with `/astera-task`. Off by default
([How It Works](https://astera.run/guide.html#how-it-works)).

<div align="center">
<img src="assets/how-it-works-demo.gif" width="820" alt="How It Works walkthrough: follow a task in progress, read its completed explanation and flow diagram, then select a step to see its reasoning and implementation files" />
</div>

## Documentation

**Using Astera**
- [Guide on astera.run](https://astera.run/guide.html): every feature, step by step
- [Everyday usage guide](docs/usage-guide.md): sessions, accounts, the other agents and what each supports, scheduling,
  files, previews, recovery and settings
- [How It Works](docs/how-it-works.md): record a task, read its explanation, follow the implementation
- [Job lifecycle](docs/jobs.md): tasks, worktrees, completion, merging and scheduled runs
- [Remote Runtime](docs/remote-runtime.md): projects, sessions and Jobs on another computer
- [Slack bot setup](docs/slack-bot-setup.md): creating the app, tokens and permissions

**Automating it**
- [The `astera` command](docs/cli.md): driving Jobs from a shell or CI
- [MCP](docs/mcp.md): letting an MCP client create, run and monitor Jobs
- [The SDK](docs/sdk.md): the TypeScript client for building on the Host

**Extending it**
- [Plugins](docs/plugins.md) and the [plugin registry](docs/plugin-registry.md): writing, installing and publishing plugins

**The project**
- [Releasing](docs/releasing.md) and the [code signing policy](docs/code-signing.md)

## Build from source

You need Node.js 22.12+ and a C++ toolchain for `node-pty`;
[CONTRIBUTING](.github/CONTRIBUTING.md#getting-started) lists it for each platform.

```bash
npm ci
npm run dev    # run in development
npm test       # Vitest
npm run dist   # package for this platform into dist-installer/
```

## Contributing

Issues and pull requests are welcome. [CONTRIBUTING](.github/CONTRIBUTING.md) covers setting up, where things live,
what to pick up first and the rules worth knowing. Run `npm run typecheck`, `npm test` and `npm run build` before
opening a pull request, as CI does. Report bugs with the form in
[Issues](https://github.com/parsingk/Astera/issues/new/choose), and security problems privately as
[SECURITY.md](.github/SECURITY.md) says.

## Sponsor

Astera is free and open source. If it is useful to you, you can support its maintenance and new features through
[GitHub Sponsors](https://github.com/sponsors/parsingk).

## Acknowledgements

- The cross-vendor orchestration model (a coordinator dispatching tasks to worker sessions through a local CLI,
  blocking questions, and ownership checks) takes its cues from [Orca](https://github.com/stablyai/orca)'s agent
  orchestration. The implementation here is our own.
- The Windows code-signing pipeline follows the fail-open SignPath flow Orca uses for its releases. See
  [docs/releasing.md](docs/releasing.md).

## License

[Apache License 2.0](LICENSE).
