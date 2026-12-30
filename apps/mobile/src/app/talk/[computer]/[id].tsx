// What was said in one session, the newest at the bottom, and what it waits for or is at below that.
import { Redirect, useLocalSearchParams } from 'expo-router'
import { useMemo, useRef, useState, type ReactNode } from 'react'
import { FlatList, Pressable, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { ComputerView, SessionRow, Talk as Said } from '../../../../../../packages/mobile-client/src'
import { stateOf, useComputer, useNetwork, useTalk } from '../../../client'
import { agentName, limitSaid, nameOf } from '../../../lib/jobs'
import { notice } from '../../../lib/link'
import { agentOf } from '../../../lib/sessions'
import { asked, showOf, talkRows, workingSince, type Show } from '../../../lib/talk'
import { elapsed } from '../../../lib/time'
import { plain } from '../../../lib/words'
import { Bar } from '../../../ui/Bar'
import { Icon, Ring, type IconName } from '../../../ui/Icon'
import { Dark, useLook } from '../../../ui/Look'
import { Note } from '../../../ui/Note'
import { useNow } from '../../../ui/now'
import { Badge } from '../../../ui/Row'
import { Text } from '../../../ui/Text'
import { TERMINAL } from '../../../ui/theme'
import { TalkRow, Waits, Works } from '../../../ui/Turn'
import type { Key } from '../../../words'

export default function Talk(): ReactNode {
  const { computer: runtimeId, id, job } = useLocalSearchParams<{ computer: string; id: string; /** The title of the Job it was opened from. */ job?: string }>()
  const computer = useComputer(runtimeId)
  return computer ? <TalkOf key={`${runtimeId} ${id}`} computer={computer} id={id} job={job} /> : <Redirect href="/" />
}

function TalkOf({ computer, id, job }: { computer: ComputerView; id: string; job?: string }): ReactNode {
  const { c, t } = useLook()
  const edge = useSafeAreaInsets()
  const state = stateOf(computer)
  const note = notice(state, useNetwork())
  const { namesOnly } = computer.grant
  const { view, older } = useTalk(computer, id, !namesOnly && !(state.at === 'ended' && state.why === 'not-paired'))
  const row = computer.sessions.value?.find((s) => s.id === id)
  const show = showOf({ state, namesOnly, row, view })
  const terminal = row?.kind === 'terminal'
  const agent = row && agentOf(row)?.name
  const project = computer.projects.value?.find((p) => p.id === row?.projectId)?.name
  const of = job ? plain(job) : agent && (terminal ? t('talk.terminal', { agent: agentName(agent) }) : agentName(agent))
  const still = state.at !== 'live'
  const waits = asked(view?.value?.facts ?? null, t)
  const is = <Is talk={view?.value ?? null} row={row} still={still} />
  const below = waits ? <Waits asked={waits} /> : is
  return (
    <View style={{ flex: 1, paddingTop: edge.top, backgroundColor: c.ground }}>
      <Bar title={row ? nameOf(row.title ?? '', t) : ''} sub={[of, project && plain(project)].filter(Boolean).join(', ')} />
      {note && (
        <View style={{ paddingHorizontal: 16, paddingBottom: 8 }}>
          <Note icon={note.icon} title={t(note.title)} sub={t(note.sub)} button={note.action && { label: t('note.retry'), onPress: computer.refresh }} />
        </View>
      )}
      {show === 'talk' && view?.value ? (
        terminal ? (
          <>
            <Dark>
              <View style={{ flex: 1, marginHorizontal: 12, marginTop: 4, borderRadius: 18, overflow: 'hidden', backgroundColor: TERMINAL }}>
                <Rows talk={view.value} older={older} term />
              </View>
            </Dark>
            <View style={{ paddingHorizontal: 20, paddingTop: 14, paddingBottom: Math.max(edge.bottom, 14) }}>{below}</View>
          </>
        ) : (
          <Rows talk={view.value} older={older} below={below} end={Math.max(edge.bottom, 14) + 6} />
        )
      ) : (
        <View style={{ flex: 1, paddingHorizontal: 20, paddingBottom: Math.max(edge.bottom, 14) + 6 }}>
          <Nothing show={show} alive={row?.alive === true} terminal={terminal} still={still}>{!waits && is}</Nothing>
          {waits && below}
        </View>
      )}
    </View>
  )
}

/** A screen of it further up than this, and there is a way back down. */
const AWAY = 700

function Rows({ talk, older, term = false, below, end = 16 }: { talk: Said; older(): Promise<boolean>; term?: boolean; below?: ReactNode; end?: number }): ReactNode {
  const { c, t } = useLook()
  const list = useRef<FlatList>(null)
  const [reading, setReading] = useState(false)
  const [away, setAway] = useState(false)
  const rows = useMemo(() => talkRows(talk.turns).reverse(), [talk.turns])
  const more = (): void => {
    if (!talk.more || reading) return
    setReading(true)
    void older().finally(() => setReading(false))
  }
  const gap = term ? 21 : 18
  return (
    <View style={{ flex: 1 }}>
      <FlatList
        ref={list}
        inverted
        data={rows}
        keyExtractor={(r) => r.key}
        renderItem={({ item }) => (
          <View style={{ paddingTop: gap }}>
            <TalkRow row={item} term={term} />
          </View>
        )}
        // What is read stays where it is, whatever comes below it or above
        maintainVisibleContentPosition={{ minIndexForVisible: 0, autoscrollToTopThreshold: 80 }}
        onEndReached={more}
        onEndReachedThreshold={1.5}
        onScroll={(e) => setAway(e.nativeEvent.contentOffset.y > AWAY)}
        scrollEventThrottle={100}
        contentContainerStyle={{ paddingHorizontal: term ? 16 : 20, paddingTop: end, paddingBottom: term ? 0 : 4 }}
        ListHeaderComponent={below ? <View style={{ paddingTop: gap }}>{below}</View> : undefined}
        ListFooterComponent={
          reading ? (
            <View accessible accessibilityLabel={t('talk.reading')} style={{ paddingTop: 20, alignItems: 'center' }}>
              <Ring size={22} />
            </View>
          ) : undefined
        }
      />
      {away && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('talk.end')}
          onPress={() => list.current?.scrollToOffset({ offset: 0, animated: true })}
          style={({ pressed }) => ({ position: 'absolute', right: 16, bottom: 20, width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: c.line, backgroundColor: pressed ? c.fill : c.sheet })}
        >
          <Icon name="down" size={22} width={2} />
        </Pressable>
      )}
    </View>
  )
}

/** What the session is at. */
function Is({ talk, row, still }: { talk: Said | null; row?: SessionRow; still: boolean }): ReactNode {
  const { t, language } = useLook()
  const now = useNow()
  const alive = talk?.facts ? talk.facts.alive : row?.alive
  if (alive === false) return <Text as="small">{t('session.ended')}</Text>
  if (row?.limit)
    return (
      <View accessible style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        <Icon name="pause" size={18} colour="dim" width={2.4} />
        <Text as="sub" style={{ flex: 1 }}>{limitSaid(row.limit, now, language, t)}</Text>
      </View>
    )
  const works = talk && workingSince(talk)
  return works ? <Works since={works.since === undefined || now - Date.parse(works.since) < 60_000 ? '' : elapsed(works.since, now, t)} still={still} /> : null
}

const SAID = {
  nothing: { icon: 'chat', title: 'talk.none' },
  closed: { icon: 'term', title: 'talk.closed', sub: 'talk.closed.sub' },
  names: { icon: 'lock', title: 'job.names', sub: 'job.names.sub' },
  gone: { icon: 'chat', title: 'talk.gone', sub: 'job.gone.sub' }
} as const satisfies Partial<Record<Show, { icon: IconName; title: Key; sub?: Key }>>

/** In the place of what was said. */
function Nothing({ show, alive, terminal, still, children }: { show: Show; alive: boolean; terminal: boolean; still: boolean; children: ReactNode }): ReactNode {
  const { t } = useLook()
  const middle = { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 18, paddingHorizontal: 20 } as const
  if (show === 'talk' || show === 'revoked') return <View style={middle} />
  if (show === 'reading')
    return (
      <View style={middle}>
        {!still && (
          <View accessible accessibilityLabel={t('talk.reading')}>
            <Ring size={26} />
          </View>
        )}
      </View>
    )
  const { icon, title, sub }: { icon: IconName; title: Key; sub?: Key } = SAID[show]
  return (
    <View style={middle}>
      <Badge icon={show === 'nothing' && terminal ? 'term' : icon} ground="card" ink="dim" />
      <View style={{ gap: 6 }}>
        <Text as="sheet" center style={{ fontSize: 20, lineHeight: 27 }}>{t(show === 'nothing' && !alive ? 'talk.over' : title)}</Text>
        {sub && <Text center colour="dim">{t(sub)}</Text>}
      </View>
      {children}
    </View>
  )
}
