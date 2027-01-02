// What this phone may do on a computer and see of it, as the computer said it last, and the way to remove the computer.
import { useLocalSearchParams } from 'expo-router'
import { useState, type ReactNode } from 'react'
import { Alert, View } from 'react-native'
import type { ComputerView } from '../../../../packages/mobile-client/src'
import { client, useComputer } from '../client'
import { isExample } from '../example'
import { isGone } from '../lib/computer'
import { plain } from '../lib/words'
import { Button } from '../ui/Button'
import { Down } from '../ui/Down'
import type { IconName } from '../ui/Icon'
import { useLook } from '../ui/Look'
import { Revoked } from '../ui/Revoked'
import { Group, Part, Setting } from '../ui/Row'
import { Screen } from '../ui/Screen'
import { Sheet } from '../ui/Sheet'
import { Text } from '../ui/Text'

const ACTIONS = [['reply', 'chat'], ['approve', 'check'], ['control', 'pause'], ['start', 'plus']] as const satisfies readonly (readonly [string, IconName])[]

export default function Access(): ReactNode {
  const computer = useComputer(useLocalSearchParams<{ computer: string }>().computer)
  return !computer ? <Down /> : isGone(computer) ? <Revoked computer={computer} /> : <AccessTo computer={computer} />
}

function AccessTo({ computer }: { computer: ComputerView }): ReactNode {
  const { t } = useLook()
  const [asks, setAsks] = useState(false)
  const { grant } = computer
  const name = plain(computer.name)
  const projects = computer.projects.value
  return (
    <Screen side={16} title={t('settings.access')} sub={name} foot={<Button kind="danger" label={t('remove.title', { name })} onPress={() => setAsks(true)} />}>
      <Part title={t('access.can')}>
        <Group inset={58}>
          <Setting icon="eye" title={t('can.view')} value={t(grant.namesOnly ? 'may.names' : 'access.yes')} ink={grant.namesOnly ? 'dim' : 'good'} />
          {ACTIONS.map(([a, icon]) => {
            const may = grant.actions.includes(a)
            return <Setting key={a} icon={icon} title={t(`access.${a}`)} value={t(may ? 'access.yes' : 'access.no')} ink={may ? 'good' : 'dim'} />
          })}
        </Group>
      </Part>
      <Part title={t('settings.projects')} count={projects?.length ?? grant.projects.length}>
        {projects && projects.length > 0 && (
          <Group inset={58}>
            {projects.map((p) => (
              <Setting key={p.id} icon="files" title={plain(p.name)} />
            ))}
          </Group>
        )}
        {projects?.length === 0 && <Text colour="dim" style={{ paddingHorizontal: 4 }}>{t('access.noProjects')}</Text>}
        {!isExample(computer) && <Text as="small" style={{ paddingHorizontal: 4 }}>{t('connected.change')}</Text>}
      </Part>
      {asks && <Remove computer={computer} name={name} onClose={() => setAsks(false)} />}
    </Screen>
  )
}

function Remove({ computer, name, onClose }: { computer: ComputerView; name: string; onClose(): void }): ReactNode {
  const { t } = useLook()
  const [at, setAt] = useState<'asks' | 'goes' | 'failed'>('asks')
  // As it was when the person was asked
  const [live] = useState(computer.state.at === 'live')
  const example = isExample(computer)
  const remove = (): void => {
    setAt('goes')
    client.remove(computer.runtimeId).then(
      // That it is away was said before
      ({ told }) => void (live && !told && !example && Alert.alert(t('remove.untold'), t('remove.untold.sub'))),
      () => setAt('failed')
    )
  }
  return (
    <Sheet onClose={onClose}>
      <View style={{ gap: 10 }}>
        <Text as="sheet" style={{ fontSize: 20, lineHeight: 27 }}>{t('remove.title', { name })}</Text>
        <Text>{t(example ? 'remove.example' : live ? 'remove.text' : 'remove.here')}</Text>
        {!live && !example && <Text as="sub" colour="warn" style={{ lineHeight: 21 }}>{t('remove.away')}</Text>}
        {at === 'failed' && <Text colour="warn">{t('remove.failed')}</Text>}
      </View>
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <View style={{ flex: 1 }}><Button kind="plain" label={t('cancel')} onPress={onClose} /></View>
        <View style={{ flex: 1 }}><Button kind="danger" label={t('delete')} disabled={at === 'goes'} onPress={remove} /></View>
      </View>
    </Sheet>
  )
}
