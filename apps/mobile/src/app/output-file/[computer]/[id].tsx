// A video or an image a Task made.
import { useLocalSearchParams } from 'expo-router'
import { Stack } from 'expo-router/stack'
import { useState, type ReactNode } from 'react'
import { useWindowDimensions, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { ComputerView, OutputRow } from '../../../../../../packages/mobile-client/src'
import { useComputer, useOutputs, useResult } from '../../../client'
import { isGone } from '../../../lib/computer'
import { nameOf } from '../../../lib/jobs'
import { dotsOf, factLines, nameIn, sizeOf, stopSaid, tooLarge, type Stopped, type StopSaid } from '../../../lib/outputs'
import { at } from '../../../lib/time'
import { plain } from '../../../lib/words'
import { Bar } from '../../../ui/Bar'
import { Button } from '../../../ui/Button'
import { Down } from '../../../ui/Down'
import { Icon, Ring } from '../../../ui/Icon'
import { LinkNote, useNotice } from '../../../ui/LinkNote'
import { useLook } from '../../../ui/Look'
import { useNow } from '../../../ui/now'
import { useFilm, type Opened } from '../../../ui/open'
import { sourceOf } from '../../../ui/Outputs'
import { Picture } from '../../../ui/Picture'
import { FullPlayer, Player, usePlaying } from '../../../ui/Player'
import { Missing } from '../../../ui/Result'
import { Revoked } from '../../../ui/Revoked'
import { Group, Part } from '../../../ui/Row'
import { Screen } from '../../../ui/Screen'
import { Text } from '../../../ui/Text'

export default function OutputFile(): ReactNode {
  const { computer: runtimeId, id, file } = useLocalSearchParams<{ computer: string; id: string; /** Its name in the folder of the Task. */ file: string }>()
  const computer = useComputer(runtimeId)
  return !computer ? <Down /> : isGone(computer) ? <Revoked computer={computer} /> : <FileOf key={`${runtimeId} ${id} ${file}`} computer={computer} id={id} rel={file} />
}

interface Of {
  computer: ComputerView
  id: string
  f: OutputRow
  /** Those of its Task. */
  title: string
  project: string
  /** The one there is now. */
  onAgain(): void
}

function FileOf({ computer, id, rel }: { computer: ComputerView; id: string; rel: string }): ReactNode {
  const { t } = useLook()
  const read = useResult(computer, id)
  const r = read?.value ?? null
  const { got, again } = useOutputs(computer, id, r)
  // It stays the one that was opened, whatever is made meanwhile, until the person asks for the one there is now
  const [held, setHeld] = useState<OutputRow | null>(null)
  const [passed, setPassed] = useState<unknown>(null)
  const files = got && 'value' in got && got.value !== passed ? got.value.files : null
  const now = files?.find((f) => f.rel === rel)
  if (now && !held) setHeld(now)
  const title = r ? nameOf(r.title, t) : ''
  if (!held)
    return (
      <Screen title={files ? plain(nameIn(files, { rel } as OutputRow)) : title} sub={files ? title : ''} side={16}>
        <LinkNote computer={computer} />
        {files ? <Stop said={stopSaid({ say: 'gone' }, { rel, kind: 'video' } as OutputRow, t)} /> : <Missing computer={computer} problem={r ? (got && 'problem' in got ? got.problem : null) : (read?.problem ?? null)} gone="film.gone" reading="file.reading" again={r ? again : computer.refresh} />}
      </Screen>
    )
  const of: Of = {
    computer, id, title, f: held,
    project: plain(computer.projects.value?.find((p) => p.id === r?.projectId)?.name ?? ''),
    onAgain: () => {
      setPassed(got && 'value' in got ? got.value : null)
      setHeld(null)
      again()
    }
  }
  return held.kind === 'video' ? <Video {...of} /> : <Still {...of} />
}

const whyOf = ({ state }: Opened): Stopped | null => (state?.at === 'ended' ? state.why : null)

function Video({ computer, id, f, title, project, onAgain }: Of): ReactNode {
  const { t } = useLook()
  const [failed, setFailed] = useState<Stopped | null>(null)
  const open = useFilm(computer, failed ? null : sourceOf(id, f))
  const p = usePlaying(open, f, setFailed)
  const why = failed ?? whyOf(open)
  const facts = factLines(f, p.found, t)
  return (
    <View style={{ flex: 1 }}>
      <Stack.Screen options={{ navigationBarHidden: p.full && !why, gestureEnabled: !p.full }} />
      <Screen title={title} sub={project} side={16}>
        <Waits computer={computer} open={open} />
        {why ? <Stop said={stopSaid(why, f, t)} onAgain={onAgain} /> : <Player p={p} />}
        {facts.length > 0 && (
          <Part title={t('film.facts')}>
            <Group inset={16}>
              {facts.map(([title, said]) => (
                <View key={title} accessible style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, minHeight: 48, paddingHorizontal: 16, paddingVertical: 10 }}>
                  <Text>{title}</Text>
                  <Text as="name" style={{ flexShrink: 1, fontSize: 15, textAlign: 'right' }}>{said}</Text>
                </View>
              ))}
            </Group>
          </Part>
        )}
        <Named f={f} />
      </Screen>
      {p.full && !why && <FullPlayer p={p} title={title} />}
    </View>
  )
}

/** Its name, how large it is, and when it was made. */
function Named({ f }: { f: OutputRow }): ReactNode {
  const { t, language } = useLook()
  const now = useNow()
  const { fontScale } = useWindowDimensions()
  return (
    <View accessible style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 4 }}>
      <Icon name="file" size={18} colour="dim" />
      <View style={{ flex: 1, flexDirection: fontScale > 1.3 ? 'column' : 'row', gap: 10, rowGap: 2 }}>
        <Text as="sub" colour="strong" style={{ flexGrow: 1, flexShrink: 1, fontWeight: '500' }}>{plain(f.rel.slice(f.rel.lastIndexOf('/') + 1))}</Text>
        <Text as="sub">{[sizeOf(f.size), at(new Date(f.mtimeMs).toISOString(), now, language, t)].join(', ')}</Text>
      </View>
    </View>
  )
}

function Still({ computer, id, f, title, onAgain }: Of): ReactNode {
  const { c, t, language } = useLook()
  const edge = useSafeAreaInsets()
  const now = useNow()
  const [failed, setFailed] = useState<Stopped | null>(tooLarge(f) ? 'large' : f.size === 0 ? 'format' : null)
  const open = useFilm(computer, failed ? null : sourceOf(id, f), true)
  const why = failed ?? whyOf(open)
  const bytes = open.state?.at === 'reading' ? open.state.bytes : 0
  const name = plain(f.rel.slice(f.rel.lastIndexOf('/') + 1))
  return (
    <View style={{ flex: 1, paddingTop: edge.top, paddingBottom: Math.max(edge.bottom, 16) + 8, backgroundColor: c.ground }}>
      <Bar title={name} sub={title} />
      <View style={{ paddingHorizontal: 16 }}>
        <Waits computer={computer} open={open} />
      </View>
      {why ? (
        <View style={{ flex: 1, justifyContent: 'center', paddingHorizontal: 16 }}>
          <Stop said={stopSaid(why, f, t)} onAgain={onAgain} />
        </View>
      ) : open.film && bytes === f.size ? (
        <Picture uri={`file://${open.film.path}`} label={name} known={f.facts} onFail={() => setFailed('format')} />
      ) : (
        <View accessible accessibilityLabel={t('image.reading')} style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 14 }}>
          <Ring size={32} still={open.state?.at === 'waiting'} />
          <Text as="sub">{`${sizeOf(bytes)} / ${sizeOf(f.size)}`}</Text>
        </View>
      )}
      <View accessible style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', columnGap: 14, paddingHorizontal: 16, paddingTop: 12 }}>
        {[dotsOf(f.facts), sizeOf(f.size), at(new Date(f.mtimeMs).toISOString(), now, language, t)].filter(Boolean).map((x) => <Text key={x} as="sub">{x}</Text>)}
      </View>
    </View>
  )
}

/** Why nothing comes for now. */
function Waits({ computer, open: { state } }: { computer: ComputerView; open: Opened }): ReactNode {
  const { c, t } = useLook()
  if (useNotice(computer)) return <LinkNote computer={computer} />
  if (state?.at !== 'waiting') return null
  return (
    <View accessible accessibilityLiveRegion="polite" style={{ paddingHorizontal: 16, paddingVertical: 12, borderRadius: 14, backgroundColor: c.warnSoft }}>
      <Text as="sub" colour="warn" style={{ fontWeight: '600' }}>{state.on === undefined ? t('film.link') : t('outputs.offline', { name: plain(state.on) })}</Text>
    </View>
  )
}

/** In the place of what cannot be shown. */
function Stop({ said: { icon, title, sub, again }, onAgain }: { said: StopSaid; onAgain?(): void }): ReactNode {
  const { c, t } = useLook()
  return (
    <View style={{ minHeight: 201, paddingHorizontal: 24, paddingVertical: 24, borderRadius: 18, alignItems: 'center', justifyContent: 'center', gap: 14, backgroundColor: c.card }}>
      <Icon name={icon} size={28} colour="dim" />
      <View accessible accessibilityLiveRegion="polite" style={{ gap: 4 }}>
        <Text as="name" center>{title}</Text>
        {sub !== undefined && <Text as="sub" center>{sub}</Text>}
      </View>
      {again && onAgain && <Button kind="plain" height={44} label={t(again === 'reopen' ? 'film.reopen' : 'retry')} onPress={onAgain} />}
    </View>
  )
}
