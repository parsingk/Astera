// A screen of its own, over the lists: a bar to go back by, what it says, which scrolls where it is too much for the phone, and
// its buttons, always in sight below that.
import { useRouter } from 'expo-router'
import type { ReactNode } from 'react'
import { KeyboardAvoidingView, ScrollView, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { IconButton } from './Button'
import { useLook } from './Look'

export function Screen({ back = true, foot, children }: { back?: boolean; foot?: ReactNode; children: ReactNode }): ReactNode {
  const { c, t } = useLook()
  const router = useRouter()
  const edge = useSafeAreaInsets()
  const end = Math.max(edge.bottom, 16) + 8
  return (
    <KeyboardAvoidingView behavior="padding" style={{ flex: 1, backgroundColor: c.ground, paddingTop: edge.top }}>
      <View style={{ height: 56, paddingHorizontal: 8, justifyContent: 'center' }}>{back && <IconButton icon="left" label={t('back')} onPress={() => router.back()} />}</View>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ flexGrow: 1, paddingHorizontal: 24, paddingTop: 8, paddingBottom: foot === undefined ? end : 16, gap: 26 }}>
        {children}
      </ScrollView>
      {foot !== undefined && <View style={{ paddingHorizontal: 24, paddingTop: 10, paddingBottom: end, gap: 10 }}>{foot}</View>}
    </KeyboardAvoidingView>
  )
}
