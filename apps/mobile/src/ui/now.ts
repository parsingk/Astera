// The time on a screen that says how long ago things were.
import { useEffect, useState } from 'react'
import { AppState } from 'react-native'

export function useNow(): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const tick = (): void => setNow(Date.now())
    const timer = setInterval(tick, 20_000)
    // The timer stands still while the app is out of sight
    const seen = AppState.addEventListener('change', (to) => void (to === 'active' && tick()))
    return () => {
      clearInterval(timer)
      seen.remove()
    }
  }, [])
  return now
}
