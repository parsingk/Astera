# Waiting screens for blockedScreen.test.ts

Each file is a screen as the Host's live terminal reads it (`@xterm/headless`, 120 x 40, rows top to bottom, trailing
blank rows dropped), the way `blockedReasonOf` receives it.

Captured on 2026-12-20 through a pty (pywinpty) with scratch config folders, no account and a model address nothing
listens on, then rendered with `@xterm/headless`; the working folder is written as `/home/u/project`:

- `claude-folder-trust.json`, `claude-consent.json`, `claude-onboarding-theme.json`, `claude-idle-prompt.json`:
  Claude Code 2.1.353 on Windows.
- `codex-folder-trust.json`, `codex-idle-prompt.json`: codex-cli 0.172.0 on Windows (the trust screen shows in a git
  repository only; with no sign-in codex 0.172 opens at its prompt).

Assembled from the strings in the same two binaries, because showing them needs a signed-in account, a model that asks
for a tool, or a sign-in flow that opens a browser:

- `claude-permission-question.json`: "Do you want to proceed?" and its choices ("Yes", "No, and tell Claude what to do
  differently").
- `claude-login.json`: "Select login method:" and its choices ("Claude account with subscription", "Anthropic Console
  account", "3rd-party platform").
- `codex-approval.json`: "Would you like to run the following command?" and its choices ("Yes, just this once",
  "No, and tell Codex what to do differently").
- `codex-signin.json`: "Sign in with ChatGPT to use Codex as part of your paid plan" and its choices ("Sign in with
  ChatGPT", "Sign in with Device Code", "Use an OpenAI API key").
