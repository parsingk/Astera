// A list pulled down to be read again.
import { useEffect, useState, type ReactElement } from 'react'
import { RefreshControl, type RefreshControlProps } from 'react-native'
import type { ComputerView, View } from '../../../../packages/mobile-client/src'
import { useLook } from './Look'

/** No longer than this, where nothing comes: the line under the computer's name says how it stands. */
const LONGEST_MS = 5_000

export function useRefresh(computer: ComputerView, list: View<unknown> | null): ReactElement<RefreshControlProps> {
  const { c } = useLook()
  const [pulled, setPulled] = useState<{ readAt: number | null } | null>(null)
  const readAt = list?.readAt ?? null
  const busy = pulled !== null && pulled.readAt === readAt
  useEffect(() => {
    if (!pulled) return
    const timer = setTimeout(() => setPulled(null), LONGEST_MS)
    return () => clearTimeout(timer)
  }, [pulled])
  return (
    <RefreshControl
      refreshing={busy}
      onRefresh={() => {
        setPulled({ readAt })
        computer.refresh()
      }}
      tintColor={c.accent}
      colors={[c.accent]}
      progressBackgroundColor={c.card}
    />
  )
}
