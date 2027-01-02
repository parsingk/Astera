import { Bot, Puzzle } from 'lucide-react'
import { AGENT_MARKS, OPENAI_MARK, OPENCODE_MARK } from '../../../core/agents/marks'
import type { Provider } from '../../../core/types'
import { agentBadgeKindOf, type AgentBadgeKind } from '../lib/agentStatusBar'
import { PICK_KIND_LABEL } from '../lib/sessionPick'
import { useDeclaredAgentList } from '../lib/pluginRows'

/** CLI kind badge for account and history rows.
 *  Claude = the ✳ glyph (the Claude tone used throughout the app), Codex = the OpenAI mark.
 *  This branching is not folded into a descriptor — the icons are SVG paths and glyphs, not data, and the
 *  shape differs fundamentally per provider. Putting JSX in the table would break meta.ts's "no imports" rule. */
export function ProviderBadge({ provider }: { provider?: Provider }): React.JSX.Element {
  if (provider === 'codex') {
    return (
      <span className="provider-badge codex" title="Codex">
        <svg width="12" height="12" viewBox={OPENAI_MARK.viewBox} fill="currentColor" aria-hidden="true">
          <path d={OPENAI_MARK.d} />
        </svg>
      </span>
    )
  }
  return (
    <span className="provider-badge claude" title="Claude">
      ✳
    </span>
  )
}

/** The badge of a registered agent: the ones Astera knows draw their own marks in currentColor, a declared agent its
 *  plugin's (`agentId`: its key), any other agent a bot. */
export function AgentBadge({ kind, agentId }: { kind: AgentBadgeKind; agentId?: string }): React.JSX.Element {
  if (kind === 'plugin') return <DeclaredBadge agentId={agentId} />
  if (kind === 'opencode') {
    return (
      <span className="provider-badge opencode" title="OpenCode">
        <svg width="10" height="12" viewBox={OPENCODE_MARK.viewBox} fill="none" aria-hidden="true">
          <path d={OPENCODE_MARK.faint} fill="currentColor" opacity="0.45" />
          <path d={OPENCODE_MARK.d} fill="currentColor" fillRule="evenodd" />
        </svg>
      </span>
    )
  }
  if (kind === 'custom') {
    return (
      <span className="provider-badge custom">
        <Bot size={12} aria-hidden="true" />
      </span>
    )
  }
  const { viewBox, d } = AGENT_MARKS[kind]
  return (
    <span className={`provider-badge ${kind}`} title={PICK_KIND_LABEL[kind]}>
      <svg width="12" height="12" viewBox={viewBox} fill="none" aria-hidden="true">
        <path d={d} fill="currentColor" fillRule="evenodd" />
      </svg>
    </span>
  )
}

/** An agent's mark by its catalog id, as the agent list's tiles and the empty screen's first-session guide draw it: Claude's
 *  and Codex's as their accounts show them (`native`), every other one's own mark, a declared agent's from its plugin, a
 *  bot for one Astera has no mark for. The element itself, not a component around it, so a caller's tree still holds a
 *  ProviderBadge or an AgentBadge. */
export function agentMarkOf(agentId: string, native: boolean): React.JSX.Element {
  if (native) return <ProviderBadge provider={agentId === 'codex' ? 'codex' : 'claude'} />
  return <AgentBadge kind={agentBadgeKindOf(agentId) ?? 'custom'} agentId={agentId} />
}

/** A declared agent's badge (provider plugin SDK §11): the one path its plugin declares, in currentColor as the built-in
 *  marks are; a bot when it declares none; a puzzle once the list no longer holds it, as its logo was in the plugin. Its
 *  own component, so the list is read on every draw whichever kind the caller passes. */
function DeclaredBadge({ agentId }: { agentId?: string }): React.JSX.Element {
  const a = useDeclaredAgentList().agents.find((x) => x.key === agentId)
  if (a === undefined) {
    return (
      <span className="provider-badge plugin">
        <Puzzle size={12} aria-hidden="true" />
      </span>
    )
  }
  return <AgentMark mark={a.icon ?? null} title={a.name} />
}

/** A declared agent's own mark, in currentColor as the built-in marks are, or a bot when it declares none: its badge, and
 *  the consent's before the plugin is installed (provider plugin SDK §6), where no list holds it yet. */
export function AgentMark({ mark, title }: { mark: { viewBox: string; d: string } | null; title?: string }): React.JSX.Element {
  return (
    <span className="provider-badge plugin" {...(title !== undefined ? { title } : {})}>
      {mark !== null ? (
        <svg width="12" height="12" viewBox={mark.viewBox} fill="none" aria-hidden="true">
          <path d={mark.d} fill="currentColor" fillRule="evenodd" />
        </svg>
      ) : (
        <Bot size={12} aria-hidden="true" />
      )}
    </span>
  )
}
