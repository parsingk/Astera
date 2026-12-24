import { useEffect, useState } from 'react'
import type { PreviewForwardMessage, PreviewForwardState } from '../../../core/types'

export type RemotePreviewForwards = Record<string, { local: number; state: PreviewForwardState }>

/** One message folded in: the forward's latest local port and state. The same record back when nothing changed, so a
 *  repeated message redraws nothing. */
export function previewMessage(all: RemotePreviewForwards, m: PreviewForwardMessage): RemotePreviewForwards {
  const had = all[m.forwardId]
  if (had && had.local === m.local && JSON.stringify(had.state) === JSON.stringify(m.state)) return all
  return { ...all, [m.forwardId]: { local: m.local, state: m.state } }
}

/** Every remote preview forward main has told this window about, by forwardId (remote preview design §7.4). Subscribed
 *  once, at the app's root, so a message is never missed between a tab's open and its first draw; a forward nothing was
 *  said about yet is still connecting (lib/remotePreview.ts remoteViewOf). A forward's id is never used again, so an
 *  entry left by a closed tab is read by no one. */
export function useRemotePreviews(): RemotePreviewForwards {
  const [all, setAll] = useState<RemotePreviewForwards>({})
  useEffect(() => window.api.on('remote:preview', (m) => setAll((had) => previewMessage(had, m))), [])
  return all
}
