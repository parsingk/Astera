# What a real Codex does with a text

`node scripts/codex-prompts/run.mjs` starts the `codex` on this computer's `PATH` in a terminal, with the arguments and the
hook Astera starts it with, and goes through what a text sent to it can meet: a permission question that is allowed, denied or
left open, a turn that is interrupted, a limit that is near, the menu after a plan, a turn that failed. Its state is told and the
text is typed by the code a Host does both with (`codexTurn.ts`, `codexAsk.ts`, `sessionDriver.ts`). The last line is `8 held`.

Codex draws those questions and menus itself, and a new version may draw others. Run this when Astera takes up a newer Codex; CI
has no Codex and does not run it. It takes about half a minute, uses no account and sends nothing out: `model.ts` answers on
`127.0.0.1`, and Codex runs in a folder of its own that is deleted after.
