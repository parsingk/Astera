# Waiting screens for blockedScreen.test.ts

Each file is a screen as the Host's live terminal reads it (`@xterm/headless`, 120 x 40, rows top to bottom, trailing
blank rows dropped), the way `blockedReasonOf` receives it.

Every file was captured through a pty (pywinpty, 120 x 40) on Windows with scratch config folders and no account, then
rendered with `@xterm/headless`; the working folder is written as `/home/u/project`. Claude Code 2.1.353 and
codex-cli 0.172.0, each started the way Astera starts a session (codex with `-c check_for_update_on_startup=false` and
the task as its argument, so no update notice shows).

Captured on 2026-12-20:

- `claude-folder-trust.json`, `claude-consent.json`, `claude-onboarding-theme.json`, `claude-idle-prompt.json`.
- `codex-folder-trust.json` (the trust screen shows in a git repository only), `codex-idle-prompt.json` (a config with
  its own model provider, which skips sign-in).

Captured on 2026-12-21:

- `claude-permission-question.json`: `--permission-mode default` (2.1.353 starts in auto mode, which asks nothing),
  `ANTHROPIC_BASE_URL` at a local stand-in model that answers the task with a Bash `npm test` tool call.
- `claude-login.json`: an empty config folder, Enter on the theme screen, then the login method screen; nothing chosen.
  A folder that finished its first start but holds no sign-in shows no screen: Claude opens at its prompt with "Not
  logged in · run /login" in its corner, which is no dialog and is not marked.
- `codex-approval.json`: `approval_policy = "on-request"` (0.172 refuses `untrusted`) and a model provider at the same
  stand-in, which answers with an `exec_command` call asking for `require_escalated`.
- `codex-signin.json`: an empty `CODEX_HOME` with the default provider; nothing chosen, so no browser opened.

Captured on 2026-12-28:

- `claude-repository-trust.json`: Claude Code 2.1.358 on Linux, 120 x 30, started in a worktree no entry of
  `.claude.json` trusts. In a git repository it asks about the repository and names the folder it was opened from. An
  entry for the worktree alone is still enough for it not to ask (measured the same day).

Captured on 2026-12-30:

- `codex-plan.json`: codex-cli 0.172.0 in Plan mode (Shift+Tab), with a stand-in model that answers with a proposed plan.
  The capture kept no blank rows; they are put back where Codex draws them, and the plan's own words are changed.
- `codex-hooks-review.json`: codex-cli 0.172.0 started with a hook given by `-c` whose trusted hash is not the one it
  computes. It says nothing of its state there (no OSC 7501 record).

Each test moves the cursor of these screens onto every numbered choice too: a person may move it and walk away.
