// At the foot of a result: the work goes back to its agent with what the person writes here.
import { useCallback, useState, type ReactNode } from 'react'
import { TextInput, useWindowDimensions, View } from 'react-native'
import type { ComputerView, TaskResult } from '../../../../packages/mobile-client/src'
import { drafts, toast } from '../client'
import { nameOf } from '../lib/jobs'
import { canAsk, COMMANDS, draftOf, MORE_MAX, moreSaid, sendBack } from '../lib/more'
import type { Said } from '../lib/toast'
import { useAct } from './act'
import { Avatar } from './Avatar'
import { Button } from './Button'
import { LinkNote } from './LinkNote'
import { Live } from './Live'
import { useLook } from './Look'
import { Sheet } from './Sheet'
import { hint, Text } from './Text'
import { Underway } from './Underway'

export function AskMore({ computer, id, r, main }: { computer: ComputerView; id: string; r: TaskResult; main: boolean }): ReactNode {
  const { c, t, language } = useLook()
  const { fontScale } = useWindowDimensions()
  const { going, checking, off, go } = useAct(computer, COMMANDS.ask, id)
  const [open, setOpen] = useState(false)
  const [text, setText] = useState(() => drafts.get(computer.runtimeId, draftOf(id)))
  const [failed, setFailed] = useState<Said | null>(null)
  const close = useCallback(() => setOpen(false), [])
  const send = async (): Promise<void> => {
    setFailed(null)
    const end = await go(() => sendBack(computer, id, text, drafts))
    if (end.at === 'done') setText('')
    const said = moreSaid(end, 'ask', t)
    if (said && !said.over) return setFailed(said)
    close()
    if (said) toast.say(said)
  }
  const checked = r.checks.length > 0 || r.review !== null
  return (
    <>
      <Button kind={main ? 'primary' : 'plain'} label={t('more')} disabled={off} onPress={() => setOpen(true)} />
      {going && !open && <Underway checking={checking} />}
      {open && (
        <Sheet onClose={close}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <Avatar agent={r.agent === undefined ? null : { name: r.agent, mark: r.mark }} mark="none" size={44} />
            <View style={{ flex: 1 }}>
              <Text as="sheet" accessibilityRole="header" style={{ fontSize: 20, lineHeight: 27 }}>{t('more')}</Text>
              <Text as="sub" numberOfLines={2}>{nameOf(r.title, t)}</Text>
            </View>
          </View>
          <LinkNote computer={computer} />
          <TextInput
            multiline
            editable={!going}
            value={text}
            onChangeText={(s) => {
              setText(s)
              drafts.set(computer.runtimeId, draftOf(id), s)
            }}
            placeholder={hint(t('more.hint'))}
            placeholderTextColor={c.dim}
            accessibilityLabel={t('more.what')}
            selectionColor={c.accent}
            style={{ minHeight: 128, maxHeight: 28 + 24 * 8 * Math.min(fontScale, 1.5), paddingVertical: 14, paddingHorizontal: 16, borderRadius: 14, backgroundColor: c.ground, fontSize: 16, lineHeight: 24, color: c.strong, textAlignVertical: 'top' }}
          />
          {text.length > MORE_MAX && <Text as="small" colour="bad">{t('say.long', { n: MORE_MAX.toLocaleString(language) })}</Text>}
          {failed && (
            <Live now said={[failed.title, failed.sub]} style={{ gap: 2 }}>
              <Text as="name" colour="bad">{failed.title}</Text>
              {failed.sub !== undefined && <Text as="sub">{failed.sub}</Text>}
            </Live>
          )}
          <Text as="small">{t(checked ? 'more.sub' : 'more.sub.only')}</Text>
          <Button label={t('more.go')} disabled={off || !canAsk(text, computer.state.at === 'live')} onPress={() => void send()} />
          {going && <Underway checking={checking} />}
        </Sheet>
      )}
    </>
  )
}
