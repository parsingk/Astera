<div align="center">

<img src="assets/banner.jpg" width="640" alt="Astera: build beyond the stars" />

**Keep Claude Code and Codex working while you are away.**

**Guide: [astera.run](https://astera.run)**

[![CI](https://github.com/parsingk/Astera/actions/workflows/ci.yml/badge.svg)](https://github.com/parsingk/Astera/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/parsingk/Astera?logo=github)](https://github.com/parsingk/Astera/releases/latest)
[![License](https://img.shields.io/github/license/parsingk/Astera?color=blue)](LICENSE)
![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-555)

[Guide](https://astera.run) · [Download](#install) · [What it does](#what-it-does) · [Documentation](#documentation) · [Report a bug](https://github.com/parsingk/Astera/issues/new)

**English** · [한국어](README.ko.md) · [日本語](README.ja.md) · [Español](README.es.md)

<img src="assets/hero.jpg" width="960" alt="Astera running four sessions in one window as a 2x2 grid (three Claude Code and one Codex, on two Claude accounts and a Codex one), with the accounts and the project history in the sidebar" />

</div>

Astera is a desktop app for Claude Code and Codex. It puts many sessions on many accounts side by side, moves a
session to your next account when it hits a usage limit, runs multi-step Jobs across both vendors and checks them until
they pass, and keeps the work going after you close the window.

## What it does

Each item links to its part of the [guide](https://astera.run/guide.html), which covers it step by step.

**Sessions and accounts**
- `claude` and `codex` sessions in split panes, each opened as a terminal or as a chat
  ([Sessions](https://astera.run/guide.html#sessions))
- Several accounts per vendor, each isolated in its own `CLAUDE_CONFIG_DIR` or `CODEX_HOME`. When a session hits a
  usage limit, Astera reads the reset time and carries the conversation on to the next account
  ([Accounts](https://astera.run/guide.html#accounts))
- Smart Resume, off by default, starts that next session from a compact checkpoint instead of replaying the whole
  conversation ([Smart Resume](https://astera.run/guide.html#smart-resume))

<div align="center">
<img src="assets/conversation.jpg" width="820" alt="The same four sessions read as chat threads in a 2x2 grid: three Claude Code and one Codex, on two Claude accounts and a Codex one, each pane with its own composer, model and reasoning effort, and the accounts and project history in the sidebar" />
<img src="assets/rolling-demo.gif" width="820" alt="Screen recording: a session hits a usage limit, Astera switches to the next account with the same conversation restored, and when there is nowhere left to go it says when it will resume" />
<p><a href="https://github.com/parsingk/Astera/blob/main/assets/astera-demo-rolling.mp4">▶ Full recording (28s)</a></p>
</div>

**Jobs**
- A Job is a graph of dependent tasks that run under either vendor, with builds, tests and cross-vendor reviews as
  completion checks. With **Auto-fix until the checks pass** on, a failed check goes back to the worker for repair until
  it passes or the retry limit is reached
  ([Jobs](https://astera.run/guide.html#jobs))
- Start one from a GitHub issue and Astera carries it to a pull request whose CI is green and whose review found
  nothing blocking. Merging stays your call ([GitHub](https://astera.run/guide.html#github-lifecycle))
- Or hand an agent the goal with the `astera-orchestration` skill and let it coordinate the workers
  ([Orchestration](https://astera.run/guide.html#orchestration))

<div align="center">
<img src="assets/jobs-demo.gif" width="820" alt="Screen recording: a job advancing through its dependency graph: a worker hits a usage limit and resumes by itself, both dependencies report, and the last task passes a validation and a cross-vendor review" />
<p><a href="https://github.com/parsingk/Astera/blob/main/assets/astera-killer-demo.mp4">▶ Full recording (30s)</a></p>
</div>

**While you are away**
- Schedule a session to start at a given time, and follow it from Slack: a notice when a turn finishes or a limit is
  hit, and your replies go back into the session ([Scheduling](https://astera.run/guide.html#scheduling),
  [Slack](https://astera.run/guide.html#slack), [▶ recording](https://github.com/parsingk/Astera/blob/main/assets/astera-demo-schedule.mp4))
- The Astera Host, a background process, owns the sessions and Jobs, so they keep running after you close the window
  ([Host](https://astera.run/guide.html#host))
- The `astera` command, MCP and a TypeScript SDK drive the same Jobs from a terminal, CI, an agent or your own code
  ([CLI](https://astera.run/guide.html#headless-cli), [MCP](https://astera.run/guide.html#mcp),
  [SDK](https://astera.run/guide.html#sdk))
- Sessions and Jobs can run on another computer over your own LAN, VPN or Tailscale, with no Astera cloud in between
  ([Remote Runtime](https://astera.run/guide.html#remote-runtime))

**How It Works**
- Understand a finished change without reading every file: what it does, what users will notice, its flow and the
  files behind each step. Start the work with `/astera-task`. Off by default
  ([How It Works](https://astera.run/guide.html#how-it-works))

<div align="center">
<img src="assets/how-it-works-demo.gif" width="820" alt="How It Works walkthrough: follow a task in progress, read its completed explanation and flow diagram, then select a step to see its reasoning and implementation files" />
</div>

**Workspace**
- An editor, a file tree with git state, markdown preview, local history for deleted files, run configurations read
  from your build files, worktrees and pull requests, and Design Mode for pointing the agent at parts of your web page
  ([Workspace](https://astera.run/guide.html#workspace))
- A command palette, go to file and find in files, opened from the search box in the title bar; problems from checks,
  reviews and language servers, and test results, in the bottom panel
  ([What's new](https://astera.run/guide.html#development-preview))
- An agent browser, in which the agent opens your dev server's pages and checks them itself
  ([Agent browser](https://astera.run/guide.html#optional))
- A Kubernetes panel: the live cluster beside your manifests, pod logs, a shell in a container and port forwarding
  ([Kubernetes](https://astera.run/guide.html#kubernetes))
- Plugins that connect Astera to your tools through notifications, events, Job sources and completion checks
  ([Plugins](https://astera.run/guide.html#plugins)), and add panels, sidebar views, status bar items and themes
  ([What's new](https://astera.run/guide.html#development-preview))
- Seven themes, a UI in Korean, English, Japanese and Spanish, shortcuts you can remap, and updates from GitHub
  Releases ([Preferences](https://astera.run/guide.html#preferences))

## Install

Download the latest release from **[Releases](https://github.com/parsingk/Astera/releases/latest)**:

| System | File |
|---|---|
| Windows 10 or 11 | `astera-<version>-setup.exe` |
| macOS 12 (Monterey) or later | `astera-<version>-universal.dmg` |
| Ubuntu 22.04 / Debian 12 or later | `astera-<version>-x86_64.AppImage` or `astera-<version>-amd64.deb` |

Astera runs your coding agents rather than replacing them, so put at least one of them on your `PATH`:
[Claude Code](https://claude.com/claude-code), the Codex CLI, Google Antigravity or OpenCode. Several accounts and the
move to the next account at a usage limit are for Claude Code and Codex; the
[usage guide](docs/usage-guide.md#what-each-agent-supports) says what each agent supports. Once installed, the app
updates itself on Windows, and on macOS from 1.5.6.

- **macOS:** signed and notarized from 1.5.6. A Mac on 1.5.5 or earlier moves to 1.5.6 by hand once: the app offers
  the manual install when its update is refused, or download the dmg again.
- **Windows:** SmartScreen may warn on first run. Click **More info → Run anyway**. See the
  [code signing policy](docs/code-signing.md).
- **Linux:** give the AppImage the executable bit with `chmod +x astera-<version>-x86_64.AppImage`, or install the deb
  with `sudo apt install ./astera-<version>-amd64.deb` so its dependencies come with it.

## Build from source

You need Node.js 22.12+ and a C++ toolchain for `node-pty`;
[CONTRIBUTING](.github/CONTRIBUTING.md#getting-started) lists it for each platform.

```bash
npm ci
npm run dev    # run in development
npm test       # Vitest
npm run dist   # package for this platform into dist-installer/
```

## Documentation

- [Guide on astera.run](https://astera.run/guide.html): every feature, step by step
- [Everyday usage guide](docs/usage-guide.md): sessions, accounts, scheduling, files, previews, recovery and settings
- [How It Works](docs/how-it-works.md): record a task, read its explanation, follow the implementation
- [Job lifecycle](docs/jobs.md): tasks, worktrees, completion, merging and scheduled runs
- [The `astera` command](docs/cli.md): driving Jobs from a shell or CI
- [MCP](docs/mcp.md): letting an MCP client create, run and monitor Jobs
- [The SDK](docs/sdk.md): the TypeScript client for building on the Host
- [Remote Runtime](docs/remote-runtime.md): running sessions and Jobs on another computer
- [Plugins](docs/plugins.md) and the [plugin registry](docs/plugin-registry.md): writing, installing and publishing plugins
- [Slack bot setup](docs/slack-bot-setup.md): creating the app, tokens and permissions
- [Releasing](docs/releasing.md) and the [code signing policy](docs/code-signing.md)

## Contributing

Issues and pull requests are welcome. [CONTRIBUTING](.github/CONTRIBUTING.md) covers setting up, where things live,
what to pick up first and the rules worth knowing. Run `npm run typecheck`, `npm test` and `npm run build` before
opening a pull request, as CI does. Report bugs with the form in
[Issues](https://github.com/parsingk/Astera/issues/new/choose), and security problems privately as
[SECURITY.md](.github/SECURITY.md) says.

## Acknowledgements

- The cross-vendor orchestration model (a coordinator dispatching tasks to worker sessions through a local CLI,
  blocking questions, and ownership checks) takes its cues from [Orca](https://github.com/stablyai/orca)'s agent
  orchestration. The implementation here is our own.
- The Windows code-signing pipeline follows the fail-open SignPath flow Orca uses for its releases. See
  [docs/releasing.md](docs/releasing.md).

## License

[Apache License 2.0](LICENSE).
