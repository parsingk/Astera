# GitLab Integration

An official Astera plugin for GitLab, gitlab.com or a server of your own: issues you mark become Job proposals, a Task's
work is held to the pipeline GitLab ran on that exact commit, and agents can read issues, merge requests, pipelines and
job logs, and open or comment on a merge request only after you press Send.

## What it does

- **Connections.** Add a GitLab by its address (`https://gitlab.com`, or a server of your own, at its root or under a path
  such as `https://example.com/gitlab`). Astera first asks whether the plugin may reach that address, then asks you for a
  token bound to it. The panel shows the GitLab version and the token's scopes (GitLab 16.0 or later says them):
  `read_api` is enough to read, `api` is needed to open and comment on merge requests.
- **Watches and proposals.** In a project's panel, watch a GitLab project for issues carrying a label (`astera` by
  default), checked every 5 minutes (1 to 60). A new issue with the label becomes a proposal in that project's panel and
  in the status bar (`GitLab 3`). The same issue is never proposed twice, also after it is edited or Astera restarts. The
  first check of a new watch proposes the newest 50 open issues with the label. **Make a job** opens Astera's own window
  for making a job from that issue, where you make it; **Hide** removes the proposal. A proposal also goes when the issue
  closes or loses the label, or when a job from it exists.
- **Job source.** In the Jobs view, GitLab is a source: search the open issues of the watched projects and make a job
  from one. The issue's description reaches the job as quoted evidence, never as an instruction.
- **Completion check.** Add `plugin:@astera-app/gitlab-integration` to a Task's checks. The plugin finds the GitLab
  project from the folder's `origin` remote (https, `git@host:path` or `ssh://`), or from the link you set in the panel,
  and looks only at the pipeline GitLab ran for the folder's HEAD:

  | GitLab says about HEAD | The check |
  |---|---|
  | The commit is not on GitLab | unknown: push the branch, then check again |
  | No pipeline yet | waits up to 10 minutes, then unknown |
  | created, waiting for resource, preparing, pending, running, scheduled | waits |
  | success | passed |
  | failed | failed, with up to 20 failed jobs (or an outside CI's failed commit statuses) |
  | canceled, skipped, manual | unknown: a person decides |

  A pipeline of another commit never answers for HEAD. When the branch has an open merge request, the check names it.
- **Merge requests and pipelines.** For the panel's project: the current branch's open merge request, whether its head is
  HEAD, its pipeline and failed jobs, and the latest pipelines.
- **Agent tools**, only through a connection with **Allow AI agents** on (off by default): `connections`, `issues`,
  `issue`, `merge_requests`, `merge_request`, `pipelines`, `pipeline_jobs`, `job_log` (the last 16 KB) to read, and
  `create_merge_request` and `comment_merge_request`, which wait for your Send on a card in the panel showing the exact
  request. A merge request already open from that branch into that target is answered, not opened again; the same call
  asked again waits on the same card, so a comment is never posted twice. What agents asked shows in the panel's AI agents
  part, as Astera recorded it.

## What it does not do

- Push a branch, open a merge request on its own, merge, or run or retry a pipeline.
- Webhooks: it polls. Nothing listens for GitLab.
- Issue comments, labels, assignment or closing.
- Merged results pipelines (GitLab Premium): they run on a merge commit, not the branch head, so the check does not find
  them and says unknown.
- A pipeline longer than Astera's 30 minutes for a check round ends as unknown.

## What it asks for, and why

| Permission | Why |
|---|---|
| `network.request` | Every request to GitLab goes through Astera's broker; `https://gitlab.com` is granted with the install, any other address when you add it |
| `panels.register`, `commands.register` | The panel, its sidebar view and the status bar item |
| `workspace.read` | The panel knows its project, so watches and proposals are kept per project |
| `jobs.read` | To drop a proposal once a job was made from its issue |

## Trust level

Trusted: it has Host code, which runs on your computer with your rights, as every plugin with Host code does. Its Host
code never sees your token: Astera fills it into each request for the address it is bound to and takes its value out of
every answer.

## What agents can do

Read what the token can read on a connection with Allow AI agents on, and ask to open or comment on merge requests, which
only happens after your Send. What an agent reads goes to its model provider. A connection's switch turns off by itself
when its address is allowed again or now reaches this computer or the local network.

## Data it keeps

In the plugin's own storage: the connections (address, name, the token's secret name, the agent switch), the watches, each
watch's checkpoint and the iids it has seen (5,000 at most), the proposals (200 a project at most), and the GitLab project
a project is linked to by hand. The token is a panel secret Astera keeps. Removing the plugin removes them.

## What was verified, and against what

Unit tests with a mocked GitLab API. The real run against GitLab CE and a GitLab Runner is recorded here after it is
done. gitlab.com was not run with a real account.

## License

Apache-2.0
