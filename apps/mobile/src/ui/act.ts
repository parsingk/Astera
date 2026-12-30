import { useEffect, useRef, useState } from 'react'
import type { ChangeEnd, ComputerView } from '../../../../packages/mobile-client/src'

/** What it was done to is read again within this once it was done; until then its old button is not pressed twice. */
const READ_MS = 3_000

/** A button that asks a computer for one thing: whether that is on its way, and `off` while it cannot be pressed. */
export function useAct(computer: ComputerView, cmd: string, target: string): { going: boolean; checking: boolean; off: boolean; go(run: () => Promise<ChangeEnd>): Promise<ChangeEnd> } {
  const [sent, setSent] = useState<string | null>(null)
  const here = useRef(true)
  useEffect(() => {
    here.current = true
    return () => void (here.current = false)
  }, [])
  // One that was sent before this screen was opened is as much on its way
  const checking = computer.unknown.some((c) => c.cmd === cmd && c.target === target)
  const going = checking || sent === cmd
  return {
    going, checking, off: going || computer.state.at !== 'live',
    go: async (run) => {
      setSent(cmd)
      const end = await run()
      const again = (): void => {
        if (here.current) setSent(null)
      }
      if (end.at === 'done') setTimeout(again, READ_MS)
      else again()
      return end
    }
  }
}
