// What a session or a Task asks, where this phone can answer it: over a list as a sheet, and in a conversation in the place of
// the composer. A command may be allowed only once its end was on the screen.
import { useRouter } from 'expo-router'
import { useEffect, useLayoutEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react'
import { Pressable, ScrollView, Text as Native, TextInput, useWindowDimensions, View } from 'react-native'
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg'
import type { Asks, ComputerView } from '../../../../packages/mobile-client/src'
import { cleanOther, emptyAnswers, setOther, togglePick, type AskForm } from '../../../../src/core/prompts/askUserQuestion'
import { approvalAskOf } from '../../../../src/core/prompts/toolRequest'
import { answers, useAnswered, useShown, useTalk } from '../client'
import { answerOf, askOf, choiceOf, isOpen, isSeen, standOf, titleOf, type Ask, type Decision, type Given } from '../lib/ask'
import { plain } from '../lib/words'
import { Avatar } from './Avatar'
import { Button } from './Button'
import { Icon, Ring } from './Icon'
import { LinkNote } from './LinkNote'
import { Live } from './Live'
import { useLook } from './Look'
import { Copy } from './Markdown'
import { Sheet } from './Sheet'
import { hint, MONO, Text } from './Text'
import { Underway } from './Underway'

/** A press in the first moment of a button was meant for what was in its place. */
const FRESH_MS = 700
/** What the computer takes of the person's own words. */
const OWN_MAX = 4_096

type Approval = Extract<Ask, { kind: 'approval' }>
type Question = Extract<Ask, { kind: 'question' }>
interface Part<A> {
  ask: A
  /** On its way, or there is no connection. */
  off: boolean
  onGive(given: Given): void
}

/** False for a press that comes too soon after `what` was put there. */
function useMeant(what: unknown): () => boolean {
  const since = useRef(0)
  useEffect(() => {
    since.current = Date.now()
  }, [what])
  return () => since.current > 0 && Date.now() - since.current >= FRESH_MS
}

function Approve({ ask, off, small, onGive }: Part<Approval> & { small?: boolean }): ReactNode {
  const { c, t } = useLook()
  const { height } = useWindowDimensions()
  const [seen, setSeen] = useState(ask.lines.length === 0)
  const [open, setOpen] = useState(false)
  const box = useRef<ComponentRef<typeof ScrollView>>(null)
  const at = useRef({ y: 0, shown: 0, whole: 0 })
  const meant = useMeant(seen)
  const look = (o: Partial<typeof at.current>): void => {
    Object.assign(at.current, o)
    if (isSeen(at.current)) setSeen(true)
  }
  // An iPhone has been seen to say neither size of the first one it draws, which then could not be allowed
  useLayoutEffect(() => {
    box.current?.getNativeScrollRef()?.measure((_x, _y, _width, shown) => look({ shown }))
    box.current?.getInnerViewRef()?.measure((_x, _y, _width, whole) => look({ whole }))
  }, [])
  const more = (): void => {
    if (!open) setOpen(true)
    else box.current?.scrollTo({ y: at.current.y + at.current.shown * 0.85 })
  }
  const give = (decision: Decision) => (): void => {
    if (meant()) onGive({ decision })
  }
  const tall = small ? 48 : 52
  const text = ask.lines.map((l) => l.text).join('\n')
  return (
    <>
      {ask.lines.length > 0 && (
        <View style={{ flexDirection: 'row', borderRadius: 14, overflow: 'hidden', backgroundColor: c.ground }}>
          <ScrollView
            ref={box}
            nestedScrollEnabled
            onLayout={(e) => look({ shown: e.nativeEvent.layout.height })}
            onContentSizeChange={(_, whole) => look({ whole })}
            onScroll={(e) => look({ y: e.nativeEvent.contentOffset.y })}
            scrollEventThrottle={50}
            style={{ maxHeight: open ? height * (small ? 0.4 : 0.5) : small ? 140 : 196 }}
            contentContainerStyle={{ paddingVertical: 14, paddingLeft: 16, paddingRight: 8 }}
          >
            <Native style={{ fontFamily: MONO, fontSize: 14, lineHeight: 22, color: c.strong }}>
              {ask.lines.map((l, i) => (
                <Native key={i} style={l.tone && { color: l.tone === 'add' ? c.good : c.bad }}>{`${i > 0 ? '\n' : ''}${l.text}`}</Native>
              ))}
            </Native>
          </ScrollView>
          <View style={{ paddingTop: 14, paddingRight: 8 }}>
            <Copy text={text} />
          </View>
          {!seen && <Fade />}
        </View>
      )}
      {ask.about !== '' && <Text asWritten numberOfLines={small ? 3 : undefined}>{ask.about}</Text>}
      <View style={{ gap: 6 }}>
        <View style={{ flexDirection: 'row', gap: 10 }}>
          {ask.may.includes('decline') && <Button grow kind="plain" height={tall} label={t('ask.deny')} disabled={off} onPress={give('decline')} />}
          {!seen ? (
            <Button grow kind="line" height={tall} label={t(approvalAskOf(ask.tool) === 'command' ? 'ask.whole.command' : 'ask.whole')} onPress={more} />
          ) : (
            ask.may.includes('accept') && <Button grow height={tall} label={t('ask.allow')} disabled={off} onPress={give('accept')} />
          )}
        </View>
        {seen && ask.may.includes('acceptForSession') && <Button kind="text" height={44} label={t('ask.always')} disabled={off} onPress={give('acceptForSession')} />}
      </View>
    </>
  )
}

/** There is more below. */
function Fade(): ReactNode {
  const { c } = useLook()
  return (
    <View pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 64 }}>
      <Svg width="100%" height="100%">
        <Defs>
          <LinearGradient id="more" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor={c.ground} stopOpacity={0} />
            <Stop offset="1" stopColor={c.ground} stopOpacity={1} />
          </LinearGradient>
        </Defs>
        <Rect width="100%" height="100%" fill="url(#more)" />
      </Svg>
    </View>
  )
}

function Reply({ ask, off, small, onGive }: Part<Question> & { small?: boolean }): ReactNode {
  const { c, t } = useLook()
  const { form } = ask
  const [given, setGiven] = useState(() => emptyAnswers(form))
  const meant = useMeant(null)
  const { height } = useWindowDimensions()
  const parts = form.questions.map((q, i) => (
    <View key={i} style={{ gap: 8 }}>
      {form.questions.length > 1 && <Text asWritten style={{ fontSize: 16, lineHeight: 24, fontWeight: '600', color: c.strong }}>{q.question}</Text>}
      {q.multiSelect && <Text as="small">{t('ask.many')}</Text>}
      <View accessibilityRole={q.multiSelect ? undefined : 'radiogroup'} style={{ gap: 8 }}>
        {q.options.map((o, k) => (
          <Option key={k} label={o.label} about={o.description} many={q.multiSelect} on={given[i].picks.includes(k)} off={off} onPress={() => setGiven(togglePick(form, given, i, k))} />
        ))}
      </View>
      {ask.own && <Own form={form} text={given[i].other} off={off} onText={(v) => setGiven(setOther(form, given, i, v))} />}
    </View>
  ))
  return (
    <>
      {small ? (
        <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled" style={{ maxHeight: height * 0.42 }} contentContainerStyle={{ gap: 18 }}>
          {parts}
        </ScrollView>
      ) : (
        parts
      )}
      <Button height={small ? 48 : 52} label={t('ask.send')} disabled={off || answerOf(ask, { answers: given }) === null} onPress={() => meant() && onGive({ answers: given })} />
    </>
  )
}

function Option({ label, about, many, on, off, onPress }: { label: string; about: string | null; many: boolean; on: boolean; off: boolean; onPress(): void }): ReactNode {
  const { c, t } = useLook()
  const { name, best } = choiceOf(label)
  return (
    <Pressable
      accessibilityRole={many ? 'checkbox' : 'radio'}
      accessibilityState={{ checked: on, disabled: off }}
      disabled={off}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingHorizontal: 16, paddingVertical: 10, borderRadius: 14, borderWidth: 1.5,
        borderColor: on ? c.accent : 'transparent', backgroundColor: on ? c.accentSoft : pressed ? c.fill : c.ground
      })}
    >
      {many ? (
        <View style={{ width: 22, height: 22, borderRadius: 7, borderWidth: on ? 0 : 2, borderColor: c.dim, alignItems: 'center', justifyContent: 'center', backgroundColor: on ? c.accent : undefined }}>
          {on && <Icon name="check" size={14} width={3} colour="onAccent" />}
        </View>
      ) : (
        <View style={{ width: 22, height: 22, borderRadius: 11, borderWidth: on ? 7 : 2, borderColor: on ? c.accent : c.dim }} />
      )}
      <View style={{ flex: 1 }}>
        <Text as="name" asWritten style={{ fontWeight: '500' }}>{name}</Text>
        {about !== null && about !== '' && <Text as="sub" asWritten>{about}</Text>}
      </View>
      {best && <Text as="small">{t('ask.best')}</Text>}
    </Pressable>
  )
}

function Own({ form, text, off, onText }: { form: AskForm; text: string; off: boolean; onText(v: string): void }): ReactNode {
  const { c, t } = useLook()
  const lone = form.questions.every((q) => q.options.length === 0)
  return (
    <TextInput
      accessibilityLabel={t('ask.own')}
      placeholder={hint(t(lone ? 'say.reply' : 'ask.own'))}
      placeholderTextColor={c.dim}
      value={text}
      onChangeText={(v) => onText(cleanOther(v))}
      maxLength={OWN_MAX}
      editable={!off}
      multiline
      submitBehavior="blurAndSubmit"
      style={{ minHeight: 56, maxHeight: 140, paddingHorizontal: 16, paddingVertical: 16, borderRadius: 14, borderWidth: 1.5, borderColor: text.trim() === '' ? 'transparent' : c.accent, backgroundColor: c.ground, color: c.strong, fontSize: 16, lineHeight: 22 }}
    />
  )
}

const partOf = (ask: Ask, p: Omit<Part<Ask>, 'ask'> & { small?: boolean }): ReactNode => (ask.kind === 'approval' ? <Approve key={ask.key} ask={ask} {...p} /> : <Reply key={ask.key} ask={ask} {...p} />)

/** What became of an answer that can be given again, or that it is on its way. */
function After({ computer, at }: { computer: ComputerView; at: string }): ReactNode {
  const { t } = useLook()
  const answered = useAnswered(computer.runtimeId, at)
  const stand = standOf(null, answered, t)
  if (stand.at === 'sending') return <Underway checking={computer.unknown.some((x) => x.id === answered!.change)} />
  if (stand.at !== 'open' || !stand.said) return null
  return (
    <Live said={[stand.said.title, stand.said.sub]} style={{ flexDirection: 'row', gap: 8 }}>
      <Icon name={stand.said.at === 'no' ? 'x' : 'ask'} size={18} width={2.4} colour={stand.said.at === 'no' ? 'bad' : 'warn'} />
      <View style={{ flex: 1 }}>
        <Text as="small" colour={stand.said.at === 'no' ? 'bad' : 'warn'}>{stand.said.title}</Text>
        {stand.said.sub !== undefined && <Text as="small">{stand.said.sub}</Text>}
      </View>
    </Live>
  )
}

/** In a conversation: nothing can be written before it is answered. */
export function AskCard({ computer, ask }: { computer: ComputerView; ask: Ask }): ReactNode {
  const { c, t } = useLook()
  const { runtimeId } = computer
  const answered = useAnswered(runtimeId, ask.key)
  useShown(runtimeId, ask.key, 'card')
  const { at } = standOf(null, answered, t)
  // The conversation goes on as soon as it is read again
  if (at === 'done' || at === 'over') return null
  return (
    <View style={{ flexShrink: 1, paddingTop: 18, paddingHorizontal: 16, paddingBottom: ask.kind === 'approval' && ask.may.includes('acceptForSession') ? 8 : 16, gap: 14, borderRadius: 24, borderWidth: 1, borderColor: c.warnLine, backgroundColor: c.sheet }}>
      <Live said={[titleOf(ask, t)]} accessibilityRole="header" style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        <View style={{ width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: c.warnSoft }}>
          <Icon name="ask" size={17} width={2.4} colour="warn" />
        </View>
        <Text as="name" asWritten style={{ flex: 1, fontSize: 17, lineHeight: 24, fontWeight: '700' }}>{titleOf(ask, t)}</Text>
      </Live>
      {partOf(ask, { small: true, off: at === 'sending' || computer.state.at !== 'live', onGive: (given) => void answers.give(runtimeId, ask, given) })}
      <After computer={computer} at={ask.key} />
    </View>
  )
}

/** What a list or a Job was asked with, as it was when it was pressed: its row goes as soon as it is answered. */
export interface Asking {
  asks: Asks
  needs?: string
  /** Of the Job or the Task. */
  name: string
  agent: { name: string; mark?: string } | null
  /** Its project. */
  place?: string
  /** The Job to go to from here. */
  job?: string
  /** The session of the Task that asks. */
  session?: string
}

export function AskSheet({ computer, asking, onClose }: { computer: ComputerView; asking: Asking; onClose(): void }): ReactNode {
  const { c, t } = useLook()
  const router = useRouter()
  const { runtimeId } = computer
  const { asks, needs, name, agent, place, job } = asking
  const session = 'session' in asks ? asks.session : asking.session
  const { view } = useTalk(computer, 'session' in asks ? asks.session : '', 'session' in asks)
  const facts = view?.value?.facts ?? null
  const question = 'question' in asks ? computer.questions.value?.find((q) => q.id === asks.question) : undefined
  // The one that was there when it opened, and no other: a person answers what they read
  const [ask, setAsk] = useState<Ask | null>(null)
  const first = ask ?? askOf(asks, facts, question, needs)
  useEffect(() => {
    if (!ask && first) setAsk(first)
  }, [ask, first])
  const key = first?.key ?? ''
  const answered = useAnswered(runtimeId, key)
  useShown(runtimeId, key, 'sheet')
  const read = 'session' in asks ? facts !== null || view?.problem != null : computer.questions.value !== null && !computer.questions.kept
  const stand = standOf(first ? isOpen(first, facts, computer.questions) : read ? false : null, answered, t)
  const done = stand.at === 'done'
  useEffect(() => {
    if (done) onClose()
  }, [done, onClose])
  if (done) return null
  const over = stand.at === 'over' ? stand.said : null
  const allowed = computer.may('question' in asks ? 'questions-answer' : 'sessions-answer') === null
  const go = (to: () => void): void => {
    onClose()
    to()
  }
  const toJob = job === undefined ? undefined : () => go(() => router.push({ pathname: '/job/[computer]/[id]', params: { computer: runtimeId, id: job } }))
  return (
    <Sheet onClose={onClose}>
      <Pressable accessible accessibilityRole={toJob ? 'button' : 'header'} accessibilityHint={toJob && t('ask.job')} disabled={!toJob} onPress={toJob} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 16, opacity: pressed ? 0.6 : 1 })}>
        <Avatar agent={agent} mark={over ? 'none' : 'ask'} on="sheet" size={44} />
        <View style={{ flex: 1 }}>
          <Text as="sheet" asWritten style={{ fontSize: 20, lineHeight: 27 }}>{over ? over.title : first ? titleOf(first, t) : t(needs === 'permission' ? 'job.asks.permission' : 'job.asks.answer')}</Text>
          <Text as="sub" numberOfLines={1}>{plain(name)}</Text>
        </View>
        {toJob && <Icon name="right" size={18} colour="dim" width={2} />}
      </Pressable>
      {over ? (
        <>
          {first?.kind === 'approval' && first.lines.length > 0 && <Command text={first.lines.map((l) => l.text).join('\n')} height={140} />}
          {first?.kind === 'question' && first.command !== undefined && <Command text={first.command} height={140} />}
          {over.sub !== undefined && <Text>{over.sub}</Text>}
          {session !== undefined ? (
            <Button kind="plain" label={t('talk.open')} onPress={() => go(() => router.push({ pathname: '/talk/[computer]/[id]', params: { computer: runtimeId, id: session } }))} />
          ) : (
            <Button kind="plain" label={t(toJob ? 'ask.job' : 'close')} onPress={toJob ?? onClose} />
          )}
        </>
      ) : (
        <>
          <LinkNote computer={computer} />
          {!first ? (
            <View accessible accessibilityLabel={t('talk.reading')} style={{ minHeight: 120, alignItems: 'center', justifyContent: 'center' }}>
              <Ring size={26} />
            </View>
          ) : !allowed ? (
            <Text>{t('ask.off')}</Text>
          ) : (
            <>
              {(first.kind === 'approval' || first.command !== undefined) && (
                <View accessible style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 14, rowGap: 4 }}>
                  <Place icon="pc" text={plain(computer.name)} />
                  {place !== undefined && <Place icon="files" text={plain(place)} />}
                </View>
              )}
              {first.kind === 'question' && first.command !== undefined && <Command text={first.command} />}
              {partOf(first, { off: stand.at === 'sending' || computer.state.at !== 'live', onGive: (given) => void answers.give(runtimeId, first, given) })}
              <After computer={computer} at={key} />
            </>
          )}
        </>
      )}
    </Sheet>
  )
}

/** A command nothing more is asked of here. */
function Command({ text, height }: { text: string; height?: number }): ReactNode {
  const { c } = useLook()
  return (
    <View style={{ maxHeight: height, overflow: 'hidden', paddingVertical: 14, paddingHorizontal: 16, borderRadius: 14, backgroundColor: c.ground }}>
      <Native style={{ fontFamily: MONO, fontSize: 14, lineHeight: 22, color: c.strong }}>{text}</Native>
    </View>
  )
}

function Place({ icon, text }: { icon: 'pc' | 'files'; text: string }): ReactNode {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1 }}>
      <Icon name={icon} size={16} colour="dim" />
      <Text as="small" numberOfLines={1} style={{ flexShrink: 1 }}>{text}</Text>
    </View>
  )
}
