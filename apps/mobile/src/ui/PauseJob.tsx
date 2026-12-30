// At the foot of a Job: its run is paused, once that was asked again, or goes on.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { View } from 'react-native'
import type { ComputerView, JobDetail } from '../../../../packages/mobile-client/src'
import { toast } from '../client'
import { actSaid, COMMANDS, pauseSaid, type JobAct } from '../lib/jobs'
import { Button } from './Button'
import { useLook } from './Look'
import { Sheet } from './Sheet'
import { Text } from './Text'
import { Underway } from './Underway'

/** The Job is read again within this once it was done; until then its old button is not pressed twice. */
const READ_MS = 3_000

export function PauseJob({ computer, job, act }: { computer: ComputerView; job: JobDetail; act: JobAct }): ReactNode {
  const { t } = useLook()
  const [asking, setAsking] = useState(false)
  const [sent, setSent] = useState<JobAct | null>(null)
  const here = useRef(true)
  useEffect(() => {
    here.current = true
    return () => void (here.current = false)
  }, [])
  const close = useCallback(() => setAsking(false), [])
  const cmd = COMMANDS[act]
  // One that was sent before this screen was opened is as much on its way
  const checking = computer.unknown.some((c) => c.cmd === cmd && c.target === job.runId)
  const off = checking || sent === act || computer.state.at !== 'live'
  const go = async (): Promise<void> => {
    setAsking(false)
    setSent(act)
    const end = await computer.run(cmd, { id: job.runId! }).end
    const said = actSaid(end, act, t)
    if (said) toast.say(said)
    const again = (): void => {
      if (here.current) setSent(null)
    }
    if (said) again()
    else setTimeout(again, READ_MS)
  }
  return (
    <>
      {act === 'pause' ? <Button kind="plain" icon="pause" label={t('pause')} disabled={off} onPress={() => setAsking(true)} /> : <Button label={t('resume')} disabled={off} onPress={() => void go()} />}
      {(checking || sent === act) && <Underway checking={checking} />}
      {asking && act === 'pause' && (
        <Sheet onClose={close}>
          <View style={{ gap: 8 }}>
            <Text as="sheet" style={{ fontSize: 20, lineHeight: 27 }}>{t('pause.ask')}</Text>
            <Text>{pauseSaid(job, t)}</Text>
          </View>
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <Button grow kind="plain" label={t('cancel')} onPress={close} />
            <Button grow label={t('pause')} disabled={off} onPress={() => void go()} />
          </View>
        </Sheet>
      )}
    </>
  )
}
