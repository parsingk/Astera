# Changelog

`@astera-app/client` is versioned apart from the Astera app. [docs/sdk.md](https://github.com/parsingk/Astera/blob/main/docs/sdk.md)
is the guide.

## 0.11.0

For Astera 1.5.14. An older Host leaves out what it does not know.

- `run.paused` and `run.resumed`: a Run with work left was stopped, or goes on. Both carry the `Run`. A `switch` over every
  event type needs a case for each, and an older Host refuses them in `types`.
- `session.turn_ended`: a session came to the end of a turn and asks nothing. It carries `{ session }`. A `switch` over every
  event type needs a case for it too.
- `session.input_needed` is told of a Codex session in a terminal (Codex 0.163 and later), and of a permission the agent of
  a Task asks for, with the Job, the Run and the Task it is of. Neither was told before.
- A session event names its project (`projectId`), when the session is in one.
- `SessionSources.conversation` can be `store`: a session of an agent in a terminal, whose conversation is read where the
  agent itself keeps it. A `switch` over it needs a case for that.
- The `prompt` of a Codex session in a terminal is known: `sources.prompt` is `osc7501`, not `none`, for Codex 0.163 and
  later says so itself.
- A check says how many tests it ran (`CheckResult.tests`: `passed`, `failed`, `skipped`), when its run configuration names
  a test report, and what each failed test failed with (`CheckDiagnostic.detail`).
- `tasks.result` names the commit the checks ran on (`observed.checkedCommit`), the one that work is at now
  (`currentCommit`) and whether the code changed since (`changedSinceChecks`), for work in a worktree of its own.
- A Task whose checks a person runs again (`astera tasks recheck`) says so while they run (`Task.recheck`), and why when
  they could not be run (`Task.recheckFailed`). Its `status` does not change, so no event tells of it.

## 0.10.0

For Astera 1.5.12. Everything new is optional to read, and an older Host simply leaves it out.

- `Run.blocked`, on `runs.get` and `runs.list`: the sessions of a Run that wait on their own screen for a person, each with
  its `sessionId`, a `reason` (`consent`, `folder-trust`, `sign-in`, `permission-question` or `approval`) and `since`.
  `runs.wait` and `jobs.wait` can now end with the state `blocked`, which carries the same marks: a `switch` over the wait
  states needs a case for it.
- A Job across several computers: `computer` names the paired computer a Task or an attempt ran on, and a Run's
  timeline has the kinds `remote-lost`, `remote-back`, `remote-fetched` and `remote-moved`, with `commits` and `moved`.
- An agent coordinator can be any registered agent that opens in a terminal, no longer only Antigravity or OpenCode.
- `runs.follow` goes on correctly in a Run whose timeline is longer than the Host keeps.

## 0.9.0

- `agents.list`, `agents.inspect` and `agents.eligible`: which agents Astera knows, what each can do and has been
  verified for, and which can take a role (worker, reviewer or coordinator) in a Run, with the reason when one cannot.
  Read only; installing is asked only by `astera agents doctor`, which no SDK method sends. `agents.eligible` entries
  carry `statusReason`, the reason for a status other than `supported` (apart from `reason`, why an entry is not
  eligible).
- `tasks.delegate`, `tasks.result`, `tasks.revise`, `tasks.review` and `tasks.cancel`: a coordinator hands a Task with
  acceptance criteria to any eligible agent, reads what it came to (the agent's report kept apart from what Astera
  observed), asks for a follow-up revision, puts the current revision before a chosen eligible reviewer, and stops the
  work. Each of the writes takes an idempotency `key` where it is retried. `tasks.delegate` takes `validate`, the checks
  the result must pass, as `tasks.add` takes them.
- `pickTask` drops `delegation.key` from every published Task: a Task's `delegation` is `{ by, at }` and the caller's
  idempotency key stays on the Host.
- `CollaborationResult`: the fields only an attempt has (`attempt`, `agentId`, `instance`, `modelProviderId`,
  `sessionId`, `report`, the commits, `review` and `refs.diff`) are now optional, since a Task cancelled before its
  first attempt has none. A type widening for readers: code that read them as always present now handles `undefined`.
  `modelProviderId` is any provider's id rather than only `'unknown'`, and `modelProfileId` and `modelProfileName` name
  the model profile an attempt ran on.
- `tasks.create` takes an optional `reviewer` (an account id or an external agent id that `agents.eligible` lists as
  eligible to review in that Run): every review of the Task uses it. A Host without the `task-reviewer` feature
  refuses it with `VERSION_MISMATCH` rather than dropping it.
- An agent coordinator: `jobs.create` takes `coordinator: { agentId, workerAccountId? }`, a registered Antigravity or
  OpenCode agent (its `ext_` id) that coordinates the Job's Runs, with the Claude or Codex account its workers run on.
  A Host without the `agent-coordinator` feature refuses it with `VERSION_MISMATCH`. A Job reads `coordinatorAgentId`,
  `coordinatorAgentKind` (`'chat'` when the agent coordinates from a chat session) and `workerAccountId`, and a Task
  added to such a Job without accounts runs on its worker account.
- Model profiles: a Job's and a Task's `modelProfileId` (an `mp_` id) is the OpenCode model profile its external agent
  Tasks run on, and a Task's `reviewer` may name one (`{ agentId, modelProfileId }`). `requireDifferentModel` asks that
  each review be by another model than the work; a review reads `modelIndependence` (`same-model`, `different-model` or
  `model-unknown`), and `modelRefusal` when it will be refused for that reason.
- `Run.externalUsage` (`ExternalAgentUsage[]`): on `runs.get`, what each external agent (ACP) reported about its own
  usage over the Run's attempts, per agent: `attempts` that reported, the `tokens` (input, output, total, thought and
  cache) and `costs` (one entry per currency) it sent in its own units, and the model, model profile, runtime and
  billing kind (`subscription`, `metered-api`, `local` or `unknown`) they were for. Apart from `tokens` and
  `coordinatorTokens` and never added to them; absent when no attempt reported any.
- `HostSession` (with `SessionAgent`, `SessionSources` and `AcpLifecycle`): a row of `call('sessions-list')` and
  `call('sessions-create')`. A row of an agent session (started with `astera sessions create --agent`) keeps `agent`,
  `lifecycle` and `restartOf`, which the client dropped before, `skipsChecks` when it runs without permission checks,
  and its `model`; a claude or codex row is unchanged. A `call('sessions-read')` answer keeps `model` and `modelUsage`.

New fields come from the Astera that ships them or later; an older one never sends them.

Migration: nothing to change at runtime. Under strict TypeScript, a reader of `CollaborationResult` may need a check
for the fields that became optional.

## 0.8.0

- `CheckResult.revision`, `CheckResult.revisionNotHead`, `CompletionCheckDetail.revision` and
  `CompletionCheckDetail.revisionNotHead` (the Astera that ships them or later; an
  older one never sends them): the commit a completion check plugin's result named, as Astera judged it, and
  `revisionNotHead: true` when that was another commit than the Task's, which made the result `unknown`.

Migration: nothing to change. The fields are optional.

## 0.7.0

- `CheckResult.unknown` and `CompletionCheckDetail.unknown` (the Astera that ships them or later; an older one never
  sends them): `unknown: true` on a check whose `status` is `error` means it ran but could not tell whether the work
  passes: a completion check plugin said so, its result was for another commit or for a folder holding changes in no
  commit, or it was still pending after 30 minutes. The Task waits on the same `check-unavailable` question as for a
  check that could not be made.

Migration: nothing to change. The field is optional.

## 0.6.0

- External agent workers (the Astera that ships them or later, which announces the `external-agents` feature; against
  an older one `tasks.create` with an `externalAgentId` refuses with `VERSION_MISMATCH` before sending anything, since
  that Host would ignore it): `tasks.create` takes `externalAgentId`, an external agent registered in Astera's
  Settings, Agents (`ext_` and 8 hex), that works the Task in the Run folder instead of accounts. Give it or
  `accountIds` and `agentProfileId`, not both; with it no coordinator account is read.
- `Task.externalAgentId`: the external agent a Task names. A worker attempt it made (`TaskAttempt.externalAgent`, on
  `tasks.get`) carries the agent's `id` and `name`; its `provider` and `accountId` are then placeholders.

Migration: nothing to change. Every addition is optional.

## 0.5.0

- Agent profiles (the Astera that ships agent profiles or later; an older one answers these with `VERSION_MISMATCH`):
  `agentProfiles.list()` and `agentProfiles.get(idOrName)` read the profiles a person made in Astera or with
  `astera agent-profiles`, each an `AgentProfile` (its accounts in order, the shared MCP servers it leaves out as
  `mcpExclude`, its `permission`: `inherit`, `bypass` or `ask`, and `sandbox`, whether its sessions start in their agent
  CLI's own sandbox, absent from an Astera before the sandbox).
- `jobs.create` and `tasks.create` take `agentProfileId`, an id or a name (the Astera that ships agent profiles or
  later; an older one ignores it on `jobs.create` and refuses `tasks.create` without `accountIds`). A Job's Tasks run
  as its profile unless a Task names its own, and the profile never picks the coordinator. A Task with a profile and no
  `accountIds` runs on the profile's accounts, so `tasks.create` no longer needs the Job's coordinator account for it.
- `Job.agentProfileId` and `Task.agentProfileId`: the profile they run as, by its id. A `Run`'s worker attempts
  (`TaskAttempt.agentProfileId`) carry it too.
- `AgentProfile.archivedAt` and `AgentProfile.archivedReason` (the Astera that records them or later; an older one
  leaves them out): when an archived profile was archived, and the one line a person gave as why. A restore clears both.
- `Job.archivedProfiles` on `jobs.list` and `jobs.get` (the same Astera; an older one leaves it out): the names of the
  archived profiles a scheduled Job that is not paused uses. Its fires wait instead of making a Run until they are
  restored.
- A session's `sandboxed` and `sandboxKind` (the Astera that ships the sandbox or later; an older one leaves them out):
  whether it runs in its agent CLI's own sandbox, and what protection that is, `sandbox`, or `deny-only` for Claude
  Code on Windows, where only its deny rules hold.
- A check's `outsideSandbox` (the Astera that runs a sandboxed Task's checks in its sandbox or later; an older one leaves
  it out): the check ran outside any sandbox though the Task's workers were sandboxed, as Claude Code on Windows has
  none. A sandboxed Task's other checks run inside its workers' sandbox, and one that cannot be put there is `error`.
- A Task's `reviewFileToolsOnly`, and the same on its completion detail (the same Astera; an older one leaves it out):
  its last review ran with Claude Code's file-tool protection only, since an agent profile's switch sandboxed the work
  and Claude Code has no sandbox on Windows.
- A check's `hiddenEnv` (the same Astera; an older one leaves it out): the variables Astera's Credentials list kept from
  the check's environment, by name, never a value.
- Token totals (the Astera that ships observe mode or later; an older one leaves them out): `runs.get` carries `tokens`,
  what the Run's Tasks' sessions spent, and `coordinatorTokens`, what its coordinator spent, apart; `tasks.get` carries
  the Task's `tokens`. Each is a `TokenTotals` (`input`, `output`, `total`), absent when the Host read none. No cost in
  money.

## 0.4.0

- The GitHub lifecycle (Astera 1.4.15 or later; an older one leaves these out): a Job's `github`
  (`GitHubLifecyclePolicy`: which CI checks decide, and the bounds of reruns and waits), a Run's `github`
  (`GitHubLifecycle`: the pull request Astera bound for its branch, its head, the CI checks of that head with a
  `verdict` and the check that failed first, and a `state`), and a GitHub issue source's `capturedBodyHash` and
  `capturedUpdatedAt` on `JobSource`.
- `GitHubLifecycle.failing.class` and `summary`: why the first failing check failed, as Astera classified it (test,
  build, lint, typecheck, infrastructure, timeout, permission, configuration, environment, cancelled, unknown).
- `GitHubLifecycle.state` also says where a Run's lifecycle Task stands while it works: `pr-ready`, `awaiting-push`,
  `repairing`, `reviewing`, `waiting-for-user`, `ci-infrastructure-failure` (a rerun of the head's CI in flight, or a
  question about one) and `exhausted`, and `merge-ready` once its review found the pull request ready (a script that
  switches on every state meets eight more). `GitHubLifecycle.mergeReady` holds the head and when while merge-ready
  holds, `invalidated` says why it was withheld or withdrawn, and `pr.reviewDecision` is GitHub's own review decision.
- `Task.kind`: `'lifecycle'` for the Task Astera adds once every other Task of a GitHub lifecycle Run is completed, to
  carry the Run through GitHub. It has no worker, and `tasks.create` on that Run is refused while it is open.
- Nine event types: `github.pr_bound`, `github.pr_created` (the pull request is one Astera opened), `github.head_changed`,
  `github.ci_passed`, `github.ci_failed`, `github.ci_rerun_requested` (a CI run of the head was rerun through Astera: by
  Astera itself when it failed for a reason outside the code, within the Job's `maxInfrastructureReruns`, or by a
  person's answer or command), `github.source_changed`, `github.merge_ready` (the review passed and the pull request is
  ready to merge) and `github.merge_ready_invalidated` (merge-ready withheld by the verdict or withdrawn since), each
  carrying the `Run` it moved. A script that switches on every `EventType` meets nine more.
- Seven `GateKind`s for the questions Astera asks about a GitHub lifecycle round: `github-no-ci` (no CI on the pushed
  head), `github-ci-cap` (the wait ran past `ciWaitMinutes`), `github-external-head` (a head Astera did not push),
  `github-pr-ambiguous` (several open pull requests), `github-pr-closed` (the bound pull request was closed or merged),
  `github-ci-outside` (CI failed for a reason outside the code, again for one Astera could not classify, or a repair
  fixed nothing) and `github-carry` (the round could not be taken to GitHub). Their `options` are among `wait`, `no-ci`, `continue`, `retry`, `rerun`, `mark-failed` and `pr-<n>`;
  `questions.answer` takes one of them.
- `GitHubLifecycle.pushedSha` (the commit Astera last pushed), `externalHead` (a head Astera did not push), `base` (the
  pull request's base as bound, with `reboundAt` after a retarget), `repair` (the lifecycle Task's repair attempt
  against the Job's budget, and while a repair runs its `subject`: GitHub CI, a local check, or the review's findings)
  and `noCi` (a person chose to go on without CI for the head).
- `GitHubLifecycle.review`: where Astera's review of the lifecycle Task stands, `running`, `passed`, or
  `found-issues` with the number of blocking issues the last review found.
- Ten `RunEventKind`s for a GitHub lifecycle Run's steps on its timeline (`runs.follow`): `github-pr-bound`,
  `github-pr-created`, `github-pushed`, `github-ci-started`, `github-ci-failed`, `github-ci-rerun`, `github-ci-passed`,
  `github-merge-ready`, `github-invalidated` and `github-source-changed`, each with the commit, check, pull request or
  reason (`github-invalidated`: the `GitHubInvalidatedReason`) in its `summary`, empty for `github-source-changed`. A
  script that switches on every `RunEventKind` meets ten more.

## 0.3.0

- A Job's `source`: the job source and the item it was made from (`{ id, itemId, label, title?, url? }`, `title` the item's own, at most 300 characters), when Astera made it
  from a ticket, a Linear issue or a GitHub issue, say. It needs Astera 1.4.14 or later; an older one leaves it out.
- `call()` of `jobs-create-from-source` answers with the Job's public fields, as `jobs.create` does.
- Completion check plugins: a Task's check list can name `plugin:<pluginId>`. `CheckResult` (and the completion read
  model's `CompletionCheckDetail`) gains the status `error`, a plugin's check that could not be made, and the optional
  `summary`, `diagnostics` (`CheckDiagnostic`: `file?`, `line?`, `message`, `severity?`; at most 20, none for a
  passed check), `diagnosticsTotal` (how many findings the plugin gave, when more than `diagnostics` holds), `externalUrl`
  and `skipped` (a person let the round go on without it; its status is `not-run`). Events (`task.*` and
  `completion.*`) carry a check's `diagnosticsTotal` and not its findings: `tasks.get` and `completion.get` read them.
  A script that switches on four statuses meets a fifth. The question a check that could not be made opens has the new `GateKind` `check-unavailable`, answered with
  `retry`, `skip-check` or `mark-failed`. It needs Astera 1.4.14 or later; an older one has no plugin checks.
- The error code `PLUGIN_CAPABILITY_MISSING` (exit 6): a Task's check names a plugin that is not installed, does not
  offer completion checks, or is disabled. `bodyCodeOf` reads it, and the remote codes, from a refusal's body. It
  comes from Astera 1.4.14 or later.

## 0.2.0

- Three session events in the public event log: `session.input_needed` (a session waits on a person, for a permission
  or a question), `session.limit_waiting` (it stops at a usage limit) and `session.account_switched` (it goes on under
  another account). Each carries the session it is about, typed `EventSession`, and names it in the event's new
  `sessionId`.

The session events need Astera 1.4.13 or later: an older one refuses them in `types` with `INVALID_ARGUMENTS`. The rest
needs Astera 1.4.12 or later, as 0.1.0 did.

## 0.1.0

The first release on npm. A client for the Astera Host on this machine, the one the desktop app, the `astera` command
and the MCP server reach:

- Projects, Jobs, Runs, Tasks, questions and completion as typed calls, and `call()` for any other Host command.
- `events.list`, `events.cursor` and `events.subscribe` on the Host's public event log.
- Stable error codes, request ids for calls that change something, and deadlines and cancellation on every call.
- ESM and CommonJS, with types, on Node 22 or later.

It needs Astera 1.4.12 or later.
