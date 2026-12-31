// From when to when nothing is told of.
import { useMemo, useState, type ReactNode } from 'react'
import { View } from 'react-native'
import { prefs } from '../client'
import { halfHours, isNoTime } from '../lib/wheel'
import { Button } from './Button'
import { Live } from './Live'
import { useLook } from './Look'
import { Toggle } from './Row'
import { Sheet } from './Sheet'
import { Text } from './Text'
import { Wheel } from './Wheel'

export function Quiet({ onClose }: { onClose(): void }): ReactNode {
  const { t, language } = useLook()
  const [quiet, setQuiet] = useState(prefs.now().quiet)
  const hours = useMemo(() => halfHours(language), [language])
  const all = useMemo(() => hours.map((h) => h.said), [hours])
  // One that was kept between two half hours begins on the one before it
  const at = (minute: number): number => hours.findLastIndex((h) => h.minute <= minute)
  const none = isNoTime(quiet)
  return (
    <Sheet onClose={onClose}>
      <View style={{ gap: 6 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <Text as="sheet" style={{ flex: 1 }}>{t('notices.quiet')}</Text>
          <Toggle label={t('notices.quiet')} on={quiet.on} onPress={() => setQuiet({ ...quiet, on: !quiet.on })} />
        </View>
        <Text colour="dim">{t('quiet.sub')}</Text>
      </View>
      <View style={{ flexDirection: 'row', gap: 12 }}>
        {(['from', 'to'] as const).map((end) => (
          <Wheel key={end} label={t(`quiet.${end}`)} all={all} at={at(quiet[end])} disabled={!quiet.on} onTurn={(i) => setQuiet((q) => ({ ...q, [end]: hours[i].minute }))} />
        ))}
      </View>
      {none && <Live said={[t('quiet.none')]}><Text as="sub" colour="warn" center>{t('quiet.none')}</Text></Live>}
      <Button
        label={t('quiet.done')}
        disabled={none}
        onPress={() => {
          prefs.set({ quiet })
          onClose()
        }}
      />
    </Sheet>
  )
}
