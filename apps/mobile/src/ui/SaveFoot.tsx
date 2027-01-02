// Under a video or an image: it is saved to this phone, how far that is, and what came of it.
import { useFocusEffect } from 'expo-router'
import { useCallback, useSyncExternalStore, type ReactNode } from 'react'
import { Linking, Platform, Pressable, View } from 'react-native'
import type { ComputerView, OutputRow } from '../../../../packages/mobile-client/src'
import { saves, shows } from '../client'
import { farSaid, saveSaid } from '../lib/save'
import { plain } from '../lib/words'
import { Button } from './Button'
import { Icon } from './Icon'
import { Live } from './Live'
import { useLook } from './Look'
import { readerOf, type Source } from './open'
import { Text } from './Text'

/** `onAgain`: the file there is now is opened. */
export function SaveFoot({ computer, f, source, onAgain }: { computer: ComputerView; f: OutputRow; source: Source; onAgain(): void }): ReactNode {
  const { c, t } = useLook()
  const now = useSyncExternalStore(saves.on, saves.now)
  const { runtimeId } = computer
  const key = JSON.stringify([source.cmd, source.args])
  // Not while another screen is over this one: a line there says what came of it
  useFocusEffect(
    useCallback(() => {
      const off = shows(runtimeId, key, 'card')
      return () => {
        off()
        saves.seen(runtimeId, key)
      }
    }, [runtimeId, key])
  )
  const mine = now.at !== 'none' && now.runtimeId === runtimeId && now.key === key ? now : null

  if (mine?.at === 'saving') {
    const { bytes, size, waits } = mine
    const percent = Math.floor((bytes / size) * 100)
    const title = !waits ? t('save.now') : waits.on === undefined ? t('film.link') : t('outputs.offline', { name: plain(waits.on) })
    return (
      <View style={{ minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 12, paddingLeft: 16, paddingRight: 6, paddingVertical: 8, borderRadius: 16, backgroundColor: c.card }}>
        <View accessible accessibilityRole="progressbar" accessibilityLabel={title} accessibilityValue={{ min: 0, max: 100, now: percent }} style={{ flex: 1, gap: 7 }}>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 12 }}>
            <Text as="sub" colour={waits ? 'warn' : 'strong'} style={{ fontWeight: '600' }}>{title}</Text>
            <Text as="sub">{farSaid(bytes, size)}</Text>
          </View>
          <View style={{ height: 4, borderRadius: 2, backgroundColor: c.fill }}>
            <View style={{ width: `${percent}%`, height: 4, borderRadius: 2, backgroundColor: waits ? c.warn : c.accent }} />
          </View>
        </View>
        <Pressable accessibilityRole="button" onPress={saves.cancel} style={({ pressed }) => ({ minHeight: 44, paddingHorizontal: 12, justifyContent: 'center', opacity: pressed ? 0.6 : 1 })}>
          <Text as="name" style={{ fontSize: 15 }}>{t('cancel')}</Text>
        </Pressable>
      </View>
    )
  }
  const done = t(Platform.OS === 'ios' ? 'save.done.ios' : 'save.done')
  if (mine?.at === 'saved')
    return (
      <>
        <Text as="small" center>{t('save.kept')}</Text>
        <Live said={[done]} style={{ minHeight: 52, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingHorizontal: 16, paddingVertical: 8, borderRadius: 16, backgroundColor: c.goodSoft }}>
          <Icon name="check" colour="good" width={2.4} />
          <Text as="name" colour="good" style={{ flexShrink: 1 }}>{done}</Text>
        </Live>
      </>
    )
  const failed = mine && saveSaid(mine.why, mine.size, t)
  const other = now.at === 'saving'
  return (
    <>
      {failed ? (
        <Live said={[failed.title, failed.sub]} style={{ gap: 2 }}>
          <Text as="sub" colour="bad" center style={{ fontWeight: '600' }}>{failed.title}</Text>
          {failed.sub !== undefined && <Text as="small" center>{failed.sub}</Text>}
        </Live>
      ) : (
        <Text as="small" center>{t(other ? 'save.other' : 'save.kept')}</Text>
      )}
      {failed?.then === 'reopen' ? (
        <Button kind="plain" label={t('film.reopen')} onPress={onAgain} />
      ) : failed?.then === 'settings' ? (
        <Button kind="plain" label={t('phone.settings')} onPress={() => void Linking.openSettings()} />
      ) : (
        <Button
          icon="save"
          label={t('save')}
          disabled={other || failed?.then === 'nothing' || computer.state.at !== 'live'}
          onPress={() => saves.start({ runtimeId, key, name: f.rel, size: f.size, read: readerOf(runtimeId, source) })}
        />
      )}
    </>
  )
}
