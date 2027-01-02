// At the foot of a Job: its run is paused, once that was asked again, or goes on.
import { useCallback, useState, type ReactNode } from 'react'
import { View } from 'react-native'
import type { ComputerView, JobDetail } from '../../../../packages/mobile-client/src'
import { toast } from '../client'
import { actSaid, COMMANDS, pauseSaid, type JobAct } from '../lib/jobs'
import { useAct } from './act'
import { Button } from './Button'
import { useLook } from './Look'
import { Sheet } from './Sheet'
import { Text } from './Text'
import { Underway } from './Underway'

export function PauseJob({ computer, job, act }: { computer: ComputerView; job: JobDetail; act: JobAct }): ReactNode {
  const { t } = useLook()
  const [asking, setAsking] = useState(false)
  const close = useCallback(() => setAsking(false), [])
  const cmd = COMMANDS[act]
  const { going, checking, off, go: ask } = useAct(computer, cmd, job.runId!)
  const go = async (): Promise<void> => {
    setAsking(false)
    const said = actSaid(await ask(() => computer.run(cmd, { id: job.runId! }).end), act, t)
    if (said) toast.say(said)
  }
  return (
    <>
      {act === 'pause' ? <Button kind="plain" icon="pause" label={t('pause')} disabled={off} onPress={() => setAsking(true)} /> : <Button label={t('resume')} disabled={off} onPress={() => void go()} />}
      {going && <Underway checking={checking} />}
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
