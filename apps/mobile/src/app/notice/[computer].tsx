// Where a press on a notice of the phone leads: to what it was of, as that is now.
import { useLocalSearchParams, useRouter } from 'expo-router'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { after, prefs, toast, useComputer, useLocked } from '../../client'
import { noticeAt } from '../../lib/activity'
import { isGone } from '../../lib/computer'
import { useLook } from '../../ui/Look'
import { useOpen } from '../../ui/News'
import { Screen } from '../../ui/Screen'
import { Skeleton } from '../../ui/Skeleton'

/** No longer than this for the computer to say how it is now; then what was known is gone by. */
const WAIT_MS = 5_000

export default function Notice(): ReactNode {
  const { computer: runtimeId, row, of } = useLocalSearchParams<{ computer: string; row?: string; of?: string }>()
  const { t } = useLook()
  const router = useRouter()
  const open = useOpen()
  const computer = useComputer(runtimeId)
  const locked = useLocked()
  const [from] = useState(Date.now)
  const [late, setLate] = useState(false)
  const done = useRef(false)
  const there = computer !== undefined && !isGone(computer)
  useEffect(() => {
    if (locked || !there) return
    prefs.set({ computer: runtimeId })
    computer.refresh()
    return after(WAIT_MS, () => setLate(true))
    // Once for each press: what it reads is another `computer`
  }, [runtimeId, locked, there])
  const read = there && (computer.activity.readAt ?? -1) >= from
  useEffect(() => {
    if (done.current || locked || (there && !read && !late)) return
    done.current = true
    const at = there ? noticeAt(computer.activity.value, row ?? '', of) : null
    if (!at) toast.say({ title: t(there && !read ? 'note.unreachable' : 'activity.gone'), good: false })
    else if (at.said) toast.say({ title: t(at.said), good: false })
    // Its own place is given to where it leads, or is left
    if (at && open(computer!, at.row, 'replace')) return
    if (router.canGoBack()) router.back()
    else router.replace('/jobs')
  }, [locked, there, read, late, computer, row, of, open, router, t])
  return (
    <Screen side={16}>
      <Skeleton label={t('jobs.reading')} />
    </Screen>
  )
}
