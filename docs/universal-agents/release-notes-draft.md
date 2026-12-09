# Release notes draft

This text goes under the new version heading in packages/client/CHANGELOG.md when the version is bumped at release.

## @astera-app/client, next version

- `agents.list`, `agents.inspect` and `agents.eligible`: which agents Astera knows, what each can do and has been
  verified for, and which can take a role (worker, reviewer or coordinator) in a Run, with the reason when one cannot.
  Read only; installing is asked only by `astera agents doctor`, which no SDK method sends.
- `tasks.delegate`, `tasks.result`, `tasks.revise`, `tasks.review` and `tasks.cancel`: a coordinator hands a Task with
  acceptance criteria to any eligible agent, reads what it came to (the agent's report kept apart from what Astera
  observed), asks for a follow-up revision, puts the current revision before a chosen eligible reviewer, and stops the
  work. Each of the writes takes an idempotency `key` where it is retried.
- `pickTask` drops `delegation.key` from every published Task: a Task's `delegation` is `{ by, at }` and the caller's
  idempotency key stays on the Host.
- `CollaborationResult`: the fields only an attempt has (`attempt`, `agentId`, `instance`, `modelProviderId`,
  `sessionId`, `report`, the commits, `review` and `refs.diff`) are now optional, since a Task cancelled before its
  first attempt has none. A type widening for readers: code that read them as always present now handles `undefined`.

Migration: nothing to change at runtime. Under strict TypeScript, a reader of `CollaborationResult` may need a check
for the fields that became optional.

