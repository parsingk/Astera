// What stands over the lists of the example: that it is one, and the way to a PC of the person's own.
import { useRouter } from 'expo-router'
import type { ReactNode } from 'react'
import { useLook } from './Look'
import { Note } from './Note'

export function ExampleNote(): ReactNode {
  const { t } = useLook()
  const router = useRouter()
  return <Note icon="eye" ink="accent" title={t('example.note')} button={{ label: t('welcome.connect'), onPress: () => router.push('/scan') }} />
}
