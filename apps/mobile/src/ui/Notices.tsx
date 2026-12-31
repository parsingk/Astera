// What the person is told of, and when: in the settings, and asked once after the first computer.
import { useState, type ReactNode } from 'react'
import { Linking, Platform, Pressable, View } from 'react-native'
import Link from '../../modules/astera-link'
import { prefs, usePrefs } from '../client'
import { quietSaid } from '../lib/wheel'
import { turnOn, useNoticeState } from '../notices'
import { Button } from './Button'
import { useLook } from './Look'
import { Quiet } from './Quiet'
import { Group, Part, Setting, Switch, Tile } from './Row'
import { Text } from './Text'

const isAndroid = Platform.OS === 'android'

export function Notices(): ReactNode {
  const { c, t, language } = useLook()
  const { notices, asks, ends, replies, content, quiet, hold } = usePrefs()
  const state = useNoticeState()
  const [open, setOpen] = useState(false)
  if (!notices || state !== 'on')
    return (
      <Part title={t('tab.activity')}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, paddingLeft: 14, borderRadius: 16, backgroundColor: c.card }}>
          <Tile icon="bell" />
          <View accessible style={{ flex: 1 }}>
            <Text as="name">{t('notices.off')}</Text>
            <Text as="small">{t('notices.off.sub')}</Text>
          </View>
          <Button label={t('notices.on')} height={44} onPress={() => void turnOn()} />
        </View>
      </Part>
    )
  // The phone wakes the app: read with each drawing, for it is set in the phone's own settings
  const asleep = !isAndroid && Link.wakes() === 'off'
  return (
    <Part title={t('tab.activity')}>
      <Group inset={58}>
        <Switch icon="ask" title={t('notices.asks')} on={asks} onPress={() => prefs.set({ asks: !asks })} />
        <Switch icon="check" title={t('notices.ends')} on={ends} onPress={() => prefs.set({ ends: !ends })} />
        <Switch icon="chat" title={t('notices.replies')} on={replies} onPress={() => prefs.set({ replies: !replies })} />
        <Switch icon="eye" title={t('notices.content')} on={content} onPress={() => prefs.set({ content: !content })} />
        <Setting icon="pause" title={t('notices.quiet')} value={quietSaid(quiet, language, t)} onPress={() => setOpen(true)} />
        {isAndroid && <Switch icon="bell" title={t('notices.awake')} on={hold} onPress={() => prefs.set({ hold: !hold })} />}
      </Group>
      <Text as="small" style={{ paddingHorizontal: 4 }}>{t(isAndroid ? 'notices.awake.sub' : asleep ? 'notices.asleep' : 'notices.wakes')}</Text>
      {asleep && (
        <Pressable accessibilityRole="button" onPress={() => void Linking.openSettings()} style={({ pressed }) => ({ alignSelf: 'flex-start', minHeight: 44, marginTop: -8, paddingHorizontal: 4, justifyContent: 'center', opacity: pressed ? 0.6 : 1 })}>
          <Text colour="accent" style={{ fontWeight: '600' }}>{t('notices.asleep.open')}</Text>
        </Pressable>
      )}
      {open && <Quiet onClose={() => setOpen(false)} />}
    </Part>
  )
}

/** `onEnd`: it was answered, one way or the other, and is not asked again. */
export function AskNotices({ onEnd }: { onEnd(): void }): ReactNode {
  const { c, t } = useLook()
  const [asking, setAsking] = useState(false)
  const end = (): void => {
    prefs.set({ asked: true })
    onEnd()
  }
  return (
    <View style={{ gap: 16, padding: 20, borderRadius: 20, backgroundColor: c.card }}>
      <View accessible style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
        <Tile icon="bell" />
        <View style={{ flex: 1 }}>
          <Text as="name">{t('join.ask')}</Text>
          <Text as="sub">{t(isAndroid ? 'join.android' : 'join.ios')}</Text>
        </View>
      </View>
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <View style={{ flex: 1 }}><Button kind="plain" height={48} label={t('join.later')} disabled={asking} onPress={end} /></View>
        <View style={{ flex: 1 }}>
          <Button
            height={48}
            label={t('join.yes')}
            disabled={asking}
            onPress={() => {
              setAsking(true)
              void turnOn().finally(end)
            }}
          />
        </View>
      </View>
    </View>
  )
}
