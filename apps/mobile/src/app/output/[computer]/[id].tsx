// The end of what a check printed.
import * as Clipboard from 'expo-clipboard'
import { useLocalSearchParams } from 'expo-router'
import { useRef, useState, type ReactNode } from 'react'
import { ScrollView, View, type ScrollViewInstance } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { outputRead, type ComputerView } from '../../../../../../packages/mobile-client/src'
import { inOrder } from '../../../../../../src/core/prompts/toolRequest'
import { useComputer, useRead } from '../../../client'
import { isGone } from '../../../lib/computer'
import { nameOf } from '../../../lib/jobs'
import { plain } from '../../../lib/words'
import { Bar } from '../../../ui/Bar'
import { IconButton } from '../../../ui/Button'
import { Down } from '../../../ui/Down'
import { LinkNote, useNotice } from '../../../ui/LinkNote'
import { Dark, useLook } from '../../../ui/Look'
import { Missing } from '../../../ui/Result'
import { Revoked } from '../../../ui/Revoked'
import { Text } from '../../../ui/Text'
import { TERMINAL } from '../../../ui/theme'

interface Of {
  id: string
  check: string
  /** That of the check. */
  name: string
  /** That of the Task. */
  title: string
}

export default function Output(): ReactNode {
  const { computer: runtimeId, id, check, name = '', title = '' } = useLocalSearchParams<{ computer: string; id: string; check: string; name?: string; title?: string }>()
  const computer = useComputer(runtimeId)
  return !computer ? <Down /> : isGone(computer) ? <Revoked computer={computer} /> : <OutputOf key={`${runtimeId} ${id} ${check}`} computer={computer} of={{ id, check, name, title }} />
}

function OutputOf({ computer, of: { id, check, name, title } }: { computer: ComputerView; of: Of }): ReactNode {
  const { c, t } = useLook()
  const edge = useSafeAreaInsets()
  const note = useNotice(computer)
  const { got, again } = useRead(computer, 'tasks-check-output', { id, check }, outputRead)
  const text = got && 'value' in got ? inOrder(got.value).trimEnd() : null
  return (
    <View style={{ flex: 1, paddingTop: edge.top, backgroundColor: c.ground }}>
      <Bar title={t('output', { name: plain(name) })} sub={nameOf(title, t)} end={text === null ? undefined : <CopyAll text={text} />} />
      {note && (
        <View style={{ paddingHorizontal: 16, paddingBottom: 8 }}>
          <LinkNote computer={computer} />
        </View>
      )}
      {text === null ? (
        <Missing computer={computer} problem={got && 'problem' in got ? got.problem : null} gone="output.none" reading="output.reading" again={again} />
      ) : (
        <Dark>
          <View style={{ flex: 1, marginHorizontal: 12, marginTop: 4, marginBottom: Math.max(edge.bottom, 16) + 4, borderRadius: 18, overflow: 'hidden', backgroundColor: TERMINAL }}>
            <Printed text={text} />
          </View>
        </Dark>
      )}
    </View>
  )
}

function Printed({ text }: { text: string }): ReactNode {
  const { t } = useLook()
  const list = useRef<ScrollViewInstance>(null)
  const was = useRef(false)
  // What went wrong is said at the end of it
  const down = (): void => {
    if (was.current) return
    was.current = true
    list.current?.scrollToEnd({ animated: false })
  }
  return (
    <ScrollView ref={list} onContentSizeChange={down} contentContainerStyle={{ flexGrow: 1, justifyContent: 'flex-end', padding: 16, gap: 21 }}>
      <Text as="small">{t('output.end')}</Text>
      <Text as="small" mono asWritten colour="text" style={{ lineHeight: 21 }}>{text}</Text>
    </ScrollView>
  )
}

function CopyAll({ text }: { text: string }): ReactNode {
  const { t } = useLook()
  const [copied, setCopied] = useState(false)
  return <IconButton icon={copied ? 'check' : 'copy'} label={t(copied ? 'talk.copied' : 'output.copy')} round onPress={() => void Clipboard.setStringAsync(text).then(setCopied, () => {})} />
}
