// Where the person writes to a session, with the one button that sends it, or stops what the session works on while nothing is
// written.
import { useEffect, useState, type ReactNode } from 'react'
import { Keyboard, Platform, Pressable, TextInput, useWindowDimensions, View } from 'react-native'
import { drafts, sends } from '../client'
import { TEXT_MAX } from '../lib/changes'
import type { Low } from '../lib/talk'
import { Icon, Ring } from './Icon'
import { useLook } from './Look'
import { hint, Text } from './Text'

const LINE = 24
const LINES = 6
/** Over the text and under it: the field is as tall as a finger needs it. */
const EDGES = 20

/** Whether the keyboard is up: what is at the bottom needs no room for the edge of the screen then. */
export function useKeyboard(): boolean {
  const [up, setUp] = useState(() => Keyboard.isVisible())
  useEffect(() => {
    const [show, hide] = Platform.OS === 'ios' ? (['keyboardWillShow', 'keyboardWillHide'] as const) : (['keyboardDidShow', 'keyboardDidHide'] as const)
    const all = [Keyboard.addListener(show, () => setUp(true)), Keyboard.addListener(hide, () => setUp(false))]
    return () => all.forEach((s) => s.remove())
  }, [])
  return up
}

/** A round button at the end of a line. `turns`: what it did is on its way. */
export function Round({ label, kind, turns, disabled, onPress }: { label: string; kind: 'send' | 'stop'; turns?: boolean; disabled?: boolean; onPress(): void }): ReactNode {
  const { c } = useLook()
  const off = disabled === true && !turns
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: off || turns === true, busy: turns === true }}
      disabled={off || turns}
      onPress={onPress}
      style={({ pressed }) => ({ width: 44, height: 44, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.7 : 1 })}
    >
      <View style={{ width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: off || turns ? c.fill : kind === 'stop' ? c.strong : c.accent }}>
        {turns ? <Ring size={20} /> : kind === 'stop' ? <View style={{ width: 13, height: 13, borderRadius: 3, backgroundColor: off ? c.dim : c.ground }} /> : <Icon name="up" size={20} width={2.4} colour={off ? 'dim' : 'onAccent'} />}
      </View>
    </Pressable>
  )
}

export function Composer({ runtimeId, id, low, live, busy, after, model, terminal, stop }: {
  runtimeId: string
  id: string
  low: Extract<Low, { at: 'composer' }>
  /** There is a connection. */
  live: boolean
  /** One is on its way. */
  busy: boolean
  /** The last turn there is. */
  after: string | null
  /** Who it is written to, and what that runs on. */
  model: ReactNode
  terminal: boolean
  stop: ReactNode
}): ReactNode {
  const { c, t, language } = useLook()
  const { fontScale } = useWindowDimensions()
  const [text, setText] = useState(() => drafts.get(runtimeId, id))
  const write = (s: string): void => {
    setText(s)
    drafts.set(runtimeId, id, s)
  }
  const long = text.length > TEXT_MAX
  const empty = text.trim() === ''
  const what = t(terminal ? 'say.reply' : 'say.what')
  return (
    <View style={{ paddingBottom: 4, paddingLeft: 16, paddingRight: 6, borderRadius: 24, borderWidth: 1, borderColor: c.line, backgroundColor: c.card }}>
      <TextInput
        multiline
        value={text}
        onChangeText={write}
        placeholder={hint(what)}
        placeholderTextColor={c.dim}
        accessibilityLabel={what}
        selectionColor={c.accent}
        style={{ minHeight: LINE + EDGES, maxHeight: LINE * LINES * Math.min(fontScale, 1.5) + EDGES, marginRight: 10, padding: 0, paddingTop: 12, paddingBottom: EDGES - 12, fontSize: 16, lineHeight: LINE, color: c.strong, textAlignVertical: 'top' }}
      />
      {long && <Text as="small" colour="bad" style={{ marginRight: 10 }}>{t('say.long', { n: TEXT_MAX.toLocaleString(language) })}</Text>}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        {model}
        {low.stop && empty && !busy ? stop : <Round kind="send" label={t('say.send')} turns={busy && live} disabled={!live || !low.now || empty || long} onPress={() => void (sends.send(runtimeId, id, text, after) && write(''))} />}
      </View>
    </View>
  )
}
