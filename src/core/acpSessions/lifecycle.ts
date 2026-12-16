// The ACP session lifecycle (spec §3.3 plus the plan's Ruling edges). No imports: the renderer lists this file in
// tsconfig.web.json, so it must stay free of node:* and of any module that reaches it. Ruling 29 adds recovering →
// disconnected: a native resume refused once its agent answered (a chat on a model profile whose agent did not take the
// profile's model) closes that agent and leaves the session disconnected, as it was.
export type AcpLifecycle =
  | 'created' | 'starting' | 'ready' | 'running' | 'awaitingApproval' | 'canceling'
  | 'disconnected' | 'recovering' | 'unknown' | 'closing' | 'closed' | 'failed'

export const LIFECYCLE_EDGES: Readonly<Record<AcpLifecycle, readonly AcpLifecycle[]>> = {
  created: ['starting', 'failed'],
  starting: ['ready', 'failed', 'closing'],
  ready: ['running', 'closing', 'disconnected', 'failed'],
  running: ['ready', 'awaitingApproval', 'canceling', 'disconnected', 'failed'],
  awaitingApproval: ['running', 'canceling', 'disconnected', 'failed'],
  canceling: ['ready', 'unknown'],
  disconnected: ['recovering', 'closing'],
  recovering: ['ready', 'unknown', 'disconnected'],
  unknown: ['closing', 'recovering'],
  closing: ['closed'],
  closed: [],
  failed: ['closing']
}

export class LifecycleError extends Error {
  constructor(from: AcpLifecycle, to: AcpLifecycle) {
    super(`an ACP session cannot go from ${from} to ${to}`)
    this.name = 'LifecycleError'
  }
}

export function nextLifecycle(from: AcpLifecycle, to: AcpLifecycle): AcpLifecycle {
  if (!LIFECYCLE_EDGES[from]?.includes(to)) throw new LifecycleError(from, to)
  return to
}

/** The states stop walks before 'closing' (the cancel's own outcome, ready or unknown, is then reached by the caller). */
export function stopPath(from: AcpLifecycle): AcpLifecycle[] {
  if (from === 'running' || from === 'awaitingApproval') return ['canceling']
  if (from === 'recovering') return ['unknown']
  return []
}

export function stateOf(l: AcpLifecycle): 'working' | 'waiting' | 'unknown' {
  if (l === 'running' || l === 'canceling') return 'working'
  if (l === 'awaitingApproval') return 'waiting'
  return 'unknown'
}

export function chatStatusOf(l: AcpLifecycle): 'idle' | 'working' | 'waiting' {
  const s = stateOf(l)
  return s === 'unknown' ? 'idle' : s
}

/** What a Host start makes of a record left in `l`: nothing is running, so nothing stays live. */
export function restartMapping(l: AcpLifecycle): AcpLifecycle {
  switch (l) {
    case 'created':
    case 'starting':
      return 'failed'
    case 'ready':
    case 'running':
    case 'awaitingApproval':
      return 'disconnected'
    case 'canceling':
    case 'recovering':
      return 'unknown'
    case 'closing':
      return 'closed'
    default:
      return l
  }
}

export const NATIVE_RESUME_FROM: readonly AcpLifecycle[] = ['disconnected', 'unknown']
export const CHECKPOINT_FROM: readonly AcpLifecycle[] = ['disconnected', 'unknown', 'failed', 'closed']
