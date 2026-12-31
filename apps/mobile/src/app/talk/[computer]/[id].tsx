// What was said in one session, the newest at the bottom, and what it waits for or is at below that.
import { useLocalSearchParams, useRouter } from 'expo-router'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { FlatList, KeyboardAvoidingView, Pressable, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { ChangeEnd, ComputerView, SessionRow, Talk as Said } from '../../../../../../packages/mobile-client/src'
import { sends, stateOf, useComputer, useSends, useTalk } from '../../../client'
import { endSaid } from '../../../lib/changes'
import { isGone } from '../../../lib/computer'
import { agentName, limitSaid, nameOf } from '../../../lib/jobs'
import { agentOf } from '../../../lib/sessions'
import { leftOf, lowOf, showOf, talkRows, workingSince, type Low, type Show } from '../../../lib/talk'
import { elapsed } from '../../../lib/time'
import { plain } from '../../../lib/words'
import { useSeeing } from '../../../notices'
import { AskCard } from '../../../ui/Ask'
import { Bar } from '../../../ui/Bar'
import { Cannot } from '../../../ui/Cannot'
import { Composer, Round, useKeyboard } from '../../../ui/Composer'
import { Down } from '../../../ui/Down'
import { Icon, Ring, type IconName } from '../../../ui/Icon'
import { LinkNote, useNotice } from '../../../ui/LinkNote'
import { Live } from '../../../ui/Live'
import { Dark, useLook } from '../../../ui/Look'
import { ModelChip, useModel } from '../../../ui/Models'
import { OnFile } from '../../../ui/Markdown'
import { useNow } from '../../../ui/now'
import { Revoked } from '../../../ui/Revoked'
import { Badge } from '../../../ui/Row'
import { useStill } from '../../../ui/still'
import { Text } from '../../../ui/Text'
import { TERMINAL } from '../../../ui/theme'
import { SentRow, TalkRow, Waits, Works } from '../../../ui/Turn'
import type { Key } from '../../../words'

export default function Talk(): ReactNode {
  const { computer: runtimeId, id, job } = useLocalSearchParams<{ computer: string; id: string; /** The title of the Job it was opened from. */ job?: string }>()
  const computer = useComputer(runtimeId)
  return !computer ? <Down /> : isGone(computer) ? <Revoked computer={computer} /> : <TalkOf key={`${runtimeId} ${id}`} computer={computer} id={id} job={job} />
}

function TalkOf({ computer, id, job }: { computer: ComputerView; id: string; job?: string }): ReactNode {
  const { c, t } = useLook()
  const edge = useSafeAreaInsets()
  const state = stateOf(computer)
  const note = useNotice(computer)
  const { namesOnly } = computer.grant
  const { view, older } = useTalk(computer, id, !namesOnly)
  useSeeing(computer.runtimeId, 'session', id)
  const row = computer.sessions.value?.find((s) => s.id === id)
  const show = showOf({ state, namesOnly, row, view })
  const terminal = row?.kind === 'terminal'
  const agent = row && agentOf(row)?.name
  const project = computer.projects.value?.find((p) => p.id === row?.projectId)?.name
  const of = job ? plain(job) : agent && (terminal ? t('talk.terminal', { agent: agentName(agent) }) : agentName(agent))
  const still = state.at !== 'live'
  const talk = view?.value ?? null
  const sent = useSends(computer.runtimeId, id)
  const low = show === 'talk' || show === 'nothing' || show === 'closed' ? lowOf({ computer, row, facts: talk?.facts ?? null }, t) : null
  const left = leftOf(sent, low, view?.readAt ?? null)
  const gone = left?.over ? left.left.key : null
  useEffect(() => {
    if (gone !== null) sends.drop(gone)
  }, [gone])
  const unknown = new Set(computer.unknown.map((x) => x.id))
  const said = sent.filter((s) => s !== left?.left)
  // Those of an earlier run whose answer is still asked for
  const before = computer.unknown.filter((x) => x.cmd === 'sessions-send' && x.target === id && !sent.some((s) => s.change === x.id))
  const works = terminal || !talk ? null : workingSince(talk)
  const rows = [
    ...before.map((x) => <SentRow key={x.id} sent={{ key: x.id, text: null, end: null }} checking term={terminal} />),
    ...said.map((s) => <SentRow key={s.key} sent={s} checking={unknown.has(s.change)} term={terminal} />),
    works && <Work key="works" since={works.since} still={still} />
  ].filter((x) => x !== null)
  const keyboard = useKeyboard()
  const router = useRouter()
  const { runtimeId } = computer
  const openFile = useCallback((file: string) => router.push({ pathname: '/talk-file/[computer]/[id]', params: { computer: runtimeId, id, file } }), [router, runtimeId, id])
  const stop = <Stop computer={computer} id={id} off={still} />
  const model = useModel(computer, id, !namesOnly && row?.kind === 'chat' && row.alive)
  // An agent that takes one prompt at a time takes no other model either while it works on one
  const chip = <ModelChip computer={computer} id={id} model={model} facts={talk?.facts?.model ?? null} agent={row ? named(agentOf(row)) : null} terminal={terminal} off={still || (low?.at === 'composer' && !low.now)} />
  const foot = left && !left.over ? <Left end={left.left.end!} /> : low && (
    low.at === 'composer' ? (
      <Composer runtimeId={computer.runtimeId} id={id} low={low} live={!still} busy={sent.some((s) => s.end === null)} after={talk?.turns.at(-1)?.id ?? null} model={chip} terminal={terminal} stop={stop} />
    ) : low.at === 'card' ? (
      <AskCard key={low.ask.key} computer={computer} ask={low.ask} />
    ) : low.at === 'asks' ? (
      <Waits asked={low.asked} />
    ) : show === 'closed' && low.why === 'not-now' ? null : (
      <Why low={low} row={row} since={talk ? workingSince(talk)?.since : undefined} still={still} stop={low.stop && stop} />
    )
  )
  return (
    <KeyboardAvoidingView behavior="padding" style={{ flex: 1, paddingTop: edge.top, backgroundColor: c.ground }}>
      <Bar title={row ? nameOf(row.title ?? '', t) : ''} sub={[of, project && plain(project)].filter(Boolean).join(', ')} />
      {note && (
        <View style={{ paddingHorizontal: 16, paddingBottom: 8 }}>
          <LinkNote computer={computer} />
        </View>
      )}
      {talk && (show === 'talk' || (show === 'nothing' && rows.length > 0)) ? (
        <OnFile value={openFile}>
          {terminal ? (
            <Dark>
              <View style={{ flex: 1, marginHorizontal: 12, marginTop: 4, borderRadius: 18, overflow: 'hidden', backgroundColor: TERMINAL }}>
                <Rows talk={talk} older={older} below={rows} term />
              </View>
            </Dark>
          ) : (
            <Rows talk={talk} older={older} below={rows} />
          )}
        </OnFile>
      ) : (
        <Nothing show={show} alive={row?.alive === true} terminal={terminal} still={still} />
      )}
      <View style={{ flexShrink: 1, paddingHorizontal: 12, paddingTop: terminal ? 12 : 6, paddingBottom: keyboard ? 10 : Math.max(edge.bottom, 14) }}>{foot}</View>
    </KeyboardAvoidingView>
  )
}

const named = (a: { name: string; mark?: string } | null): { name: string; mark?: string } | null => a && { name: agentName(a.name), mark: a.mark ?? a.name }

/** Ends what the session works on, not the session. */
function Stop({ computer, id, off }: { computer: ComputerView; id: string; off: boolean }): ReactNode {
  const { t } = useLook()
  const [at, setAt] = useState<'still' | 'stopping' | 'failed'>('still')
  const press = (): void => {
    setAt('stopping')
    void computer.run('sessions-cancel', { id }).end.then((e) => setAt(e.at === 'done' ? 'still' : 'failed'))
  }
  return (
    <>
      {at === 'failed' && <Live said={[t('stop.failed')]} style={{ flexShrink: 1 }}><Text as="small" colour="bad">{t('stop.failed')}</Text></Live>}
      <Round kind="stop" label={t('say.stop')} turns={at === 'stopping'} disabled={off} onPress={press} />
    </>
  )
}

function Left({ end }: { end: ChangeEnd }): ReactNode {
  const { t } = useLook()
  const said = endSaid(end, t, null)!
  return <Cannot icon="term" ink="warn" title={said.title} sub={said.sub!} />
}

/** Why there is no place to write. */
function Why({ low, row, since, still, stop }: { low: Extract<Low, { at: 'cannot' }>; row?: SessionRow; since?: string; still: boolean; stop: ReactNode }): ReactNode {
  const { t, language } = useLook()
  const now = useNow()
  switch (low.why) {
    case 'no-reply':
      return <Cannot icon="lock" title={t('cannot.reply')} sub={t('cannot.reply.sub')} end={stop} />
    case 'menu':
      return <Cannot icon="term" ink="warn" title={t('cannot.menu')} sub={t('cannot.menu.sub')} />
    case 'not-now':
      return <Cannot icon="eye" title={t('cannot.now')} sub={t('cannot.now.sub')} />
    case 'working':
      return <View style={{ padding: 8 }}><Work since={since} still={still} /></View>
    case 'ended':
      return <Text as="small" style={{ padding: 8 }}>{t('session.ended')}</Text>
    case 'limit':
      return (
        <View accessible style={{ flexDirection: 'row', alignItems: 'center', gap: 10, padding: 8 }}>
          <Icon name="pause" size={18} colour="dim" width={2.4} />
          <Text as="sub" style={{ flex: 1 }}>{limitSaid(row!.limit!, now, language, t)}</Text>
        </View>
      )
  }
}

function Work({ since, still }: { since?: string; still: boolean }): ReactNode {
  const { t } = useLook()
  const now = useNow()
  return <Works since={since === undefined || now - Date.parse(since) < 60_000 ? '' : elapsed(since, now, t)} still={still} />
}

/** Of the space between two rows, what is under the upper one: what can be pressed at its end reaches into it. */
const UNDER = 10
/** A screen of it further up than this, and there is a way back down. */
const AWAY = 700

function Rows({ talk, older, term = false, below }: { talk: Said; older(): Promise<boolean>; term?: boolean; /** What comes after the last of them. */ below: ReactNode[] }): ReactNode {
  const { c, t } = useLook()
  const list = useRef<FlatList>(null)
  const still = useStill()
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
          <View style={{ paddingTop: gap - UNDER, paddingBottom: UNDER }}>
            <TalkRow row={item} term={term} />
          </View>
        )}
        // What is read stays where it is, whatever comes below it or above
        maintainVisibleContentPosition={{ minIndexForVisible: 0, autoscrollToTopThreshold: 80 }}
        keyboardShouldPersistTaps="handled"
        onEndReached={more}
        onEndReachedThreshold={1.5}
        onScroll={(e) => setAway(e.nativeEvent.contentOffset.y > AWAY)}
        scrollEventThrottle={100}
        contentContainerStyle={{ paddingHorizontal: term ? 16 : 20, paddingTop: below.length > 0 ? (term ? 16 : 14) : (term ? 16 : 14) - UNDER, paddingBottom: UNDER + (term ? 0 : 4) }}
        ListHeaderComponent={below.length > 0 ? <View style={{ paddingTop: gap - UNDER, gap }}>{below}</View> : undefined}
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
          onPress={() => list.current?.scrollToOffset({ offset: 0, animated: !still.current })}
          style={({ pressed }) => ({ position: 'absolute', right: 16, bottom: 20, width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: c.line, backgroundColor: pressed ? c.fill : c.sheet })}
        >
          <Icon name="down" size={22} width={2} />
        </Pressable>
      )}
    </View>
  )
}

const SAID = {
  nothing: { icon: 'chat', title: 'talk.none' },
  closed: { icon: 'term', title: 'talk.closed', sub: 'talk.closed.sub' },
  names: { icon: 'lock', title: 'job.names', sub: 'job.names.sub' },
  gone: { icon: 'chat', title: 'talk.gone', sub: 'job.gone.sub' }
} as const satisfies Partial<Record<Show, { icon: IconName; title: Key; sub?: Key }>>

/** In the place of what was said. */
function Nothing({ show, alive, terminal, still }: { show: Show; alive: boolean; terminal: boolean; still: boolean }): ReactNode {
  const { t } = useLook()
  const middle = { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 18, paddingHorizontal: 40 } as const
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
    </View>
  )
}
