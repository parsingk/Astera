# Everyday usage guide

Start with one session, then add the features that fit your work. Astera runs your installed
Claude Code and Codex tools using your own accounts.

## Start a session

1. [Install Astera and your chosen CLI](../README.md#install).
2. In **Accounts**, use **Auto-detect** to register an existing account, or **Add account** to
   create a separate account entry and complete its sign-in.
3. Open **New session**, choose your **Project folder** and **Account**, then choose
   **Terminal** or **Chat** and click **Start**.
4. Describe the result you want and how to check it. Answer questions and approvals as they arrive.

Terminal gives you the CLI interface. Chat gives you a message composer, question and approval
cards, and model and permission controls. Drop a file or paste an image into Chat to include its
path in your message. A session keeps the type it was created with; choose the default for new
sessions under **Settings → General → New sessions start as**.

## Reopen an earlier conversation

1. Open **Accounts and history** and expand the project in History.
2. Click a conversation to preview it. Previewing does not start a session.
3. Use its **Resume session** button, choose a logged-in account, and click **Resume**. **+ Add account** adds
   the accounts to move on to at a usage limit, as in **New session**.

If the project folder moved, select its current location when prompted. To bring back a project
hidden from the history list, use **Settings → History → Unhide**.

## Use multiple accounts

Register the accounts you need and sign in to each. In **New session**, pick the first account
and use **+ Add account** to set the rolling order. When a usage limit is reached, Astera can
continue on the next available account for the same service. Each account retains its own limits.

With a single account, **Wait for the limit to reset, then resume automatically** controls waiting
and resuming. With multiple accounts, rolling is automatic; check the displayed reset time if
there is no available account to switch to.

When adding an account, **Import settings from the default account** can bring over its setup.
Review the import dialog: both providers merge item by item, Codex keeps the account's own trusted
folders and hook approvals, and imported settings apply to new sessions rather than sessions
already running.

To give every account the same MCP servers, skills, slash commands and subagents, use
**Settings → MCP & Skills**. Choose **Add**, pick an account and what to share, and
choose which environment values to keep as secrets. A server that carries a credential in its
arguments or its address is not offered, since it would be stored in plain text. The sessions
Astera starts then get the shared MCP servers. A server that runs as a command runs once inside
Astera's MCP Gateway for each project folder: sessions in that folder share it, reach it with a
token of their own, and never see its secret values. The server may speak MCP 2025-11-25 or older,
or only 2026-07-28: Astera finds out which when it starts it, and sessions use either the same way.
A shared server cannot ask you for input in the middle of a call; the agent is told so instead. When
a call gets no answer, because its time ran out or the server stopped, the agent is told that it may
have taken effect and to check before calling again, and **Credential uses** in the Audit Logs shows
it as **Unknown**. Sessions sharing a process also share what
it is told to log and which of its resources are watched. Turn on **Run per session** for a
server that holds a browser or a connection, or when that sharing matters. A remote server is reached directly by each session,
so an account's own sign-in to it keeps working. Each server says per account whether its
sessions get it and why not (an account with its own server of that name keeps its own, for
example), and whether its process is running. Each account also
gets a copy of the shared skills, commands and subagents. Each item shows how its copy stands in
every account: a copy edited outside Astera is put back and the edit kept in backups,
and an account that already has its own different copy keeps it until you choose **Use the
shared version**. Once anything is shared, **Import settings from the default account** leaves
these to MCP & Skills and copies settings only. `astera ext list` and `astera ext sync` do the same
from a terminal (see [the CLI reference](cli.md)).

**Claude Code plugins** are shared from the same tab, and its **Plugins** group lists them. Choose
**Add**, pick a Claude account, and that account's plugins are listed with its servers and skills.
Pick the ones to share.
Astera installs one copy of each in its own folder, and every Claude session Astera starts loads
that copy, so every account runs the same version. In those sessions a shared plugin replaces an
account's own copy of the same name while it is shared and on. Turn it off or remove it, and the
account's own copy runs again from its next session. Opening a row lists the accounts that have
their own copy, with its version. Nothing in a Claude account's folder is changed, and a `claude` you
start outside Astera does not get the shared plugins. A plugin that needs settings values, comes from a
marketplace address that holds a password or key, or was not installed from a marketplace is shown
with the reason it cannot be shared, and two shared plugins cannot have the same name.

Every shared plugin is also installed into every Codex account, so a `codex` you start outside Astera
has it too, unlike a Claude session. Astera puts it into each account's own folder in Codex's form: agents
are left out, commands become skills named `<plugin>:source-command-<name>`, and Astera trusts the
plugin's hooks in each Codex account, so no hook review menu stops a session. A Codex account's own
plugin of the same name is turned off while the shared one is on, and turned back on after the shared
one is turned off or removed, if Astera turned it off and it is still there. An account with a running
Astera Codex session does not get a new plugin or a new version, or lose a removed plugin, until its
sessions end; turning a plugin on or off reaches an account that already has it at once. Opening the
plugin's row lists each Codex account's state: the installed version, waiting for its sessions to end,
the previous version kept because the new one could not be converted for Codex, or the reason it failed.
While every Codex account has the shared version, a single line says so. What Codex does differently
with the plugin waits folded under **What is different in Codex**.

Astera looks for newer versions when it starts and once a day, and **Check now** does it at once.
A newer version only marks the row **Update available**. A shared plugin never changes until you
press **Update**. If a marketplace asks to run a command of its own to install or update a plugin,
Astera shows you the command and runs it only after you confirm. Once any plugin is shared,
**Import settings from the default account** keeps a Claude account's own `enabledPlugins` and
`extraKnownMarketplaces`, and a Codex account's own `plugins` and `marketplaces` tables in `config.toml`,
instead of copying the default account's, and copies the other settings as before. Astera then brings
that Codex account in line with the shared plugins. Sharing only plugins does not stop the import from
copying the default account's servers, skills, commands and agents. `astera ext list` names the shared
plugins and each Codex account's state.

**Smart Resume** is optional and experimental. Choose it under **Settings → Agents → Session
resume strategy** to give a new session a compact checkpoint when rolling moves work to another
account. If checkpoint creation fails, Astera falls back to ordinary resume.

## Use the other agents

Besides Claude Code and Codex, Astera can run Google Antigravity, GitHub Copilot, Grok Build, Kimi Code,
Qwen Code, Pi, DeepSeek Harness, Hermes Agent and OpenCode, each from its own installed program.

Antigravity runs on accounts, as Claude Code and Codex do. In the account list of the sidebar, click
**Add**, choose **Antigravity** and give the account a name. Then start a session on it in a terminal
and follow Antigravity's own steps to sign in with Google. You can add several, each with its own
sign-in, settings and conversations in a folder under `.antigravity-accounts` in your home folder. To
use the sign-in this computer's Antigravity already has, click **Auto-detect** and register it: it is
marked **default**, and it is the account that the settings import copies from. An account you take out
of the list keeps its folder, and **Auto-detect** shows it again, not selected. Astera does not move work
from one Antigravity account to another by itself.

Astera shows who is signed in with Antigravity CLI 1.5.28 or later. Keeping accounts apart uses options
of that CLI that Google does not document, so an update of it can change this. The sign-in of an account
you add is kept in a file in its folder, not in the credential store of your operating system.

Copilot runs on accounts too. Click **Add**, choose **Copilot** and give the account a name, then start a
session on it in a terminal and type `/login` to sign in with GitHub. Each account has its own settings
and conversations in a folder under `.copilot-accounts` in your home folder, and **Auto-detect** finds the
Copilot this computer already uses. An account nobody has signed in to stays signed out: Astera does not
let it fall back to this computer's GitHub CLI sign-in. Copilot keeps its sign-ins in the credential store
of your operating system, so Astera does not remove one: to sign out, type `/logout` in a session of that
account before you remove it. That signs the same GitHub user out of your other Copilot accounts too.

The first time you open a folder, Copilot asks whether you trust it. Astera shows that session as waiting
for your answer, and it starts working once you have answered. Copilot needs version 1.0.106 or later.
Right after you sign up for a Copilot plan, GitHub can refuse it for some minutes with
`not authorized to use this Copilot feature`: wait and try again. The table below shows what has been
checked with a GitHub account and what has not.

Grok Build, Kimi Code, Qwen Code and Pi run on accounts in the same way. Click **Add**, choose one and give
the account a name, then start a session on it in a terminal. In Kimi Code and Pi type `/login` there; Grok
Build and Qwen Code show their own sign-in steps as they open. Each account has its own sign-in, settings
and conversations in a folder of its own in your home folder (`.grok-accounts`, `.kimi-accounts`,
`.qwen-accounts`, `.pi-accounts`), and **Auto-detect** finds the one this computer already uses. The settings
import leaves out whatever holds a sign-in or an API key, so a model you set up in the configuration file of
Grok Build or Kimi Code has to be set up again in the new account.

- They need Grok Build 1.0.112, Kimi Code 2.5.0, Qwen Code 0.28.0 or Pi 1.6.1, or a later version.
- Kimi Code and Pi need Git Bash on Windows, and say so themselves when it is missing.
- Pi has no question of its own before it runs a command or changes a file. Astera loads a small extension
  into the Pi it starts, which asks in its place, unless you turned on **Run agents without permission
  checks**. A Pi you start yourself is unchanged.
- The first time you open a folder, Kimi Code asks whether you trust it. Astera shows that session as
  waiting for your answer.
- Grok Build and Kimi Code read Astera's guide for agents only from their own folder. Astera adds
  `skills/astera-orchestration` to the folder of an account you added, and leaves a skill of yours under that
  name as it is. It writes nothing into the folder this computer's own sign-in uses, so a session on that one
  starts without the guide.
- History does not list Pi conversations kept in a session folder you chose yourself.

Astera has been tried with these four on a model running on this computer, not on an account of theirs: in
conversations and terminals, and as the worker, the reviewer and the coordinator of a Run. Signing in, and
what each one says at a usage limit, have not been checked.

DeepSeek Harness runs on accounts too. Click **Add**, choose **DeepSeek Harness** and give the account a
name. To sign in, open **Settings → Accounts** and click **Sign in with dsh web** on that account's row: a
terminal tab named after the account opens in the bottom panel and runs `dsh web`, which opens DeepSeek's
settings page in your browser. Enter an API key there or sign in with a DeepSeek account, then close the tab.
A chat that fails because the account is not signed in offers the same button. Each account has its own
sign-in, settings and conversations in a folder under `.dsh-accounts` in your home folder, and
**Auto-detect** finds the `.dsh` folder this computer already uses. The settings import copies `AGENTS.md`
and skills only: model and provider settings can hold API keys, so set those up again in the new account.

- It needs DeepSeek Harness 0.3.0 or later (`npm install -g @deepseek-ai/dsh`). It runs on the Node installed
  on this computer, not on the one inside Astera, which DeepSeek refuses.
- When Astera asks before running, a chat and a worker run in DeepSeek's default mode: writing inside the
  working folder is not asked, and anything else is asked once DeepSeek's sandbox has blocked it. A reviewer
  always runs read only. On Windows, a command run in that mode changes the permissions of the project folder,
  and DeepSeek leaves them changed. That takes the right to change the folder's permissions, which you often
  lack on a second drive: there DeepSeek runs no command in that mode, and asks you to let each one run with
  full access instead.
- Its terminal is dsh-tui, a community program you install yourself beside `dsh`
  (`npm install -g @deepseek-harness-tui/dsh-tui`, 0.21.3 or later). Astera never installs it, and without it a
  DeepSeek session opens as a chat only. On its first run in an account dsh-tui downloads its own parts with
  pnpm, and says so when pnpm is missing. It keeps its settings in `.dsh-tui` in your home folder, shared by
  all your accounts.
- On Windows dsh-tui runs commands without asking, so Astera opens it there only when **Run agents without
  permission checks** is on. Otherwise it says so, and you open a chat instead.
- DeepSeek reports no token counts, so it has no usage bar.

Astera has been tried with DeepSeek Harness 0.3.0-rc.2 and 0.3.0-rc.3 and dsh-tui 0.21.3, without an
account, on a model standing in for DeepSeek's: chats, approvals and refusals, stopping a turn, reopening a
past conversation, the errors for a missing key and a usage limit, and the terminal. Signing in, DeepSeek's
settings page, the first run of dsh-tui, 0.3.0-rc.1, macOS and Linux have not been checked.

Hermes Agent runs on accounts too. Click **Add**, choose **Hermes Agent** and give the account a name: each
account is a Hermes profile of its own, `astera-<name>` under `profiles` in the folder this computer's Hermes
keeps its data in. To sign in, open **Settings → Accounts** and click **Sign in with hermes model** on that
account's row: a terminal tab named after the account opens in the bottom panel and runs `hermes model`, where
you choose a provider and a model. Close the tab when you are done. A chat that fails because the account has no
provider offers the same button. **Auto-detect** finds the Hermes this computer already uses. The
settings import copies the personality file (`SOUL.md`), memories and skills only: the config and key files are
not copied, so the sign-in does not come along.

- It needs Hermes Agent 1.0.7 or later. Install it with Hermes's own installer
  (`iex (irm https://hermes-agent.nousresearch.com/install.ps1)` on Windows,
  `curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash` on macOS and Linux) and update it with
  `hermes update`. Astera finds it where the installer puts it even when it is not on your `PATH`.
- On Windows it needs Git Bash, and says so itself when it is missing.
- When Astera asks before running, a Hermes chat asks before file edits and dangerous commands (`rm -rf` and the
  like) only, and runs any other shell command without asking. Its terminal asks before dangerous commands only;
  open a chat when you want edits asked too. A profile whose `approvals.mode` is `off` asks nothing, so Astera
  does not open it in a chat that asks. An approval left unanswered for 5 minutes (the profile's
  `approvals.timeout`) is declined by Hermes itself, which then ends the turn.
- Hermes shares its sign-ins between its profiles by design: a provider you sign in to in one account can be
  used by the others, and the provider key variables of your system (such as `OPENROUTER_API_KEY`) reach every
  profile. Its accounts keep apart the provider and model each one is set to, its settings and its
  conversations.
- Hermes runs its conversations in a background process, one for all its profiles. The first program that
  starts it gives it its environment, and it stays up to 10 minutes after the last Hermes window closes, Astera
  included. So do not run `hermes` inside the shell of another Astera agent session: that session's Astera
  identity would reach every Hermes shell until that process ends. Astera hands Hermes's own shell none of its
  session, only a mark that it is an agent's shell, which stops it from running Astera commands meant for you.
  When you started Hermes yourself before Astera did, that mark is missing too.
- Hermes is not offered as a reviewer, since it asks before no ordinary shell command and a review cannot be
  held to reading. Its terminal cannot coordinate a Run either; its chat can.
- History lists its conversations from each account's profile and from this computer's own. A conversation in
  which nothing was said yet is not listed.

Astera has been tried with Hermes Agent 1.0.7 on Windows, without an account, on a model running on this
computer: chats, approvals, stopping a turn, the Astera tools in a chat, a worker, the terminal, reopening a past
conversation in a chat and in a terminal, and History. Signing in with
`hermes model`, a real provider's usage limit, macOS and Linux, and a Hermes you already run yourself have not
been checked.

OpenCode needs no account. Astera finds it by itself and lists it in **New session** and in the account
list of the sidebar.

In **New session**, pick the agent as the **Account**, then choose **Chat** or **Terminal**. Chat is
a conversation window; Terminal opens the agent's own interface in a tab. Both can start with
**Start in a separate worktree**, as for Claude Code and Codex.

A Run or Job can be managed by one of these agents. In **Coordinator account**, pick the agent,
then choose the **Claude/Codex worker account** its work runs on. The agent works through its
terminal tab, where you can follow it. A coordinator can hand work only to that account and to
your registered agents. The table below says which agents have been verified as coordinators with a real
run. A Copilot or Kimi Code coordinator also waits for your answer about a folder it has not
opened before. If agents are to ask before they act, a Copilot coordinator starts only when its account's
`settings.json` has `"defaultPermissionMode": "manual"`.

History also lists their past conversations. Open the project, click the conversation to preview
it, then use **Resume session** to continue it. The table below says for which agents resuming has been
verified; expect the others to be less certain. You can also pick another agent there: it starts fresh with a summary of the task, the changed files, the
unfinished work and the recent conversation, not with the whole transcript. That hand-over has been
checked with a real account for Antigravity, in a chat and in a terminal, and not yet for the others.

The chat window searches project files when you type `@`, lists the agent's commands when you type
`/`, and shows the thought level and mode the agent offers, and the model where it lets one be chosen. A
row the agent does not offer is not shown. You can also attach files or paste an image. The table below says for
which agents choosing a model and attachments have been verified, and an agent that does not take images says so
instead of sending them.

For an Antigravity terminal, **Wait for the limit to reset, then resume automatically** appears
at the start, marked **Preview**, when you resume an Antigravity terminal from History, and on an
Antigravity coordinator's row in the Run and Job forms. It is off unless you tick it. When it is ticked, Astera waits for the reset and then sends
one message to continue, only when the agent is idle and shows no prompt. No resume through a real
reset has been observed yet, so treat it as a preview.

### Start OpenCode on a model profile

A model profile names a model on Ollama, so that an OpenCode session can start on it. Make one in
**Settings → Model profiles** with **New profile**: give it a name, the address of the Ollama to use
and the model. The address is this computer's Ollama unless you add another under **Allowed
addresses**. **Load models** lists the models that Ollama has, and **Try it** checks the profile
against it.

Pick the profile under **Model profile** when you start an OpenCode session, add a Task or create a
Job, and for the reviewer under **Settings → Agents → Reviewer**. **OpenCode settings as they are**,
the default, starts OpenCode with no profile, as before. A profile that cannot be used, because it
was archived or deleted or its address does not answer, is refused with the reason: Astera never
moves the work to another model by itself. When you reopen a conversation whose profile has changed
since it started, Astera asks you first.

A model on Ollama does not keep all of OpenCode's traffic on this computer. The profile's address
may be another computer, and OpenCode's own connections go on whatever the profile says. Only
OpenCode takes a model profile so far; the table below lists it as **Model profiles**.

### Check your agents in the agent list

**Settings → Agent list** shows every agent Astera knows: Claude Code, Codex, the ACP agents that
come with Astera, and the agents you added yourself. Each row shows what kind of agent it is and
where it stands: for example **2 accounts** or **No account** for Claude Code and Codex, and
**Not installed**, **Installed** (found on this computer but not registered yet), **Needs
confirmation**, **Not tested yet**, **Sign in needed**, **Ready** or **Error** with the time of its
last test for the others. Agents you can use come first, then the ones that need a step from you,
then installed agents that are not registered, then the ones that are not installed.

Use **All**, **Installed**, **Available** and **Added by you** to narrow the list, and **Search** to
find an agent by its name or its publisher. Click an agent's name to see what Astera knows about it,
such as its path, the version its last test read, its confirmation and the result of its last test.
Anything Astera does not know is left out rather than shown as unknown.

Each row offers its next step:

- **Install guide** shows the official install command for this computer with **Copy**, and
  **Official docs**. Astera only shows and copies the command; it never runs it. Run it yourself,
  then click **Search again**.
- **Search again** looks again for the agent programs installed on this computer. It only asks
  where they are and starts none of them. An OpenCode it finds is registered.
- **Register** registers an installed agent. Astera first shows what it will run, and saves the
  registration only when you click **Allow to run**.
- **Confirm**, **Details** and **Test** work as they do under **Settings → Agents → Reviewer**.
  **Test** connects to the agent and keeps the result for its row. Opening the list starts no agent.
- **Open terminal** opens **New session** on that agent in a terminal, for an agent that asks
  you to sign in there.
- For Claude Code and Codex, **Install** uses Astera's installer. **Accounts** opens **Settings →
  Accounts**, for an installed agent that has accounts and none yet, too. **+ Add your own** opens the form to register an agent of your own.

The **Account** list in **New session** ends with **Agent list…**, which opens this list over the
dialog. When you close Settings, the dialog reads the agents again. `astera agents list` gives the
same states.

### First start without Claude Code or Codex

If neither Claude Code nor Codex is installed, Astera opens on a screen that offers to install them.
Below them it shows the other agents, each with **How to install**, which shows the official install
command and docs. Astera does not install these for you. After you install one, click **Search again**. A
computer with only one of these gets past this screen too: once Astera finds one of them, it opens the workbench.

On a new install, until your first session opens, the empty workbench shows three steps above
**+ Start a new session**: **Installed agents** lists the agents you can start, with **No account**
next to an agent that has accounts while it has none, and a link to the agent list. **Sign in** says
that an agent you use for the first time asks you to sign in during its first session. **First
chat** points to the button below. The steps go away once a session opens, and an install that was
in use before this version does not show them.

### Coordinating from a chat

Every chat with a registered agent gets the Astera tools when it starts, so from the chat you can ask the agent to
delegate work, read what it came to, and ask for revisions and reviews. An agent that does not accept the tools still
gives you its chat, without them.

To have an agent manage a whole Run from a chat, set MCP access to "Read and control" in Settings. The **Create a job** window
(the **New job** button) and the **Make a job from a source** window then list the chat agents as coordinators, and for an agent that also opens in a terminal you choose **Terminal** or
**Chat** under **Coordinator session type** (Terminal unless you change it). A hidden agent is not offered, and a paired
computer cannot be asked to use a chat coordinator.

The job window's **Run** stays locked while a Job has no Task, so a Job made with a coordinator and no Task starts with
`astera jobs run --id <jobId>`, or after you add one Task and press **Run** in the job window.

While the coordinator is free, Astera sends it the Run's news as a message in the chat, so it does not need to check
for it. If its first turn ends without using any Astera tool, the Run shows "The coordinator did not use the Astera
tools" in its details, since the chat is then not coordinating anything. Closing the chat frees the Run's coordinator;
a chat that only disconnected keeps it until you resume the chat.

In the **Chat coordinator** column below, Google Antigravity is Supported, from a run with a real account. Every other
agent is Unverified there, as no such run of it has been recorded yet.

### What each agent supports

<!-- agent-support-table:start -->
| Agent | Integration | Interactive | Coordinator | Chat coordinator | Worker | Reviewer | Streaming | Tool approval | Resume | Models | Model profiles | Usage | Account selection | Account rolling | Limit resume | MCP | Attachments | Cancel | Remote | Isolation | Tested |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Claude Code | native | Supported | Supported | Unsupported | Supported | Supported | Supported | Supported | Supported | Supported | Unsupported | Supported | Supported | Supported | Supported | Supported | Unsupported | Supported | Supported | Supported | 2026-12-09 |
| Codex | native | Supported | Supported | Unsupported | Supported | Supported | Supported | Supported | Supported | Supported | Unsupported | Unsupported | Supported | Supported | Supported | Supported | Unsupported | Supported | Supported | Supported | 2026-12-09 |
| Google Antigravity | acp | Supported | Supported | Supported | Supported | Supported | Supported | Supported | Supported | Supported | Unsupported | Unsupported | Unverified | Unsupported | Unverified (preview) | Supported | Supported | Supported | Unsupported | Unverified | 2027-01-02 |
| DeepSeek Harness (preview) | acp | Unverified | Unverified | Unverified | Unverified | Unverified | Unverified | Unverified | Unverified | Unverified | Unsupported | Unsupported | Unverified | Unsupported | Unsupported | Unverified | Unverified | Unverified | Unsupported | Unverified | — |
| Hermes Agent | acp | Unverified | Unsupported | Unverified | Unverified | Unsupported | Unverified | Unverified | Unverified | Unverified | Unsupported | Unverified | Unverified | Unsupported | Unsupported | Unverified | Unverified | Unverified | Unsupported | Unverified | — |
| OpenCode | acp | Supported | Supported | Unverified | Supported | Supported | Supported | Unverified | Unverified | Supported | Supported | Supported | Unsupported | Unsupported | Unsupported | Supported | Unverified | Supported | Unsupported | Unverified | 2026-12-15 |
| Gemini CLI (legacy) | acp | Unverified | Unsupported | Unverified | Unverified | Unverified | Unverified | Unverified | Unverified | Unverified | Unsupported | Unsupported | Unsupported | Unsupported | Unsupported | Unverified | Unverified | Unverified | Unsupported | Unverified | — |
| GitHub Copilot CLI (preview) | acp | Supported | Unverified | Unverified | Unverified | Unverified | Unverified | Supported | Unverified | Unverified | Unsupported | Unverified | Supported | Unsupported | Unsupported | Supported | Unverified | Unverified | Unsupported | Unverified | 2026-12-17 |
| Grok Build | acp | Unverified | Unverified | Unverified | Unverified | Unverified | Unverified | Unverified | Unverified | Unverified | Unsupported | Unverified | Unverified | Unsupported | Unsupported | Unverified | Unverified | Unverified | Unsupported | Unverified | — |
| Kimi Code | acp | Unverified | Unverified | Unverified | Unverified | Unverified | Unverified | Unverified | Unverified | Unverified | Unsupported | Unsupported | Unverified | Unsupported | Unsupported | Unverified | Unverified | Unverified | Unsupported | Unverified | — |
| Qwen Code | acp | Unverified | Unverified | Unverified | Unverified | Unverified | Unverified | Unverified | Unverified | Unverified | Unsupported | Unverified | Unverified | Unsupported | Unsupported | Unverified | Unverified | Unverified | Unsupported | Unverified | — |
| Pi | acp | Unverified | Unverified | Unsupported | Unverified | Unverified | Unverified | Unverified | Unverified | Unverified | Unsupported | Unverified | Unverified | Unsupported | Unsupported | Unsupported | Unverified | Unverified | Unsupported | Unverified | — |

Statuses come from Astera's evidence records: Supported needs a run with a real account, and a capability with contract tests only is Unverified. 12 agents listed, 5 with a real-account record.

Real-account runs so far: Claude Code on Windows; Codex on Windows; Google Antigravity 1.5.27–1.6.7 on Windows; OpenCode 1.19.6 and 2.5.1 on Windows; GitHub Copilot CLI 1.0.128 on Windows.
<!-- agent-support-table:end -->

Unverified means Astera has no record of the capability running with a real account. Some have
contract tests only and some have no test at all, so Astera does not claim any of them works.

For a chat agent, the MCP column covers only the Astera tools it is handed, not your own MCP servers.

In the Agent column, (preview) or (legacy) after a name is the agent's own stage. Integration
`native` is Astera's own Claude Code and Codex integration, and `acp` is the Agent Client Protocol.
Isolation is the agent's own sandbox, not the separate worktree you can start a session in.
Attachments is the agent session's own attachment capability: files and images sent through the agent
protocol, which is why it reads Unsupported for Claude Code and Codex even though you can drop a file or paste
an image into their chats. Account selection is choosing among several accounts of the same agent, so
OpenCode reads Unsupported although you pick the agent itself as the Account. Remote is running the
agent's sessions on a paired Runtime.

Usage here is what a session reports while it runs. Copilot and Grok Build report tokens, Qwen Code, Pi and
Hermes Agent only how full the context is, and Antigravity, Kimi Code and DeepSeek Harness nothing. Antigravity's remaining
allowance shows beside its account in **Settings → Accounts** and in the **New session** account list.

## Schedule work and receive updates

In **New session**, enable **Scheduler**, choose an interval or a daily, weekly, or monthly rule,
then enter the command for Terminal or the prompt for Chat. Start the session to activate it.
Keep Astera running and the computer awake when you expect scheduled work to run.

For Slack updates, follow the [Slack bot setup](slack-bot-setup.md), then enable
**Slack progress notifications** for the session. Bot mode groups a session's updates in one
thread. Replies require Socket Mode and your configured Slack member ID; without that ID,
no member's replies reach the session.

For notifications on your computer, open **Settings → Notifications**. Choose alerts for
input needed, waiting on a limit, and account switches. Desktop alerts are sent when you are
looking at another session or window.

## Work with files and panes

Open **Explorer** to browse files and their git status. File tabs and session tabs share a pane;
split right or down to keep a file beside the session changing it. Use the project terminal for
commands you want to run yourself.

Click the search box in the middle of the title bar, or press **Ctrl/Cmd + P**, to go to a project
file by name. Type `>` first to find any command (**Ctrl/Cmd + Shift + P** opens it there), or `%`
first to find text in the project's files (**Ctrl/Cmd + Shift + F**). Commands without a default
key, such as the layout presets and sending an editor selection to an agent, are run from there.
With no project open, the box opens on the commands.

A Markdown file can be shown as an editor, split editor/preview, or preview alone. Press
**Ctrl/Cmd + Shift + V** to cycle these modes. The split views follow each other's scrolling.

For a deletion captured by Astera, right-click in the explorer and choose **Local History…**.
Select the deleted item and click **Restore**. If its old path is already occupied, the restored
copy gets another name; check the reported path. Snapshots are kept for up to 30 days within the
project's size budget. Items over 50 MB are excluded, so a missing snapshot cannot be recovered
through this feature.

## Run a dev server, build, or test

Choose a configuration in the Run toolbar and run it. Astera detects supported project scripts
and tasks, including npm scripts and standard Gradle/Maven tasks. A detected configuration appears
in italics until you edit it and save it as your own.

Choose the appropriate configuration kind when adding one: Shell, npm, Node.js, Gradle, Maven,
cargo, go, Python, pytest, Docker Compose, Dockerfile, .NET, or Compound. Use its fields for that
tool rather than manually assembling every command. Read the Run console for output and errors.

### On a remote computer

A project opened from a paired Runtime has the same Run tab and Tests tab. Its configurations are stored on that
computer and run on that computer: a run goes on when this computer drops off, and its console continues when the link
is back. A web address the remote printed on its own `localhost` opens in a preview tab here, over SSH, from the run
console, a remote terminal, a remote chat or a Markdown preview, and a configuration's preview URL opens by itself with
the run. That needs a full-control pairing reached over SSH. The rest, and what a page on one port can reach on
another, is in [Remote Runtime](remote-runtime.md#preview-a-web-address-on-the-remote).

A video or image there opens in a tab and plays from the remote, without being downloaded first, and a finished run
lists the videos and images it made under its console. Any pairing can do this. What is listed, and what `ffprobe` on
the remote adds, is in [Remote Runtime](remote-runtime.md#play-a-video-or-image-on-the-remote).

The remote's name in the status bar opens a small window with that computer's CPU, memory and disk and what is running
there, and the bar warns when its disk or memory is nearly gone. Settings › Remote has the same with a row for each
running thing, and the three ways to step back: disconnect this computer, stop everything there, or turn Astera off
there. What each one ends is in [Remote Runtime](remote-runtime.md#what-a-runtime-is-doing-now).

A Job there can wait: when the remote's disk or memory runs short, or it already runs as many work agents as it is set
to, a Job's next work agent starts by itself once there is room, and the Jobs view says how many wait and why. What you
start yourself is never held. The three limits and how to change them are in
[Remote Runtime](remote-runtime.md#when-a-runtime-runs-short).

When a newer Astera was installed on the remote, Settings › Remote says so and changes to it: once the work there is
done, which also happens with this computer off, or at once. What a change waits for, what it ends and how to go back is
in [Remote Runtime](remote-runtime.md#upgrading-and-going-back).

When something is wrong there, Settings › Remote shows that computer's logs, over SSH also while Astera there is off, and
saves one diagnostic file with the checks and the logs, without logins, code or conversations. What is in it and what the
checks try is in [Remote Runtime](remote-runtime.md#logs-and-diagnosis).

### Test results

Add **Test report** to a configuration that runs tests: the format (JUnit XML or Vitest JSON) and where the run writes
it, relative to the configuration's working folder. A file or, for JUnit XML, a folder of `*.xml` files works:

- Vitest: `--reporter=junit --outputFile=report.xml`, or `--reporter=json --outputFile=report.json` with Vitest JSON
- pytest: `--junitxml=report.xml`
- Gradle: `build/test-results/test`
- Maven: `target/surefire-reports`

After each run you start, the **Tests** tab of the bottom panel shows the result: counts, how long it took, and the
cases by file and suite, failing first. Open a case to read its failure, or **Open** to go to its line. Failed tests
also appear in the Problems tab, where you can send them to an agent or start a Job to fix them.

**Run again** reruns the configuration. **Run failures again** runs only what failed and updates the result: pytest by
the failing tests, and a configuration with a Vitest JSON report (Node.js, Shell, or an npm, pnpm or yarn script) by
the failing files and test names. When it cannot narrow that far, it runs the failing files (a file that failed outside
its tests, a test name a shell cannot pass safely, a pnpm script on Windows whose test names need escaping, or more
failures than one command line holds) or the whole configuration (any other configuration or report, a pytest
configuration that names a target, a Shell command that chains or pipes commands, a bun script, or more failing files
than one command line holds), and the message says why.

A report left by an earlier run, a run you stopped, and a report that cannot be read or was cut short are never shown as
passed: the tab says what happened instead, and such results do not reach the Problems tab. On a drive that keeps file
times in two second steps (FAT or exFAT, and some network shares), the report of a run that ends within a second or two
can read as an earlier run's. A Job's check that runs the
configuration lists its failures among the check's findings, so the repair sees exactly which tests failed. Turn the tab
off in Settings › General › **Tests tab**.

### Language server diagnostics

TypeScript, JavaScript and Python files you open in the editor are checked by a language server, and their problems
appear in the Problems tab with the line and column; a row opens its file there, and can be sent to an agent or made
into a new Job draft like any other.

Install the servers in Settings › **Language servers**. Each **Install** first shows the packages it fetches (name,
exact version, licence, size, and the folder they go to); Astera uses a package only after checking it is the exact one
it pinned. Nothing is fetched until you approve it.

| Server | Checks | Packages |
|---|---|---|
| TypeScript | TS and JS projects on TypeScript 6 or later, or with no TypeScript of their own | TypeScript 7.0.2's own language server (Apache-2.0, about 28 MB) |
| TypeScript 5 | projects whose own TypeScript is below 6 | typescript-language-server 6.1.0 with TypeScript 5.9.3 (Apache-2.0, about 26 MB) |
| Python | Python files | pyright 1.1.414 (MIT, about 19 MB) |

Which TypeScript a project uses is read from its `node_modules/typescript/package.json`, or else from the `typescript`
range in its `package.json`; nothing of the project runs. A project below TypeScript 6 is checked by TypeScript 7 when
only that server is installed, and the server's status says so. A setting path replaces an installed server (TypeScript
7's `tsc`, or pyright's `langserver.index.js`); a project's own `node_modules` is never used.

The servers run in this computer's Astera Host: one for each project and language with an open file, at most four at
once, each stopped a minute after its last file closes. When a project is not being checked (its server is not
installed, was stopped to make room for another, or stopped after crashing three times), the Problems tab says so in
one row; saving a file in a project stopped to make room starts its server again, and **Restart** in Settings ›
**Language servers** starts either again. A file over 2 MB is not checked, and the Problems tab says that too. A file is
checked as it is on disk: after you save it, or when an agent changes it; pyright also hears of Python files changed or
deleted on disk that are not open.

pyright is always given an absolute interpreter: a project's virtual environment once you choose **Use in this
project** for it, else the interpreter you set, else the first one found on this computer outside the project. With
none, problems about packages that are not installed are not shown, since they would not be real. Nothing inside the
project is run to find the interpreter. An interpreter you set must be an absolute path, and a `.bat` or `.cmd` one is
refused.

A project opened from a paired Runtime is checked by language servers on that computer, installed there from the same
Settings page.

Not supported, by design: completion, rename, formatting, code actions, hover, go to definition, inlay hints, and an
underline in the editor. Turn the feature off in Settings › General › **Language server diagnostics**.

## Isolate work and open a pull request

1. In a git project with a commit and branch, enable **Start in a separate worktree** in
   **New session**. Choose the base branch if needed.
2. Make and review changes in that worktree.
3. Use the worktree list to see PR state. When the branch has commits its base does not have,
   its create-PR action can push the branch and open a pull request.

Astera uses your existing GitHub CLI (`gh`) login. Review the target branch and PR details in the
dialog before creating it.

## Give visual feedback with Design Mode

1. Open your web page in an Astera tab and turn on **Design Mode**.
2. Click an element, write what should change, and choose **Change** or **Question**.
3. Choose **Send to session** and select the session that should receive your notes.

Notes include the element's details and a cropped screenshot. You can keep up to twenty notes in
a tab. Design Mode turns off when the page navigates away.

To let the agent inspect the local app itself, enable the experimental **Agent browser** setting
and start a new session. Ask it to check the project's dev server; it can inspect pages, click
through a flow, and read console and network errors. This browser is restricted to local pages.

## Coordinate tasks and understand the results

- **Jobs:** enable **Agent orchestration**, then use **Jobs → New job** for an objective with
  workers, dependencies, and completion checks. See the [Job lifecycle](jobs.md) for worktrees,
  repair attempts, manual merging, and the differences between normal and scheduled Jobs.
- **Agent review:** in a Run's changed files, pick a Task to see its whole range or one attempt's own (first try,
  retry or repair), with the commits it was read over named. Each file says who changed it from the ranges the Host
  recorded (read in the project folder once a merge removed the worktree), never the git author or a file time: an
  agent (with the attempts and their evidence, confirmed by the observe audit when it saw the writes), mixed (another
  worker was in the same folder at the same time), or unknown (no recorded range holds it, some attempt's range could
  not be read, the range was rebased, or it was read up to the working tree of the project folder). Commits a person
  made in the same folder, and changes merged into a range, are not told apart. Opening a file shows the Task's review
  findings under the line they were made on; a diff of another revision (the Run's whole view included) lists them
  above the file as found on another revision, and once a later attempt of the Task records a new revision the Problems
  row says the revision changed, with the finding's state unchanged. Each shows its state and history, and **Fix with
  an agent** sends it as the Task's repair request, after asking, or offers a new Job draft when the Task cannot take
  one. Settings › General ›
  **Agent review** turns it off. See the [Job lifecycle](jobs.md) for the details.
- **How It Works:** enable **Work unit tracking**, choose an **Explanation account**, and use
  `/astera-task` in a new session. See the [How It Works guide](how-it-works.md) for reading records,
  flow diagrams, decision sources, and verification results.

## Adjust appearance, language, and shortcuts

- **Settings → Appearance:** choose a theme and terminal font. Theme changes apply to open
  terminals without clearing their scrollback. Installed plugin themes are listed under Plugin themes; turning their
  plugin off shows the default theme and keeps your choice.
- **Settings → General → Language:** choose English, Korean, Japanese, Spanish, or System.
- **Settings → Shortcuts:** inspect and remap the controls. The defaults use Cmd on macOS and
  Ctrl on other systems.

| Action | Default shortcut |
| --- | --- |
| Go to file | Ctrl/Cmd + P |
| Command palette | Ctrl/Cmd + Shift + P |
| Find in files | Ctrl/Cmd + Shift + F |
| Explorer | Ctrl/Cmd + Shift + E |
| Jobs | Ctrl/Cmd + Shift + J |
| How It Works | Ctrl/Cmd + Shift + H |
| Markdown display mode | Ctrl/Cmd + Shift + V |

## Check for an update

Open **Settings → Info → Check for updates** and follow the available download/install action.
Review the restart prompt before installing. Update support depends on the platform and build;
when an automatic update is unavailable, use the matching installer from
[GitHub Releases](https://github.com/parsingk/Astera/releases/latest) and follow the
[platform installation notes](../README.md#install).
