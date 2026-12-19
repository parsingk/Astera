# ADR-011: A plugin declares agents as data, beside closed built-in types

**Status:** accepted, 2026-12-19

## Context

Every agent Astera ran was written into its code: Hermes touched about 70 product files, and even a plain ACP agent
touched the preset list, the catalog, the evidence table, the dialects, the badge table and four message catalogs. The
universal agent platform spec (Phase 7, P1) asks for an agent added by a plugin, with no change to Astera's code,
running through Astera's own ACP transport, terminals, permissions, secrets and process supervision.

The person decided (2026-12-19): ACP and terminal agents, an ACP adapter script allowed (D1); accounts as built-in
agents have them, when the declaration says where the agent keeps its sign in (D2); OpenCode stays built in (D3, see
the amendment to ADR-010); and agents are declared in `package.json`, not made by plugin code (D4).

## Decision

1. **Declared, not registered by code.** `astera.contributes.agents` (Plugin API 2, the `agents.register` permission,
   `engines.astera` of at least the first Astera that reads it) holds up to 4 agents, each with a chat side (`acp`), a
   terminal side (`terminal`) or both, and optionally an `account` block. Astera checks the declaration at install and
   `plugins validate`; no plugin code runs to make, list or start an agent. A program is a `command` found on PATH or a
   `script` in the plugin, which the Host's own Node runs from the installed copy.
2. **Built-in types stay closed.** `PresetKey`, `HomePreset`, `AccountPreset`, `TerminalPresetKey` and their tables keep
   their exhaustiveness checks. Each reader that branches on a preset gains one branch, "a declared agent", answered
   from the declaration's data (`core/agents/declared.ts`). A declared agent's id is `<plugin id>:<agent id>`.
3. **A registration holds the plugin key, not the program line.** Every start reads the line from the installed
   declaration, so the plugin's consent covers it: the install shows each line an agent runs, and an update that adds
   an agent or changes a line, a side, the account variable or its secret lists is an update reason that `--yes`
   refuses and auto-update never applies without the person.
4. **One agent, one listing.** A declaration whose id or program is a built-in agent's, or another installed plugin's,
   is refused. A program's identity is its name without extension, case ignored; through a launcher (`npx`, `uvx`,
   `pipx run`, `node`, `python`, `docker run` and the like) its package or script, version suffix removed. Built-in
   identities include the ACP adapters of built-in agents. An agent a later Astera builds in goes dormant with the
   reason.
5. **A plugin with agents is trusted code,** with or without an entry: the program runs with the person's rights.
6. **Sessions hold the plugin.** Disabling, updating or removing a plugin waits while a chat or terminal of its agents
   runs (`PLUGIN_AGENT_IN_USE`, `--end-sessions`); Safe Mode and a revocation end them. Registrations and accounts of a
   plugin that is gone stay, dormant (`PLUGIN_AGENT_UNAVAILABLE`), and work again on reinstall.

## Consequences

- A new ACP or terminal agent no longer needs an Astera release; a plugin and its consent are enough.
- Every capability of a declared agent reads unverified: no records measure it. Usage, account rolling, History stores
  and model profiles are not offered.
- Built-in agents keep behaviour no declaration can express (Antigravity's status capture, Hermes's gateway, Pi's
  adapter, OpenCode's model profiles); moving them to declarations is not planned.
- Each new reader of presets must remember the declared branch: the exhaustiveness checks do not see it.

## Revisit when

A second structured kind (the spec's `structured-cli`) or an agent behaviour that data cannot describe is needed by more
than one plugin; then a code registration may be weighed against more declaration fields.

## Alternatives rejected

- **Code registration (`register(ctx)` in Host code).** Flexible, but plugin code would run to make and start agents,
  which the consent cannot show and an update could change silently.
- **Opening the preset types to strings.** One code path for all agents, at the price of every exhaustiveness check that
  today catches a built-in agent left out of a table.
- **Storing the program line in each registration.** Per-registration consent, but every account would ask again on
  each update, and a registration could outlive the declaration it copied.

Design: `docs/superpowers/specs/2026-12-19-provider-plugin-sdk-design.md` (local).
