// Whether the person asked the phone for less movement: what slides or grows is then where it goes at once.
import { useEffect, useRef, type RefObject } from 'react'
import { AccessibilityInfo } from 'react-native'

export function useStill(): RefObject<boolean> {
  const still = useRef(false)
  useEffect(() => {
    void AccessibilityInfo.isReduceMotionEnabled().then((less) => void (still.current = less))
    const changed = AccessibilityInfo.addEventListener('reduceMotionChanged', (less) => void (still.current = less))
    return () => changed.remove()
  }, [])
  return still
}
