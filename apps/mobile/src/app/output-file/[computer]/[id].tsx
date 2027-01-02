// A video or an image a Task made.
import { useLocalSearchParams } from 'expo-router'
import type { ReactNode } from 'react'
import type { ComputerView, OutputRow } from '../../../../../../packages/mobile-client/src'
import { useComputer, useOutputs, useResult } from '../../../client'
import { isGone } from '../../../lib/computer'
import { nameOf } from '../../../lib/jobs'
import { nameIn } from '../../../lib/outputs'
import { plain } from '../../../lib/words'
import { Down } from '../../../ui/Down'
import { useLook } from '../../../ui/Look'
import { OutputFile } from '../../../ui/OutputFile'
import { sourceOf } from '../../../ui/Outputs'
import { Revoked } from '../../../ui/Revoked'

export default function OfTask(): ReactNode {
  const { computer: runtimeId, id, file } = useLocalSearchParams<{ computer: string; id: string; /** Its name in the folder of the Task. */ file: string }>()
  const computer = useComputer(runtimeId)
  return !computer ? <Down /> : isGone(computer) ? <Revoked computer={computer} /> : <FileOf key={`${runtimeId} ${id} ${file}`} computer={computer} id={id} rel={file} />
}

function FileOf({ computer, id, rel }: { computer: ComputerView; id: string; rel: string }): ReactNode {
  const { t } = useLook()
  const read = useResult(computer, id)
  const r = read?.value ?? null
  const { got, again } = useOutputs(computer, id, r)
  const files = got && 'value' in got ? got.value.files : null
  const f = files?.find((x) => x.rel === rel)
  return (
    <OutputFile
      computer={computer}
      looked={files && { at: files, file: f ? { f, source: sourceOf(id, f) } : null }}
      problem={r ? (got && 'problem' in got ? got.problem : null) : (read?.problem ?? null)}
      name={nameIn(files ?? [], { rel } as OutputRow)}
      title={r ? nameOf(r.title, t) : ''}
      project={plain(computer.projects.value?.find((p) => p.id === r?.projectId)?.name ?? '')}
      again={r ? again : computer.refresh}
    />
  )
}
