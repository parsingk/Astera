// What comes up by itself is read out. Android does that with what is in it, by `accessibilityLiveRegion`, which React Native
// has nothing of on an iPhone: there it is told what to say.
import { useEffect, type ReactNode } from 'react'
import { AccessibilityInfo, Platform, View, type ViewProps } from 'react-native'
import { lock } from '../client'
import { createSaying } from '../lib/said'

const say = createSaying({
  now: Date.now,
  may: () => Platform.OS === 'ios' && lock.is() === 'open',
  tell: (said, now) => AccessibilityInfo.announceForAccessibilityWithOptions(said, { queue: !now })
})
/** For what is a live region of its own. `now`: before all else that is being read. */
export function useSaid(said: string | null, now = false): void {
  useEffect(() => {
    if (said) say(said, now)
  }, [said, now])
}

/** `said`: the words that are in it. */
export function Live({ said, now = false, ...rest }: ViewProps & { said: readonly (string | undefined)[]; now?: boolean }): ReactNode {
  useSaid(said.filter(Boolean).join(', '), now)
  return <View accessible accessibilityLiveRegion={now ? 'assertive' : 'polite'} {...rest} />
}
