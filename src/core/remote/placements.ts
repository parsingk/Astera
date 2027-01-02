// What one computer hands a paired one to work on, and the names both use for it (several-remotes design §8). The sender is a
// Job's Host (exec/remoteWork.ts), the receiver the remote's (host/placements). Everything here is read from another computer,
// so each reader takes only the fields it knows and refuses the rest. Web-safe: a screen reads the names too.
import type { ConvergencePolicy, PlacementState } from '../orchestration/types'

/** The hello capability of a Host that takes work orders. */
export const PLACEMENTS_CAPABILITY = 'remote.placements'

/** The two `-media` read the videos and images the work made, before and after its folder is let go (Mobile M3d design §3). They
 *  are of `TASK_MEDIA_CAPABILITY` (outputs.ts). */
export const PLACEMENT_READS = ['placements-match', 'placements-wait', 'placements-media', 'placements-media-chunk'] as const
export const PLACEMENT_CONTROLS = ['placements-upload', 'placements-start', 'placements-answer', 'placements-fetch', 'placements-stop', 'placements-release'] as const

/** One piece of a bundle on the wire, before it is encoded: what a frame of the Gateway carries with room to spare. */
export const PIECE_BYTES = 700 * 1024
export const BUNDLE_MAX = 512 * 1024 * 1024
/** How many commits one `placements-match` asks about. */
export const CANDIDATES_MAX = 256

const OBJECT_ID = /^[0-9a-f]{40}([0-9a-f]{24})?$/
export const isObjectId = (v: unknown): v is string => typeof v === 'string' && OBJECT_ID.test(v)

/** The longest one `placements-wait` waits. */
export const PLACEMENT_WAIT_MAX = 25_000
/** Of what a worker said: each at most this many characters, and this many of them. */
export const NEWS_TEXT_MAX = 4096
export const NEWS_MAX = 200

/** A key names a folder on the receiver, so nothing but what `RemoteWork.key` is made as passes. */
export const isPlacementKey = (v: unknown): v is string => typeof v === 'string' && /^plc_[0-9a-f]{32}$/.test(v)

/** Why the remote does not do what was asked. `PLACEMENT_PIECES` and `PLACEMENT_BUSY` are answered by asking again: the first
 *  names the pieces it holds, the second is a worker still starting. */
export type PlacementRefusal =
  | 'PLACEMENT_STOPPED'
  | 'PLACEMENT_PROJECT'
  | 'PLACEMENT_ACCOUNT'
  | 'PLACEMENT_CHECK'
  | 'PLACEMENT_PIECES'
  | 'PLACEMENT_BUNDLE'
  | 'PLACEMENT_BASE'
  | 'PLACEMENT_DISK'
  | 'PLACEMENT_TOO_BIG'
  | 'PLACEMENT_UNKNOWN'
  | 'PLACEMENT_BUSY'
  | 'PLACEMENT_RUNNING'
  | 'PLACEMENT_ANSWERED'

export interface PlacementOrder {
  projectId: string
  base: string
  title: string
  spec: string
  accountIds: string[]
  checkIds?: string[]
  review?: true
  convergence?: ConvergencePolicy
  /** The commits the remote lacks, sent before in pieces; null when it has the base already. */
  bundle: { sha256: string; pieces: number } | null
}

/** One line a worker sent, as `placements-wait` carries it. */
export interface PlacementNews {
  id: string
  at: string
  type: 'status' | 'escalation'
  subject: string
  body: string
  /** The question it answers, when it is an answer. */
  replyTo?: string
}

/** What `placements-wait` says of one key that changed. The ids are the remote's. */
export interface PlacementReport {
  key: string
  /** Given back as `seen`: the same one means nothing changed. */
  digest: string
  state: PlacementState
  jobId?: string
  runId?: string
  taskId?: string
  /** The session that works on it now. */
  sessionId?: string
  news: PlacementNews[]
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const words = (v: unknown): v is string => typeof v === 'string' && v.trim() !== ''
const ids = (v: unknown): v is string[] => Array.isArray(v) && v.every(words) && new Set(v).size === v.length
export const isSha256 = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)
export const isPieceCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= Math.ceil(BUNDLE_MAX / PIECE_BYTES)

const COUNTS = ['maxFixAttempts', 'maxReviewRounds', 'maxTotalMinutes'] as const
function convergenceOf(v: unknown): ConvergencePolicy | null {
  if (!isRecord(v) || Object.keys(v).some((k) => k !== 'blockingSeverity' && !(COUNTS as readonly string[]).includes(k))) return null
  const out: ConvergencePolicy = {}
  for (const k of COUNTS) {
    const n = v[k]
    if (n === undefined) continue
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1) return null
    out[k] = n
  }
  if (v.blockingSeverity !== undefined) {
    if (v.blockingSeverity !== 'high' && v.blockingSeverity !== 'medium') return null
    out.blockingSeverity = v.blockingSeverity
  }
  return out
}

/** The order in `v`, or null when a field is not what it must be. */
export function placementOrderOf(v: unknown): PlacementOrder | null {
  if (!isRecord(v)) return null
  const { projectId, base, title, spec, accountIds, checkIds, review, bundle } = v
  if (!words(projectId) || !isObjectId(base) || !words(title) || !words(spec) || !ids(accountIds) || accountIds.length === 0) return null
  if (checkIds !== undefined && !ids(checkIds)) return null
  if (review !== undefined && typeof review !== 'boolean') return null
  const convergence = v.convergence === undefined ? undefined : convergenceOf(v.convergence)
  if (convergence === null) return null
  if (bundle !== null && !(isRecord(bundle) && isSha256(bundle.sha256) && isPieceCount(bundle.pieces))) return null
  return {
    projectId,
    base,
    title,
    spec,
    accountIds,
    ...(checkIds !== undefined && checkIds.length > 0 ? { checkIds } : {}),
    ...(review === true ? { review } : {}),
    ...(convergence !== undefined ? { convergence } : {}),
    bundle: bundle === null ? null : { sha256: bundle.sha256 as string, pieces: bundle.pieces as number }
  }
}
