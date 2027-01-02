// Where the connection to a computer stops, step by step, and what to look at then.
import { useLocalSearchParams, useRouter } from 'expo-router'
import type { ReactNode } from 'react'
import { Linking, View } from 'react-native'
import type { ComputerView } from '../../../../packages/mobile-client/src'
import { useCheck, useComputer, useNet, useNetwork } from '../client'
import { isGone, networkSaid } from '../lib/computer'
import { diagnosis, verdict, type Is, type Step } from '../lib/diagnose'
import { clock } from '../lib/time'
import { plain } from '../lib/words'
import { Button } from '../ui/Button'
import { Down } from '../ui/Down'
import { Icon, Ring, type IconName } from '../ui/Icon'
import { Live } from '../ui/Live'
import { useLook } from '../ui/Look'
import { Revoked } from '../ui/Revoked'
import { Group, Part, Row, Tile } from '../ui/Row'
import { Screen } from '../ui/Screen'
import { Text } from '../ui/Text'
import type { Palette } from '../ui/theme'
import type { Key } from '../words'

const SHOWN = { ok: ['check', 'good', 'goodSoft'], bad: ['x', 'bad', 'badSoft'], unknown: ['more', 'dim', 'fill'] } as const satisfies Record<Is, readonly [IconName, keyof Palette, keyof Palette]>

/** What to do where it is one thing. */
const HELP: Partial<Record<Key, Key>> = {
  'note.offline': 'note.offline.sub',
  'note.denied': 'note.denied.sub',
  'note.off': 'note.off.sub',
  'note.other-computer': 'diagnose.other.sub',
  'note.phone-older': 'failed.phone-older.sub',
  'note.computer-older': 'failed.computer-older.sub',
  'diagnose.busy': 'diagnose.busy.sub',
  'diagnose.failed': 'diagnose.failed.sub'
}

export default function Diagnose(): ReactNode {
  const computer = useComputer(useLocalSearchParams<{ computer: string }>().computer)
  return !computer ? <Down /> : isGone(computer) ? <Revoked computer={computer} /> : <DiagnosisOf computer={computer} />
}

function DiagnosisOf({ computer }: { computer: ComputerView }): ReactNode {
  const { c, t, language } = useLook()
  const router = useRouter()
  const on = useNetwork()
  const net = useNet()
  const { state, at, again } = useCheck(computer)
  const { is, said } = verdict(state, net)
  const [icon, ink, ground] = SHOWN[is]
  const { addresses } = computer
  const more = ({ what, is: step }: Step): string | undefined => {
    if (what === 'network' && step === 'ok' && on !== 'none') return networkSaid(on, t)
    if (what !== 'answer' || step === 'unknown') return undefined
    return step === 'ok' || addresses.length === 1 ? addresses[0] : t('diagnose.addresses', { n: addresses.length })
  }
  const help = HELP[said]
  const silent = said === 'diagnose.unreachable'
  /** What helps more than to look again. */
  const first =
    said === 'note.other-computer'
      ? { label: t('revoked.again'), onPress: () => router.push('/scan') }
      : said === 'note.denied' && { label: t('phone.settings'), onPress: () => void Linking.openSettings() }
  return (
    <Screen
      side={16}
      title={t('settings.diagnose')}
      sub={plain(computer.name)}
      foot={
        <>
          {first && <Button {...first} />}
          <Button kind={is === 'bad' && !first ? 'primary' : 'plain'} label={t('diagnose.again')} disabled={is === 'unknown'} onPress={again} />
        </>
      }
    >
      <Live said={[t(said)]} style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
        <View style={{ width: 52, height: 52, borderRadius: 26, alignItems: 'center', justifyContent: 'center', backgroundColor: c[ground] }}>{is === 'unknown' ? <Ring size={26} /> : <Icon name={icon} size={28} colour={ink} width={2.6} />}</View>
        <View style={{ flex: 1 }}>
          <Text as="sheet">{t(said)}</Text>
          {at !== null && <Text as="sub">{t('diagnose.at', { time: clock(at, language) })}</Text>}
        </View>
      </Live>
      <Group inset={56}>
        {diagnosis(state, net).map((s) => (
          <StepRow key={s.what} step={s} more={more(s)} />
        ))}
      </Group>
      {help && <Text style={{ paddingHorizontal: 4 }}>{t(help)}</Text>}
      {silent && (
        <Part title={t('diagnose.find')}>
          <Group>
            <Row lead={<Tile icon="globe" />} title={t('diagnose.find.network')} sub={t('diagnose.find.network.sub')} />
            <Row lead={<Tile icon="pc" />} title={t('find.on')} sub={t('find.on.sub')} />
            <Row lead={<Tile icon="phone" />} title={t('find.allowed')} sub={t('find.allowed.sub')} />
          </Group>
        </Part>
      )}
    </Screen>
  )
}

function StepRow({ step, more }: { step: Step; more?: string }): ReactNode {
  const { c, t } = useLook()
  const [icon, ink, ground] = SHOWN[step.is]
  return (
    <View accessible accessibilityLabel={[t(`diagnose.${step.what}`), more, t(step.word)].filter(Boolean).join(', ')} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingHorizontal: 16, paddingVertical: 11 }}>
      <View style={{ width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: c[ground] }}>
        <Icon name={icon} size={16} colour={ink} width={2.6} />
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text as="name">{t(`diagnose.${step.what}`)}</Text>
        {more !== undefined && <Text as="sub">{more}</Text>}
      </View>
      <Text as="sub" colour={ink} style={{ flexShrink: 1, maxWidth: '40%', textAlign: 'right', fontWeight: step.is === 'unknown' ? '400' : '600' }}>{t(step.word)}</Text>
    </View>
  )
}
