# ADR-010: OpenCode stays an ACP agent until a provider contract exists

**Status:** accepted, 2026-12-07; amended 2026-12-19 (OpenCode stays built in, see the end)

## Context

The Plugin Ecosystem spec (PE-H) lists an "OpenCode Provider" among the official plugins, written on the premise of an
Intelligent Workspace document and a provider SDK. Neither exists: no document of that name, no provider contract, and
no plugin can contribute an agent. What does exist is the built-in ACP client (`src/core/acp/*`) with an OpenCode
preset (`opencode acp`) in Settings, which already works Tasks and reviews them.

That path had gaps the spec's PE-08 names: no OpenCode version check (only the ACP protocol version), a stop that kills
the process without ACP `session/cancel`, macOS and Linux ending the child but not its children, and no run against a
real OpenCode.

The person decided (2026-12-07): hold the plugin with this record, and harden the built-in ACP path instead.

## Decision

1. **No OpenCode plugin and no catalog entry.** OpenCode stays an ACP agent registered in Settings from its preset. A
   plugin release waits for an agent provider extension contract.
2. **The environment stays a block list.** OpenCode reads its model providers' keys from the environment, so the agent
   gets the Host's environment minus Astera's own keys, the parent session's keys and the person's Credentials list
   (`agentChildEnv`, the driver's `env(cwd)`), and so does the run that asks its version. An allow list would break
   every provider it does not name.
3. **The hardening lives in the generic ACP path,** checked on the OpenCode preset: an agent added from a preset keeps
   the preset's key; a preset may carry how to ask the agent's version and a minimum, which Test and every start
   enforce (`acp/version.ts`); a worker whose Dispatch closes is sent `session/cancel` and refused any further
   permission before it is killed (an external review is killed as before: a reviewer cannot write); on macOS and Linux
   every ACP agent runs in its own process group, which is ended whole.

## Consequences

- Nothing about OpenCode is shown as supported that is not: no resume, usage, account rolling or model choice.
- A later downgrade below the minimum is caught at the next start, not only at Test.
- Every ACP worker gets the cancel and every ACP agent the process group, not only OpenCode.
- OpenCode's own defaults stand (measured 2026-12-07): it can send work to its free model even with another provider
  configured, and it reads `~/.claude/CLAUDE.md` and Claude skills. Astera says so in docs/jobs.md and Settings rather
  than changing them (the person's decision).

## Revisit when

An agent provider extension contract exists (an "ACP agent" plugin kind or a provider SDK). OpenCode then moves to a
plugin that declares the preset, the version rule and its capability table through that contract.

## Alternatives rejected

- **An "ACP agent" plugin kind now.** Findable in the catalog, but it fixes a provider contract on one agent's
  evidence, before a second provider shows what the contract must hold.
- **An allow-listed environment for OpenCode.** Safer on paper, but OpenCode's providers each read their own keys, so
  the list would have to track OpenCode's provider list.

Design: `docs/superpowers/specs/2026-12-07-batch-c-gitlab-opencode-design.md` (local), section 9.

## Amendment, 2026-12-19

The provider contract this record waited for exists: a plugin declares agents in `astera.contributes.agents`
(ADR-011). OpenCode does not move to it. The person decided (2026-12-19) that OpenCode stays built in: its model
profiles are code no declaration expresses, and the agents people added from its preset would lose what the preset
gives them. A plugin that declares OpenCode, by its program or its package, is refused as any built-in
agent is, so it is never listed twice. "Revisit when" above is closed.
