// What a Task changed, one file at a time.
import { useLocalSearchParams } from 'expo-router'
import { useCallback, useState, type ReactNode } from 'react'
import { View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { diffRead, type ComputerView, type FileRow, type TaskResult } from '../../../../../../packages/mobile-client/src'
import { useComputer, useFiles, useRead, useResult } from '../../../client'
import { isGone } from '../../../lib/computer'
import { nameOf } from '../../../lib/jobs'
import { filesSaid } from '../../../lib/result'
import { plain } from '../../../lib/words'
import { Bar } from '../../../ui/Bar'
import { DiffLines } from '../../../ui/DiffLines'
import { Down } from '../../../ui/Down'
import { BAR, FileHead, FilesBar, FilesSheet } from '../../../ui/Files'
import { LinkNote, useNotice } from '../../../ui/LinkNote'
import { useLook } from '../../../ui/Look'
import { Missing } from '../../../ui/Result'
import { Revoked } from '../../../ui/Revoked'
import { Badge } from '../../../ui/Row'
import { Text } from '../../../ui/Text'

export default function Diff(): ReactNode {
  const { computer: runtimeId, id, file, line } = useLocalSearchParams<{ computer: string; id: string; /** The one to begin with, and where in it. */ file?: string; line?: string }>()
  const computer = useComputer(runtimeId)
  return !computer ? <Down /> : isGone(computer) ? <Revoked computer={computer} /> : <DiffOf key={`${runtimeId} ${id}`} computer={computer} id={id} begin={{ file, line: Number(line) || undefined }} />
}

function DiffOf({ computer, id, begin }: { computer: ComputerView; id: string; begin: { file?: string; line?: number } }): ReactNode {
  const { c, t } = useLook()
  const edge = useSafeAreaInsets()
  const note = useNotice(computer)
  const read = useResult(computer, id)
  const r = read?.value ?? null
  const { got, again } = useFiles(computer, id, r)
  const files = got && 'value' in got ? got.value : null
  const [chosen, setChosen] = useState(begin.file)
  const [listed, setListed] = useState(false)
  const close = useCallback(() => setListed(false), [])
  const at = files ? Math.max(0, files.files.findIndex((f) => f.id === chosen)) : 0
  const file = files?.files[at]
  const several = files !== null && files.files.length > 1
  const none = r && files && !file ? filesSaid(files, r, t) : null
  return (
    <View style={{ flex: 1, paddingTop: edge.top, backgroundColor: c.ground }}>
      <Bar title={t('diff')} sub={r ? nameOf(r.title, t) : ''} />
      {note && (
        <View style={{ paddingHorizontal: 16, paddingBottom: 8 }}>
          <LinkNote computer={computer} />
        </View>
      )}
      {none ? (
        <Nothing title={none.sub ?? none.title} />
      ) : !r || !file ? (
        <Missing computer={computer} problem={r ? (got && 'problem' in got ? got.problem : null) : (read?.problem ?? null)} gone="task.gone" reading="files.reading" again={r ? again : computer.refresh} />
      ) : (
        <>
          <FileHead file={file} />
          <One key={file.id} computer={computer} id={id} r={r} file={file} line={file.id === begin.file ? begin.line : undefined} under={several ? BAR + Math.max(edge.bottom, 16) + 28 : Math.max(edge.bottom, 16)} />
          {several && <FilesBar at={at} of={files.files.length} onGo={(to) => setChosen(files.files[to].id)} onList={() => setListed(true)} />}
          {listed && (
            <FilesSheet
              read={files}
              r={r}
              chosen={file.id}
              onChoose={(f) => {
                setChosen(f)
                close()
              }}
              onClose={close}
            />
          )}
        </>
      )}
    </View>
  )
}

function One({ computer, id, r, file, line, under }: { computer: ComputerView; id: string; r: TaskResult; file: FileRow; line?: number; under: number }): ReactNode {
  const { t } = useLook()
  const { got, again } = useRead(computer, 'runs-diff', file.binary ? null : { id: r.runId, taskId: id, file: file.id }, diffRead)
  if (file.binary) return <Nothing title={t('diff.binary')} sub={t('diff.binary.sub')} />
  if (!got || 'problem' in got) return <Missing computer={computer} problem={got ? got.problem : null} gone="files.unread" reading="diff.reading" again={again} />
  const { patch, cut } = got.value
  if (/^@@ /m.test(patch)) return <DiffLines patch={patch} path={file.path} line={line} cut={cut} under={under} />
  return file.from === undefined ? <Nothing title={t('diff.nothing')} /> : <Nothing title={t('diff.renamed')} sub={t('diff.renamed.sub', { from: plain(file.from) })} />
}

function Nothing({ title, sub }: { title: string; sub?: string }): ReactNode {
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 18, paddingHorizontal: 40, paddingBottom: 90 }}>
      <Badge icon="file" ground="card" ink="dim" />
      <View style={{ gap: 6 }}>
        <Text as="sheet" center style={{ fontSize: 20, lineHeight: 28 }}>{title}</Text>
        {sub !== undefined && <Text center colour="dim">{sub}</Text>}
      </View>
    </View>
  )
}
