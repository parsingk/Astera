# Jira Integration

An official Astera plugin for Jira Cloud: issues that match a watch become Job proposals, a Run's ending can be reported
back to the issue it came from when you press Send, and agents can read issues and ask to comment on or move one, which
happens only after you press Send.

## What it does

- **Connections.** Add a Jira Cloud site (`https://acme.atlassian.net`) with the email of your Atlassian account and an
  API token made at id.atlassian.com. Astera first asks whether the plugin may reach that site (tick **Allow sending too**
  there to comment and move issues, or press **Allow sending** on the connection later), then asks you for the token.
  Astera keeps the token and builds the Basic auth header from it for each request; the plugin's code never sees it. A
  token made with scopes reaches Jira through `api.atlassian.com`: tick **This token has scopes** before checking the
  address. The panel shows the account's name, its time zone and what the connection can do (read, comment and move
  issues). At most 10 connections.
- **Watches and proposals.** In a project's panel, watch a Jira project by its key (`ENG`) with filters picked in the
  panel, never typed JQL: labels (any of them; `astera` by default), the assignee (anyone, you, or nobody), the issue
  types, and the status categories (To Do and In Progress when none is picked). A watch is checked every 5 minutes (1 to
  60), at most 20 watches in all. A new matching issue becomes a proposal in that project's panel and in the status bar
  (`Jira 3`, with the report cards waiting). The same issue is never proposed twice in a project, also after it is
  edited or Astera restarts. The first check of a new watch proposes the newest 50 matching issues. **Make a Job** opens
  Astera's own window for making a Job from that issue, where you make it; **Hide** removes the proposal, and no watch of
  the project proposes that issue again. A proposal also goes when the issue no longer matches the watch, is gone, or a
  Job was made from it (within about 20 seconds); when Jira cannot be asked about the proposals, they stay and the
  watch's row says so. A watch needs a connection whose check passed. When the account names no time zone, a check
  reads from 14 hours before the last issue it saw, so no issue is missed.
- **Job source.** In the Jobs view, Jira is a source: search the open issues of the watched projects and make a Job from
  one. Astera lists an issue by its key (`ENG-12`). The issue's description and latest comments reach the Job as quoted
  evidence, never as an instruction.
- **Report back.** When a Run of a Job made from an issue completes or fails, the Reports part of the panel shows a card
  for it: a comment written from what Astera kept (the Job's name, the Run's number and outcome, its Tasks, the commit its
  work ended on, the pull request), in your language, which you can edit, and a status transition you may pick (none is
  picked). Nothing goes to Jira until you press **Send**. An ending sent or dismissed is never offered again; a card
  whose comment went but whose move failed retries only the move. Runs made before the plugin was installed are not
  offered, and at most 100 cards wait.
- **Agent tools**, only through a connection with **Allow AI agents** on (off by default): `connections`,
  `search_issues` (by the same structured filters), `issue` (its description and latest 10 comments) and `transitions`
  to read, and `comment_issue` and `transition_issue`, which wait for your Send on a card in the panel showing the exact
  request, for 10 minutes. What agents asked shows in the panel's AI agents part, as Astera recorded it.

## What it does not do

- Jira Data Center or Server: Jira Cloud only.
- Create, edit, assign or delete issues; change fields, labels or sprints.
- Write anything to Jira without your press: no automatic comment or transition when a Run ends.
- Webhooks: it polls. Nothing listens for Jira.
- Accept typed JQL: every query is built from the filters, each value quoted.

## What it asks for, and why

| Permission | Why |
|---|---|
| `network.request` | Every request to Jira goes through Astera's broker; `https://api.atlassian.com` is granted with the install (for tokens with scopes), a site when you add it |
| `panels.register`, `commands.register` | The panel, its sidebar view and the status bar item |
| `workspace.read` | The panel knows its project, so watches, proposals and report cards are kept per project |
| `jobs.read` | To drop a proposal once a Job was made from its issue, and to find the Jobs made from its issues |
| `runs.read`, `tasks.read` | To see a Run of such a Job end, and what its Tasks did, for the report card |

## Trust level

Trusted: it has Host code, which runs on your computer with your rights, as every plugin with Host code does. Its Host
code never sees your token: Astera builds the Basic auth header for each request to the site it is bound to and takes the
token, in every form it is sent, out of every answer.

## What agents can do

Read what the token can read on a connection with Allow AI agents on, and ask to comment on or move an issue, which only
happens after your Send. What an agent reads goes to its model provider. Agents are allowed only on a connection whose
check passed; a connection whose token has scopes allows them only while its own Allow sending is on, and turning that
off turns its agents off too. The switch turns off by itself when the site is allowed again.

## Data it keeps

In the plugin's own storage: the connections (site, email, name, the token's secret name, whether it may write, the agent
switch), the watches, each watch's checkpoint and the issue ids it has seen (5,000 at most), the proposals (200 a project
at most), the issues hidden in a project (5,000 at most), the report cards waiting (100 at most), the endings already
sent or dismissed while their Runs exist (2,000 at most), and when the plugin first looked for endings. The token is a
panel secret Astera keeps. Removing a connection removes its watches and cards; removing the plugin removes everything.

## What was verified, and against what

- Unit tests with a mocked Jira API (139).
- A screen check on 2026-12-07 against a local fake of the Jira Cloud REST v3 endpoints the plugin uses, on this computer,
  through a scratch Astera Host and the panel on a hidden desktop, Umbra and Sirius, Korean and English:
  - adding the connection: Astera's address prompt with Allow sending too, the token prompt, and the fake receiving
    Basic auth for the email (the account, its time zone and read, comment and move shown);
  - a watch on `ENG` with the `astera` label: two proposals (an issue with another label left out), the status bar at
    `Jira 2`; a new issue proposed by Check now; Make a Job opened Astera's window listing the issues by key, and the
    proposal left the panel and the bar about 12 seconds after the Job was made;
  - a Run of that Job ended: its report card, Done picked, Send: the fake received the comment
    as Atlassian Document Format with its link, then the transition; the card left;
  - the agent tools through `astera plugins call`: connections, search_issues and issue answered; comment_issue posted
    after Send; transition_issue sent nothing after Decline and the agent was told so.
- Not run: a real Jira site or account, a token with scopes through `api.atlassian.com`, a failed Run's card on screen (a
  Run fails only after a Task's failure limit; the card is unit-tested), Jira's rate limit.

## License

Apache-2.0
