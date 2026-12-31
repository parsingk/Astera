// A video or an image of a computer, over the whole screen: one a Task made, or one a conversation names.
import { Stack } from 'expo-router/stack'
import { useState, type ReactNode } from 'react'
import { View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { ComputerView, OutputRow, Said } from '../../../../packages/mobile-client/src'
import { dotsOf, factLines, sizeOf, stopSaid, tooLarge, type Stopped, type StopSaid } from '../lib/outputs'
import { farSaid } from '../lib/save'
import { at } from '../lib/time'
import { plain } from '../lib/words'
import { useCovers } from '../notices'
import { Bar } from './Bar'
import { Button } from './Button'
import { Icon, Ring } from './Icon'
import { LinkNote, useNotice } from './LinkNote'
import { Live } from './Live'
import { useLook } from './Look'
import { useNow } from './now'
import { useFilm, type Opened, type Source } from './open'
import { Picture } from './Picture'
import { FullPlayer, Player, usePlaying } from './Player'
import { Missing } from './Result'
import { Group, Part } from './Row'
import { SaveFoot } from './SaveFoot'
import { Screen } from './Screen'
import { Text, useLarge } from './Text'

/** What the computer said of it: `at` is that answer, and `file` null where it has none by that name. */
export interface Looked {
  at: unknown
  file: { f: OutputRow; source: Source; where?: string } | null
}
interface Of {
  computer: ComputerView
  f: OutputRow
  source: Source
  /** Its path in the project, where the name it was asked for by does not say that. */
  where?: string
  /** Those of the Task or the session it is of. */
  title: string
  project: string
  /** The one there is now. */
  onAgain(): void
}

export function OutputFile({ computer, looked, problem, name, title, project, again }: Pick<Of, 'computer' | 'title' | 'project'> & {
  /** Null until it is said. */
  looked: Looked | null
  problem: Said | null
  /** As it was asked for. */
  name: string
  again(): void
}): ReactNode {
  const { t } = useLook()
  // It stays the one that was opened, whatever is made meanwhile, until the person asks for the one there is now
  const [held, setHeld] = useState<Looked['file']>(null)
  const [passed, setPassed] = useState<unknown>(null)
  const now = looked && looked.at !== passed ? looked : null
  if (now?.file && !held) setHeld(now.file)
  if (!held)
    return (
      <Screen title={now ? plain(name) : title} sub={now ? title : ''} side={16}>
        <LinkNote computer={computer} />
        {now ? <Stop said={stopSaid({ say: 'gone' }, { rel: name, kind: 'video' } as OutputRow, t)} /> : <Missing computer={computer} problem={problem} gone="film.gone" reading="file.reading" again={again} />}
      </Screen>
    )
  const of: Of = {
    computer, title, project, ...held,
    onAgain: () => {
      setPassed(looked?.at ?? null)
      setHeld(null)
      again()
    }
  }
  return held.f.kind === 'video' ? <Video {...of} /> : <Still {...of} />
}

const whyOf = ({ state }: Opened): Stopped | null => (state?.at === 'ended' ? state.why : null)

function Video({ computer, f, source, where, title, project, onAgain }: Of): ReactNode {
  const { t } = useLook()
  const [failed, setFailed] = useState<Stopped | null>(null)
  const open = useFilm(computer, failed ? null : source)
  const p = usePlaying(open, f, setFailed)
  const why = failed ?? whyOf(open)
  const full = p.full && !why
  useCovers(full)
  const facts = factLines(f, p.found, t)
  const large = useLarge()
  const stop = why && stopSaid(why, f, t)
  return (
    <View style={{ flex: 1 }}>
      <Stack.Screen options={{ navigationBarHidden: full, gestureEnabled: !p.full }} />
      <View style={{ flex: 1 }} importantForAccessibility={full ? 'no-hide-descendants' : 'auto'} accessibilityElementsHidden={full}>
        <Screen title={title} sub={project} side={16} foot={(!stop || stop.save) && <SaveFoot computer={computer} f={f} source={source} onAgain={onAgain} />}>
          <Waits computer={computer} open={open} />
          {stop ? <Stop said={stop} onAgain={onAgain} /> : <Player p={p} />}
          {facts.length > 0 && (
            <Part title={t('film.facts')}>
              <Group inset={16}>
                {facts.map(([title, said]) => (
                  <View key={title} accessible style={{ flexDirection: 'row', flexWrap: large ? 'wrap' : 'nowrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 12, minHeight: 48, paddingHorizontal: 16, paddingVertical: 10 }}>
                    <Text>{title}</Text>
                    <Text as="name" style={{ flexShrink: 1, fontSize: 15, textAlign: 'right' }}>{said}</Text>
                  </View>
                ))}
              </Group>
            </Part>
          )}
          <Named f={f} name={where} />
        </Screen>
      </View>
      {full && <FullPlayer p={p} title={title} />}
    </View>
  )
}

/** Its name, how large it is, and when it was made. */
function Named({ f, name = f.rel.slice(f.rel.lastIndexOf('/') + 1) }: { f: OutputRow; name?: string }): ReactNode {
  const { t, language } = useLook()
  const now = useNow()
  const large = useLarge()
  return (
    <View accessible style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 4 }}>
      <Icon name="file" size={18} colour="dim" />
      <View style={{ flex: 1, flexDirection: large ? 'column' : 'row', gap: 10, rowGap: 2 }}>
        <Text as="sub" colour="strong" style={{ flexGrow: 1, flexShrink: 1, fontWeight: '500' }}>{plain(name)}</Text>
        <Text as="sub">{[sizeOf(f.size), at(new Date(f.mtimeMs).toISOString(), now, language, t)].join(', ')}</Text>
      </View>
    </View>
  )
}

function Still({ computer, f, source, where, title, onAgain }: Of): ReactNode {
  const { c, t, language } = useLook()
  const edge = useSafeAreaInsets()
  const now = useNow()
  const [failed, setFailed] = useState<Stopped | null>(tooLarge(f) ? 'large' : f.size === 0 ? 'format' : null)
  const open = useFilm(computer, failed ? null : source, true)
  const why = failed ?? whyOf(open)
  const stop = why && stopSaid(why, f, t)
  const bytes = open.state?.at === 'reading' ? open.state.bytes : 0
  const name = plain(f.rel.slice(f.rel.lastIndexOf('/') + 1))
  return (
    <View style={{ flex: 1, paddingTop: edge.top, paddingBottom: Math.max(edge.bottom, 16) + 8, backgroundColor: c.ground }}>
      <Bar title={name} sub={title} />
      <View style={{ paddingHorizontal: 16 }}>
        <Waits computer={computer} open={open} />
      </View>
      {stop ? (
        <View style={{ flex: 1, justifyContent: 'center', paddingHorizontal: 16 }}>
          <Stop said={stop} onAgain={onAgain} />
        </View>
      ) : open.film && bytes === f.size ? (
        <Picture uri={`file://${open.film.path}`} label={name} known={f.facts} onFail={() => setFailed('format')} />
      ) : (
        <View accessible accessibilityLabel={t('image.reading')} style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 14 }}>
          <Ring size={32} still={open.state?.at === 'waiting'} />
          <Text as="sub">{farSaid(bytes, f.size)}</Text>
        </View>
      )}
      <View accessible style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', columnGap: 14, paddingHorizontal: 16, paddingTop: 12 }}>
        {[where && plain(where), dotsOf(f.facts), sizeOf(f.size), at(new Date(f.mtimeMs).toISOString(), now, language, t)].filter(Boolean).map((x) => <Text key={x} as="sub">{x}</Text>)}
      </View>
      {(!stop || stop.save) && (
        <View style={{ paddingHorizontal: 16, paddingTop: 14, gap: 10 }}>
          <SaveFoot computer={computer} f={f} source={source} onAgain={onAgain} />
        </View>
      )}
    </View>
  )
}

/** Why nothing comes for now. */
function Waits({ computer, open: { state } }: { computer: ComputerView; open: Opened }): ReactNode {
  const { c, t } = useLook()
  if (useNotice(computer)) return <LinkNote computer={computer} />
  if (state?.at !== 'waiting') return null
  const said = state.on === undefined ? t('film.link') : t('outputs.offline', { name: plain(state.on) })
  return (
    <Live said={[said]} style={{ paddingHorizontal: 16, paddingVertical: 12, borderRadius: 14, backgroundColor: c.warnSoft }}>
      <Text as="sub" colour="warn" style={{ fontWeight: '600' }}>{said}</Text>
    </Live>
  )
}

/** In the place of what cannot be shown. */
function Stop({ said: { icon, title, sub, again }, onAgain }: { said: StopSaid; onAgain?(): void }): ReactNode {
  const { c, t } = useLook()
  return (
    <View style={{ minHeight: 201, paddingHorizontal: 24, paddingVertical: 24, borderRadius: 18, alignItems: 'center', justifyContent: 'center', gap: 14, backgroundColor: c.card }}>
      <Icon name={icon} size={28} colour="dim" />
      <Live said={[title, sub]} style={{ gap: 4 }}>
        <Text as="name" center>{title}</Text>
        {sub !== undefined && <Text as="sub" center>{sub}</Text>}
      </Live>
      {again && onAgain && <Button kind="plain" height={44} label={t(again === 'reopen' ? 'film.reopen' : 'retry')} onPress={onAgain} />}
    </View>
  )
}
