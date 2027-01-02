// A question over the screen it is of, at the bottom where a thumb is.
import type { ReactNode } from 'react'
import { KeyboardAvoidingView, Modal, Pressable, ScrollView, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useLocked } from '../client'
import { useCovers } from '../notices'
import { useLook } from './Look'
import { Text } from './Text'

export function Sheet({ scrolls = true, onClose, children }: { /** Not where a list in it does. */ scrolls?: boolean; onClose(): void; children: ReactNode }): ReactNode {
  const { c, t } = useLook()
  const edge = useSafeAreaInsets()
  // A window of its own, which would be over the lock
  const locked = useLocked()
  useCovers(!locked)
  if (locked) return null
  const inside = { paddingTop: 10, paddingHorizontal: 20, paddingBottom: Math.max(edge.bottom, 16) + 8, gap: 18 }
  const all = (
    <>
      <View style={{ alignSelf: 'center', width: 38, height: 5, borderRadius: 3, backgroundColor: c.dim, opacity: 0.5 }} />
      {children}
    </>
  )
  return (
    <Modal transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1, justifyContent: 'flex-end' }}>
        <Pressable accessibilityRole="button" accessibilityLabel={t('close')} onPress={onClose} style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, backgroundColor: c.scrim }} />
        <View accessibilityViewIsModal style={{ maxHeight: '85%', borderTopLeftRadius: 26, borderTopRightRadius: 26, backgroundColor: c.sheet }}>
          {scrolls ? (
            <ScrollView bounces={false} keyboardShouldPersistTaps="handled" contentContainerStyle={inside}>
              {all}
            </ScrollView>
          ) : (
            <View style={[inside, { flexShrink: 1 }]}>{all}</View>
          )}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  )
}

export function Radio({ label, sub, on, onPress }: { label: string; sub?: string; on: boolean; onPress(): void }): ReactNode {
  const { c } = useLook()
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: on }}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingHorizontal: 16, paddingVertical: 10, borderRadius: 14, borderWidth: 1.5,
        borderColor: on ? c.accent : 'transparent', backgroundColor: on ? c.accentSoft : pressed ? c.fill : c.ground
      })}
    >
      <View style={{ width: 22, height: 22, borderRadius: 11, borderWidth: on ? 7 : 2, borderColor: on ? c.accent : c.dim }} />
      <Text as="name" style={{ flex: 1, fontWeight: '500' }}>{label}</Text>
      {sub !== undefined && <Text as="small">{sub}</Text>}
    </Pressable>
  )
}

/** One of a few, chosen by pressing it. */
export function Choices<T extends string>({ title, all, chosen, say, onChoose, onClose }: { title: string; all: readonly T[]; chosen: T; say(v: T): string; onChoose(v: T): void; onClose(): void }): ReactNode {
  return (
    <Sheet onClose={onClose}>
      <Text as="sheet">{title}</Text>
      <View accessibilityRole="radiogroup" style={{ gap: 8 }}>
        {all.map((v) => (
          <Radio
            key={v}
            label={say(v)}
            on={v === chosen}
            onPress={() => {
              onChoose(v)
              onClose()
            }}
          />
        ))}
      </View>
    </Sheet>
  )
}
