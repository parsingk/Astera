// A screen of its own, over the lists: a bar to go back by, what it says, which scrolls where it is too much for the phone, and
// its buttons, always in sight below that.
import { useRouter } from 'expo-router'
import type { ReactNode } from 'react'
import { KeyboardAvoidingView, ScrollView, View, type ScrollViewProps } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Bar } from './Bar'
import { IconButton } from './Button'
import { useLook } from './Look'

export function Screen({ back = true, title, sub, end: right, foot, side = 24, refreshControl, children }: { back?: boolean; title?: string; sub?: string; /** At the end of the bar. */ end?: ReactNode; foot?: ReactNode; side?: number; refreshControl?: ScrollViewProps['refreshControl']; children: ReactNode }): ReactNode {
  const { c, t } = useLook()
  const router = useRouter()
  const edge = useSafeAreaInsets()
  const end = Math.max(edge.bottom, 16) + 8
  return (
    <KeyboardAvoidingView behavior="padding" style={{ flex: 1, backgroundColor: c.ground, paddingTop: edge.top }}>
      {title !== undefined ? <Bar title={title} sub={sub} end={right} /> : <View style={{ height: 56, paddingHorizontal: 8, justifyContent: 'center' }}>{back && <IconButton icon="left" label={t('back')} onPress={() => router.back()} />}</View>}
      <ScrollView keyboardShouldPersistTaps="handled" refreshControl={refreshControl} contentContainerStyle={{ flexGrow: 1, paddingHorizontal: side, paddingTop: 8, paddingBottom: foot === undefined ? end : 16, gap: 26 }}>
        {children}
      </ScrollView>
      {foot !== undefined && foot !== false && <View style={{ paddingHorizontal: side, paddingTop: 10, paddingBottom: end, gap: 10 }}>{foot}</View>}
    </KeyboardAvoidingView>
  )
}
