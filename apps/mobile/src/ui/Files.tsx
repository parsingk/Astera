// The files a Task changed: how many, on its result, and one of them after another over its diff.
import { useRouter } from 'expo-router'
import { memo, useEffect, type ReactNode } from 'react'
import { FlatList, Pressable, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg'
import type { ComputerView, FileRow, FilesRead, TaskResult } from '../../../../packages/mobile-client/src'
import { useFiles } from '../client'
import { filesSaid, isEarly, isOver, type FilesSaid } from '../lib/result'
import { plain } from '../lib/words'
import type { Key, Say } from '../words'
import { Icon, type IconName } from './Icon'
import { useLook } from './Look'
import { Sheet } from './Sheet'
import { Text, useLarge } from './Text'

type Lines = { added?: number; removed?: number }
const linesSaid = ({ added, removed }: Lines, t: Say): string => (added === undefined || removed === undefined ? '' : t('file.lines', { added, removed }))

function LineCount({ added, removed, size = 13 }: Lines & { size?: number }): ReactNode {
  if (added === undefined || removed === undefined) return null
  return (
    <Text as="small" mono style={{ fontSize: size }}>
      <Text as="small" mono colour="good" style={{ fontSize: size }}>{`+${added}`}</Text>
      {' '}
      <Text as="small" mono colour="bad" style={{ fontSize: size }}>{`-${removed}`}</Text>
    </Text>
  )
}

const GOING_MS = 10_000

/** On a result: how many files, and the way to them. */
export function FilesCard({ computer, id, r }: { computer: ComputerView; id: string; r: TaskResult }): ReactNode {
  const { c, t } = useLook()
  const router = useRouter()
  const { got, again } = useFiles(computer, id, r)
  // They change as it is worked on
  const going = !isOver(r) && r.computer === undefined && computer.state.at === 'live'
  useEffect(() => {
    if (!going) return
    const timer = setInterval(again, GOING_MS)
    return () => clearInterval(timer)
  }, [going, again])
  if (got && 'value' in got && isEarly(got.value, r)) return null
  const failed = got !== null && 'problem' in got
  const said: FilesSaid = !got ? { title: t('files'), sub: ' ', opens: false } : 'problem' in got ? { title: t('files'), sub: t('read.failed'), opens: false } : filesSaid(got.value, r, t)
  const icon: IconName = said.opens || !got ? 'edit' : r.computer !== undefined ? 'pc' : 'file'
  const press = said.opens ? () => router.push({ pathname: '/diff/[computer]/[id]', params: { computer: computer.runtimeId, id } }) : failed ? again : undefined
  return (
    <Pressable
      accessible
      accessibilityRole={press ? 'button' : 'text'}
      accessibilityLabel={got ? [said.title, said.sub, said.lines && linesSaid(said.lines, t), failed && t('retry')].filter(Boolean).join(', ') : t('files.reading')}
      accessibilityState={{ busy: !got }}
      disabled={!press}
      onPress={press}
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 68, paddingHorizontal: 16, paddingVertical: 13, borderRadius: 16, backgroundColor: pressed ? c.fill : c.card })}
    >
      <View style={{ width: 40, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: c.fill }}>
        <Icon name={icon} colour={said.opens ? 'strong' : 'dim'} />
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text as="name">{said.title}</Text>
        {!got ? <View style={{ width: 84, height: 12, marginVertical: 4, borderRadius: 6, backgroundColor: c.fill }} /> : said.lines ? <LineCount {...said.lines} size={14} /> : !!said.sub && <Text as="sub">{said.sub}</Text>}
      </View>
      {said.opens ? <Icon name="right" size={18} colour="dim" /> : failed && <Text as="sub" colour="accent" style={{ fontWeight: '600' }}>{t('retry')}</Text>}
    </Pressable>
  )
}

const statusSaid = (f: FileRow, t: Say): string => t(`file.${f.status}` as Key)

/** Over a diff: which file it is of. */
export function FileHead({ file }: { file: FileRow }): ReactNode {
  const { c, t } = useLook()
  return (
    <View accessible accessibilityLabel={[file.path, statusSaid(file, t), linesSaid(file, t)].filter(Boolean).join(', ')} style={{ minHeight: 48, paddingHorizontal: 16, paddingVertical: 8, flexDirection: 'row', alignItems: 'center', gap: 8, borderTopWidth: 1, borderBottomWidth: 1, borderColor: c.line }}>
      <Icon name="file" size={18} colour="dim" />
      {/* Its name is at the end of it */}
      <Text as="sub" mono colour="strong" numberOfLines={1} ellipsizeMode="head" style={{ flex: 1 }}>{plain(file.path)}</Text>
      {file.added === undefined || file.removed === undefined ? <Text as="small">{statusSaid(file, t)}</Text> : <LineCount {...file} />}
    </View>
  )
}

const FADE = 150
export const BAR = 52
/** Under a diff: which of the files it is, and the way to the others. */
export function FilesBar({ at, of, onGo, onList }: { at: number; of: number; onGo(to: number): void; onList(): void }): ReactNode {
  const { c, t } = useLook()
  const edge = useSafeAreaInsets()
  const step = (icon: 'left' | 'right', to: number): ReactNode => {
    const off = to < 0 || to >= of
    return (
      <Pressable accessibilityRole="button" accessibilityLabel={t(icon === 'left' ? 'diff.previous' : 'diff.next')} accessibilityState={{ disabled: off }} disabled={off} onPress={() => onGo(to)} style={({ pressed }) => ({ width: 48, height: 44, alignItems: 'center', justifyContent: 'center', opacity: off ? 0.35 : pressed ? 0.6 : 1 })}>
        <Icon name={icon} size={22} width={2} />
      </Pressable>
    )
  }
  return (
    <>
      <View pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: FADE }}>
        <Svg width="100%" height={FADE}>
          <Defs>
            <LinearGradient id="under" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor={c.ground} stopOpacity="0" />
              <Stop offset="0.62" stopColor={c.ground} />
            </LinearGradient>
          </Defs>
          <Rect width="100%" height={FADE} fill="url(#under)" />
        </Svg>
      </View>
      <View style={{ position: 'absolute', left: 16, right: 16, bottom: Math.max(edge.bottom, 16) + 4, minHeight: BAR, paddingHorizontal: 4, borderRadius: BAR / 2, borderWidth: 1, borderColor: c.line, flexDirection: 'row', alignItems: 'center', backgroundColor: c.sheet }}>
        {step('left', at - 1)}
        <Pressable accessibilityRole="button" onPress={onList} style={({ pressed }) => ({ flex: 1, minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, opacity: pressed ? 0.6 : 1 })}>
          <Icon name="files" size={18} />
          <Text as="name" style={{ fontSize: 15, flexShrink: 1 }}>{t('diff.file', { n: at + 1, total: of })}</Text>
        </Pressable>
        {step('right', at + 1)}
      </View>
    </>
  )
}

export function FilesSheet({ read, r, chosen, onChoose, onClose }: { read: FilesRead; r: TaskResult; chosen: string; onChoose(file: string): void; onClose(): void }): ReactNode {
  const { c, t } = useLook()
  const said = filesSaid(read, r, t)
  const left = read.total - read.files.length
  return (
    <Sheet onClose={onClose} scrolls={false}>
      <View style={{ flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 12 }}>
        <Text as="sheet" style={{ flexShrink: 1, fontSize: 20, lineHeight: 27 }}>{said.title}</Text>
        {said.lines && <LineCount {...said.lines} size={14} />}
      </View>
      <FlatList
        data={read.files}
        keyExtractor={(f) => f.id}
        style={{ marginHorizontal: -16, flexShrink: 1 }}
        renderItem={({ item }) => <FileLine file={item} on={item.id === chosen} onPress={onChoose} />}
        ItemSeparatorComponent={() => <View style={{ height: 1, marginLeft: 48, backgroundColor: c.line }} />}
        ListFooterComponent={left > 0 ? <Text as="small" style={{ padding: 16 }}>{t('files.more', { n: left })}</Text> : undefined}
      />
    </Sheet>
  )
}

const FileLine = memo(function FileLine({ file: f, on, onPress }: { file: FileRow; on: boolean; onPress(file: string): void }): ReactNode {
  const { c, t } = useLook()
  const large = useLarge()
  const path = plain(f.path)
  const cut = path.lastIndexOf('/')
  const status = statusSaid(f, t)
  const sub = [path.slice(0, Math.max(cut, 0)), f.status === 'modified' ? '' : status].filter(Boolean).join(', ')
  return (
    <Pressable
      accessible
      accessibilityRole="button"
      accessibilityState={{ selected: on }}
      accessibilityLabel={[path.slice(cut + 1), path.slice(0, Math.max(cut, 0)), status, linesSaid(f, t)].filter(Boolean).join(', ')}
      onPress={() => onPress(f.id)}
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingHorizontal: 16, paddingVertical: 9, backgroundColor: pressed ? c.fill : undefined })}
    >
      <Icon name="file" size={20} colour={on ? 'accent' : 'dim'} />
      <View style={{ flex: 1 }}>
        <Text as="name" mono style={{ fontSize: 15 }}>{path.slice(cut + 1)}</Text>
        {sub !== '' && <Text as="small">{sub}</Text>}
        {large && <LineCount {...f} />}
      </View>
      {!large && <LineCount {...f} />}
    </Pressable>
  )
})
