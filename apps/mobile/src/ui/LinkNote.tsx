// The note on the connection to a computer, over what is of it.
import { useRouter } from 'expo-router'
import type { ReactNode } from 'react'
import { Linking } from 'react-native'
import type { ComputerView } from '../../../../packages/mobile-client/src'
import { stateOf, useNet } from '../client'
import { notice, type Notice } from '../lib/link'
import { useLook } from './Look'
import { Note } from './Note'

export const useNotice = (computer: ComputerView): Notice | null => notice(stateOf(computer), useNet())

export function LinkNote({ computer }: { computer: ComputerView }): ReactNode {
  const { t } = useLook()
  const router = useRouter()
  const note = useNotice(computer)
  if (!note) return null
  const button =
    note.action === 'retry'
      ? { label: t('note.retry'), onPress: computer.refresh }
      : note.action === 'settings'
        ? { label: t('phone.settings'), onPress: () => void Linking.openSettings() }
        : note.action && { label: t('settings.diagnose'), onPress: () => router.push({ pathname: '/diagnose', params: { computer: computer.runtimeId } }) }
  return <Note icon={note.icon} title={t(note.title)} sub={t(note.sub)} button={button} />
}
