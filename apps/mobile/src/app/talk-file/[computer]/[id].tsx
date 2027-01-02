// A video or an image the conversation of a session names.
import { useLocalSearchParams } from 'expo-router'
import type { ReactNode } from 'react'
import type { ComputerView } from '../../../../../../packages/mobile-client/src'
import { useComputer, useNamed } from '../../../client'
import { isGone } from '../../../lib/computer'
import { nameOf } from '../../../lib/jobs'
import { whereOf } from '../../../lib/outputs'
import { plain } from '../../../lib/words'
import { Down } from '../../../ui/Down'
import { useLook } from '../../../ui/Look'
import { OutputFile } from '../../../ui/OutputFile'
import { Revoked } from '../../../ui/Revoked'

export default function OfTalk(): ReactNode {
  const { computer: runtimeId, id, file } = useLocalSearchParams<{ computer: string; id: string; /** As the conversation has it. */ file: string }>()
  const computer = useComputer(runtimeId)
  return !computer ? <Down /> : isGone(computer) ? <Revoked computer={computer} /> : <FileOf key={`${runtimeId} ${id} ${file}`} computer={computer} id={id} name={file} />
}

function FileOf({ computer, id, name }: { computer: ComputerView; id: string; name: string }): ReactNode {
  const { t } = useLook()
  const { got, again } = useNamed(computer, id, name)
  const s = computer.sessions.value?.find((x) => x.id === id)
  const found = got && 'value' in got ? got.value : null
  const problem = got && 'problem' in got ? got.problem : null
  return (
    <OutputFile
      computer={computer}
      looked={found ? { at: got, file: { f: found.row, where: whereOf(found.row.rel, name), source: { name: found.row.rel, size: found.row.size, cmd: 'sessions-media-chunk', args: { id, file: found.file } } } } : problem?.say === 'gone' ? { at: got, file: null } : null}
      problem={problem}
      name={name.slice(Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\')) + 1)}
      title={s ? nameOf(s.title ?? '', t) : ''}
      project={plain(computer.projects.value?.find((p) => p.id === s?.projectId)?.name ?? '')}
      again={again}
    />
  )
}
