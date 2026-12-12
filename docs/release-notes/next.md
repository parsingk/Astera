## Preview

* **Antigravity can go on by itself after a usage limit.** Tick **Wait for the limit to reset, then resume
  automatically** at the start of an Antigravity terminal, or on a Run's Antigravity coordinator. Astera waits for the
  reset and sends one message to continue, only when the agent is idle and shows no prompt. It is off unless you tick
  it, and no resume through a real reset has been observed yet.

## Known limitations

* **Antigravity and accounts.** Astera cannot roll work across Antigravity accounts, and Account selection is not
  available for Antigravity.
* **Models and profiles in agent terminals.** An Antigravity or OpenCode terminal session starts without a model
  choice, and Antigravity and OpenCode sessions take no agent profile.
* **A new worktree asks about trust.** An Antigravity terminal started in a new worktree asks whether to trust the
  folder, and Astera leaves that answer to you.
* **OpenCode 2.0.0 to 2.0.28 report no status.** Their sessions read as busy all the time. Update to a newer OpenCode.
* **Not yet run with a real account, so shown as Unverified.** The chat tab's needs-you mark from a real permission
  prompt; choosing a model in an Antigravity chat; an Antigravity coordinator and reviewer in a Run; a held send going
  in after a real turn; continuing an OpenCode conversation in a chat; handing a conversation over to another agent
  from History; whether Antigravity and OpenCode read the continue memo; pictures and files reaching the model from a
  chat; Codex `/review` and `/compact` from the chat. The support table in the usage guide lists every capability's
  status.
