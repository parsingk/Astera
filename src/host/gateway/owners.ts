// The app session a gateway token's owner stands for: a pty or proc by its meta, an ACP chat session by its own `acp_` id.
import type { PtyRegistry } from '../registry'
import type { ProcRegistry } from '../procRegistry'
import type { AcpSessionManager } from '../acpSessions'
import { isAcpSessionId } from '../../core/acpSessions/ids'

export function sessionOfOwner(
  ownerId: string,
  d: { registry: Pick<PtyRegistry, 'metaOf'>; procs: Pick<ProcRegistry, 'list'>; acp: () => Pick<AcpSessionManager, 'has'> | null }
): string | undefined {
  if (isAcpSessionId(ownerId)) return d.acp()?.has(ownerId) ? ownerId : undefined
  const meta = d.registry.metaOf(ownerId) ?? d.procs.list().find((e) => e.id === ownerId)?.meta ?? null
  return meta && (meta.kind === 'session' || meta.kind === 'chat' || meta.kind === 'agent') ? meta.id : undefined
}
