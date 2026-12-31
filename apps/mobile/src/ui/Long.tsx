// What somebody wrote, folded where it is long.
import { useState, type ReactNode } from 'react'
import { Pressable, type TextStyle } from 'react-native'
import { useLook } from './Look'
import { Text } from './Text'

const LETTERS = 40

export function Long({ text, by, lines, mono, style }: { text: string; /** Whose words they are, for who does not see it. */ by?: string; /** Of it, while it is folded. */ lines: number; mono?: boolean; style?: TextStyle }): ReactNode {
  const [open, setOpen] = useState(false)
  const long = text.length > lines * LETTERS || text.split('\n').length > lines
  return (
    <>
      <Text asWritten mono={mono} {...(by !== undefined && { accessibilityLabel: `${by}, ${text}` })} numberOfLines={long && !open ? lines : undefined} style={style}>{text}</Text>
      {long && <More open={open} onPress={() => setOpen(!open)} />}
    </>
  )
}

export function More({ open, onPress }: { open: boolean; onPress(): void }): ReactNode {
  const { t } = useLook()
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={onPress} style={{ minWidth: 44, minHeight: 44, marginBottom: -10, justifyContent: 'center', alignSelf: 'flex-start' }}>
      <Text as="sub" colour="accent" style={{ fontWeight: '600' }}>{t(open ? 'job.less' : 'job.more')}</Text>
    </Pressable>
  )
}
