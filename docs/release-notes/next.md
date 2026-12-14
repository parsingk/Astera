## Preview

* **Antigravity can go on by itself after a usage limit.** Tick **Wait for the limit to reset, then resume
  automatically** at the start of an Antigravity terminal, or on a Run's Antigravity coordinator. Astera waits for the
  reset and sends one message to continue, only when the agent is idle and shows no prompt. It is off unless you tick
  it, and no resume through a real reset has been observed yet.

## Known limitations

* **The agent list right after an update.** Until the Host restarts on the new version, **Settings → Agent list** reads
  **Never searched** for every agent. Restart it from **Host update** in the status bar.
* **Antigravity and accounts.** Astera cannot roll work across Antigravity accounts, and Account selection is not
  available for Antigravity.
* **Models and profiles in agent sessions.** An Antigravity terminal session starts without a model choice, and an
  OpenCode session takes a model only from its own settings or from a model profile. Antigravity and OpenCode sessions
  take no agent profile.
* **Model profiles are for OpenCode with Ollama.** A model profile names an Ollama address and a model, for OpenCode
  sessions, Tasks, Jobs and reviewers. No other agent or model provider takes one yet, and a profile holds no API key. A
  model on Ollama does not keep all of OpenCode's traffic on this computer: OpenCode's own connections, such as its free
  models and update checks, go on whatever the profile says. A conversation whose profile changed since it started
  reopens only after you accept the change, and an agent cannot accept it for you.
* **Agents you add yourself.** **+ Add your own** in **Settings → Agent list** registers an agent that speaks the Agent
  Client Protocol, on this computer only. An agent with only a terminal interface cannot be added yet. Astera runs it
  only after you confirm its command, arguments and variables, and asks again when they change. Secret variables never
  show on a screen or in a command's output, and saved records and logs hide them, but an agent terminal tab shows its
  live output as it comes.
* **A Job with a coordinator and no Task.** The job window's **Run** stays locked while a Job has no Task, so such a Job
  starts with `astera jobs run --id <jobId>`, or after you add one Task and press **Run**.
* **A new worktree asks about trust.** An Antigravity terminal started in a new worktree asks whether to trust the
  folder, and Astera leaves that answer to you.
* **OpenCode 2.0.0 to 2.0.28 report no status.** Their sessions read as busy all the time. Update to a newer OpenCode.
* **Not yet run with a real account, so shown as Unverified.** A chat coordinating a Run, with any agent that offers it;
  every capability of an agent you add yourself; the chat tab's needs-you mark from a real permission prompt; choosing a
  model in an Antigravity chat; an Antigravity coordinator and reviewer in a Run; a held send going in after a real
  turn; continuing an OpenCode conversation in a chat; handing a conversation over to another agent from History;
  whether Antigravity and OpenCode read the continue memo; pictures and files reaching the model from a chat; Codex
  `/review` and `/compact` from the chat. The support table in the usage guide lists every capability's status.
