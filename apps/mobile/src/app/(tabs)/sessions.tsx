// The sessions of the computer: what waits for the person first.
import { Redirect } from 'expo-router'
import { useMemo, type ReactNode } from 'react'
import type { ComputerView } from '../../../../../packages/mobile-client/src'
import { useChosen } from '../../client'
import { SESSION_SECTIONS, sessionSections } from '../../lib/sessions'
import { useLook } from '../../ui/Look'
import { useNow } from '../../ui/now'
import { Empty, Sections } from '../../ui/Sections'
import { SessionRow } from '../../ui/SessionRow'

export default function Sessions(): ReactNode {
  const computer = useChosen()
  return computer ? <SessionsOf key={computer.runtimeId} computer={computer} /> : <Redirect href="/" />
}

function SessionsOf({ computer }: { computer: ComputerView }): ReactNode {
  const { t } = useLook()
  const now = useNow()
  const { sessions, runtimeId } = computer
  const projects = useMemo(() => new Map(computer.projects.value?.map((p) => [p.id, p.name])), [computer.projects])
  const sections = useMemo(() => {
    const s = sessionSections(sessions.value ?? [])
    return SESSION_SECTIONS.flatMap((key) => (s[key].length > 0 ? [{ key, title: t(`sessions.${key}`), warn: key === 'waiting', data: s[key] }] : []))
  }, [sessions, t])
  return (
    <Sections
      computer={computer}
      list={sessions}
      now={now}
      title={t('tab.sessions')}
      sections={sections}
      empty={<Empty title={t('sessions.empty')} sub={t('sessions.empty.sub')} />}
      row={(session, warn) => <SessionRow computer={runtimeId} session={session} place={session.projectId && projects.get(session.projectId)} now={now} still={computer.state.at !== 'live'} warn={warn} />}
    />
  )
}
