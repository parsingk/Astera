// From a code to a paired computer: on its way, the number to compare, and how it ended. To leave it is to call it off.
import { useRouter } from 'expo-router'
import { useEffect, useState, type ReactNode } from 'react'
import { Linking, View } from 'react-native'
import type { PairStep } from '../../../../packages/mobile-client/src'
import { pairing, prefs, useNet, usePairing } from '../client'
import { failureView, systemName } from '../lib/pairing'
import { Button } from '../ui/Button'
import { Down, toJobs } from '../ui/Down'
import { Icon, Ring, type IconName } from '../ui/Icon'
import { Live } from '../ui/Live'
import { useLook } from '../ui/Look'
import { AskNotices } from '../ui/Notices'
import { Badge, Group, Row, Tile } from '../ui/Row'
import { Screen } from '../ui/Screen'
import { MONO, Text } from '../ui/Text'

export default function Pairing(): ReactNode {
  const step = usePairing()
  useEffect(() => () => pairing.leave(), [])
  // Opened by a link: nothing is on its way
  if (step === null) return <Down />
  if (step.at === 'confirm') return <Confirm {...step} />
  if (step.at === 'failed') return step.why === 'cancelled' ? null : <Failed why={step.why} />
  if (step.at === 'paired') return <Connected {...step.computer} />
  return <Connecting />
}

function Connecting(): ReactNode {
  const { t } = useLook()
  const router = useRouter()
  return (
    <Screen foot={<Button kind="plain" label={t('cancel')} onPress={() => router.back()} />}>
      <Live said={[t('pairing.connecting')]} style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 18 }}>
        <Ring size={36} />
        <Text>{t('pairing.connecting')}</Text>
      </Live>
    </Screen>
  )
}

function Confirm({ digits, name, platform }: Extract<PairStep, { at: 'confirm' }>): ReactNode {
  const { c, t } = useLook()
  const router = useRouter()
  return (
    <Screen
      foot={
        <View style={{ gap: 18 }}>
          <View style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10 }}>
            <Ring />
            <Text as="name" style={{ fontWeight: '500', flexShrink: 1 }}>{t('pairing.press')}</Text>
          </View>
          <Button kind="plain" label={t('cancel')} onPress={() => router.back()} />
        </View>
      }
    >
      <Text as="hero">{t('pairing.same')}</Text>
      <View accessible accessibilityLabel={t('pairing.digits', { digits: [...digits].join(' ') })} style={{ flexDirection: 'row', gap: 10 }}>
        {[digits.slice(0, 3), digits.slice(3)].map((half, i) => (
          <View key={i} style={{ flex: 1, minHeight: 96, borderRadius: 20, backgroundColor: c.card, alignItems: 'center', justifyContent: 'center' }}>
            {/* It has to fit its half whatever the text size */}
            <Text adjustsFontSizeToFit numberOfLines={1} colour="strong" style={{ fontFamily: MONO, fontWeight: '500', fontSize: 46, lineHeight: 60, letterSpacing: 3 }}>{half}</Text>
          </View>
        ))}
      </View>
      <Group>
        <Row lead={<Tile icon="pc" />} title={name} sub={systemName(platform)} />
      </Group>
      <Text colour="dim">{t('pairing.differ')}</Text>
    </Screen>
  )
}

function Failed({ why }: { why: Parameters<typeof failureView>[0] }): ReactNode {
  const { t } = useLook()
  const router = useRouter()
  const { title, sub, then } = failureView(why, useNet())
  return (
    <Screen
      foot={
        <>
          {then === 'again' && <Button label={t('retry')} onPress={pairing.again} />}
          {then === 'settings' && <Button label={t('phone.settings')} onPress={() => void Linking.openSettings()} />}
          {then === 'settings' && <Button kind="plain" label={t('retry')} onPress={pairing.again} />}
          {then === 'scan' && <Button label={t('failed.scan')} onPress={() => router.dismissTo('/scan')} />}
          {then !== 'settings' && <Button kind="plain" label={t(then === null ? 'close' : 'cancel')} onPress={() => router.dismissAll()} />}
        </>
      }
    >
      <View style={{ gap: 20 }}>
        <Badge icon={then === 'again' ? 'off' : 'x'} ground="warnSoft" ink="warn" />
        <Text as="hero">{t(title)}</Text>
        {sub !== undefined && <Text colour="dim">{t(sub)}</Text>}
      </View>
      {then === 'again' && (
        <Group>
          <Row lead={<Tile icon="globe" />} title={t('find.network')} sub={t('find.network.sub')} />
          <Row lead={<Tile icon="pc" />} title={t('find.on')} sub={t('find.on.sub')} />
          <Row lead={<Tile icon="phone" />} title={t('find.allowed')} sub={t('find.allowed.sub')} />
        </Group>
      )}
    </Screen>
  )
}

function Connected({ name, grant }: Extract<PairStep, { at: 'paired' }>['computer']): ReactNode {
  const { t } = useLook()
  // It stays what it was while it is answered
  const [asks] = useState(() => !prefs.now().asked && !prefs.now().notices)
  return (
    <Screen back={false} foot={asks ? <AskNotices onEnd={toJobs} /> : <Button label={t('connected.jobs')} onPress={toJobs} />}>
      <View style={{ gap: 20 }}>
        <Badge icon="check" ground="goodSoft" ink="good" />
        <Text as="hero">{t('connected.title', { name })}</Text>
      </View>
      <View style={{ gap: 10 }}>
        <Text as="section">{t('connected.can')}</Text>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <May icon="eye" what={t('can.view')} on />
          <May icon="chat" what={t('can.reply')} on={grant.actions.includes('reply')} />
          <May icon="check" what={t('can.approve')} on={grant.actions.includes('approve')} />
        </View>
        <Text as="sub">{t('connected.change')}</Text>
      </View>
    </Screen>
  )
}

function May({ icon, what, on }: { icon: IconName; what: string; on: boolean }): ReactNode {
  const { c, t } = useLook()
  return (
    <View accessible accessibilityLabel={t(on ? 'can.yes' : 'can.no', { what })} style={{ flex: 1, minHeight: 78, borderRadius: 14, alignItems: 'center', justifyContent: 'center', gap: 6, backgroundColor: on ? c.accentSoft : c.fill }}>
      <Icon name={icon} size={22} colour={on ? 'accent' : 'dim'} />
      <Text as="sub" colour={on ? 'accent' : 'dim'} style={{ fontWeight: '600' }}>{what}</Text>
    </View>
  )
}
