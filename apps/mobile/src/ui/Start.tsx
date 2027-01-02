// What this phone starts on the computer: a session on what is written here, or a Job that was drafted there.
import { useRouter } from 'expo-router'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Pressable, ScrollView, TextInput, useWindowDimensions, View } from 'react-native'
import { sessionModels, type ComputerView } from '../../../../packages/mobile-client/src'
import { drafts, NEW, starting, useRead, useShown, useStarters, useStarting } from '../client'
import { TEXT_MAX } from '../lib/changes'
import { nameOf } from '../lib/jobs'
import { startOn, type Chosen } from '../lib/models'
import { canStart, draftsOf, startSaid, usedSaid, type Starter } from '../lib/start'
import type { Said } from '../lib/toast'
import { plain } from '../lib/words'
import { AgentMark } from './Avatar'
import { Button } from './Button'
import { Icon, Ring, type IconName } from './Icon'
import { LinkNote } from './LinkNote'
import { Live } from './Live'
import { useLook } from './Look'
import { Sheet } from './Sheet'
import { hint, Text } from './Text'
import { Underway } from './Underway'

type Side = 'session' | 'job'

export function Start({ computer, project, onClose }: { computer: ComputerView; /** Its id: the one that is chosen at first. */ project?: string; onClose(): void }): ReactNode {
  const { c, mode, t } = useLook()
  const router = useRouter()
  const { runtimeId } = computer
  const going = useStarting(runtimeId)
  const [side, setSide] = useState<Side>(going?.what ?? 'session')
  const [failed, setFailed] = useState<Said | null>(null)
  const jobs = useMemo(() => computer.jobs.value && draftsOf(computer.jobs.value), [computer.jobs])
  useShown(runtimeId, NEW, 'sheet')
  useEffect(
    () =>
      starting.onEnd((id, s, end, place) => {
        if (id !== runtimeId) return
        // One that nobody can tell of is looked for before it is started again
        if (end.at !== 'done' && end.at !== 'lost') return setFailed(startSaid(end, s.what, t))
        onClose()
        if (place) router.push({ pathname: place.to, params: { computer: runtimeId, id: place.id } })
      }),
    [runtimeId, onClose, router, t]
  )
  const part = (is: Side, label: string): ReactNode => (
    <Pressable
      accessibilityRole="tab"
      accessibilityState={{ selected: side === is, disabled: going !== null }}
      disabled={going !== null}
      onPress={() => {
        setSide(is)
        setFailed(null)
      }}
      style={({ pressed }) => ({ flex: 1, minHeight: 44, paddingHorizontal: 8, paddingVertical: 6, borderRadius: 11, alignItems: 'center', justifyContent: 'center', backgroundColor: side === is ? (mode === 'light' ? c.sheet : c.fill) : undefined, opacity: pressed ? 0.7 : 1 })}
    >
      <Text as="name" center colour={side === is ? 'strong' : 'dim'} style={{ fontSize: 15, fontWeight: side === is ? '600' : '500' }}>{label}</Text>
    </Pressable>
  )
  const foot = (
    <>
      {failed && (
        <Live now said={[failed.title, failed.sub]} style={{ gap: 2 }}>
          <Text as="name" colour="bad">{failed.title}</Text>
          {failed.sub !== undefined && <Text as="sub">{failed.sub}</Text>}
        </Live>
      )}
      {going && <Underway checking={computer.unknown.some((x) => x.id === going.change)} />}
    </>
  )
  const at = { computer, off: going !== null, foot, onGo: () => setFailed(null) }
  return (
    <Sheet onClose={onClose}>
      <Text as="sheet" accessibilityRole="header">{t('start')}</Text>
      <LinkNote computer={computer} />
      <View accessibilityRole="tablist" style={{ flexDirection: 'row', gap: 4, padding: 4, borderRadius: 15, backgroundColor: c.ground }}>
        {part('session', t('start.session'))}
        {part('job', `${t('start.drafts')}${jobs && jobs.length > 0 ? ` ${jobs.length}` : ''}`)}
      </View>
      {side === 'session' ? <Session {...at} first={project} /> : <Drafts {...at} jobs={jobs} />}
    </Sheet>
  )
}

interface Side_ {
  computer: ComputerView
  /** Something is being started. */
  off: boolean
  foot: ReactNode
  onGo(): void
}

function Part({ label, children }: { label: string; children: ReactNode }): ReactNode {
  return (
    <View style={{ gap: 8 }}>
      <Text as="small" style={{ fontSize: 14, lineHeight: 19, fontWeight: '600' }}>{label}</Text>
      {children}
    </View>
  )
}

/** One of a list, which is opened in its place by pressing what is chosen. */
function Pick({ label, icon, name, sub, all, off, onPick }: { label: string; icon?: IconName; /** What is chosen, with a word on it. */ name: string; sub?: string; all: readonly { id: string; name: string; sub?: string; on: boolean }[]; off: boolean; onPick(id: string): void }): ReactNode {
  const { c } = useLook()
  const [open, setOpen] = useState(false)
  if (open)
    return (
      <View accessibilityRole="radiogroup" style={{ borderRadius: 14, overflow: 'hidden', backgroundColor: c.ground }}>
        {all.map((p) => (
          <Pressable
            key={p.id}
            accessibilityRole="radio"
            accessibilityState={{ checked: p.on }}
            onPress={() => {
              onPick(p.id)
              setOpen(false)
            }}
            style={({ pressed }) => ({ minHeight: 52, paddingHorizontal: 16, paddingVertical: 8, flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: pressed ? c.fill : undefined })}
          >
            <Text as="name" numberOfLines={1} style={{ flex: 1, fontWeight: '500' }}>{p.name}</Text>
            {p.sub !== undefined && <Text as="small">{p.sub}</Text>}
            {p.on && <Icon name="check" size={18} colour="accent" width={2.4} />}
          </Pressable>
        ))}
      </View>
    )
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[label, name, sub].filter(Boolean).join(', ')}
      disabled={off || all.length < 2}
      onPress={() => setOpen(true)}
      style={({ pressed }) => ({ minHeight: 56, paddingLeft: 16, paddingRight: 14, paddingVertical: 8, borderRadius: 14, flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: pressed ? c.fill : c.ground })}
    >
      {icon && <Icon name={icon} size={20} colour="dim" />}
      <View style={{ flex: 1, flexDirection: 'row', alignItems: 'baseline', gap: 8 }}>
        <Text as="name" numberOfLines={1} style={{ flexShrink: 1, fontWeight: '500' }}>{name}</Text>
        {sub !== undefined && <Text as="small">{sub}</Text>}
      </View>
      {all.length > 1 && <Icon name="down" size={18} colour="dim" />}
    </Pressable>
  )
}

const idOf = (s: Starter): string => `${s.kind} ${s.id}`

function Session({ computer, first, off, foot, onGo }: Side_ & { first?: string }): ReactNode {
  const { c, t, language } = useLook()
  const { fontScale } = useWindowDimensions()
  const { runtimeId } = computer
  const all = useStarters(computer)
  const projects = computer.projects.value
  const [text, setText] = useState(() => drafts.get(runtimeId, NEW))
  const [chosen, setChosen] = useState<string | null>(null)
  const [place, setPlace] = useState<string | null>(first ?? null)
  const [model, setModel] = useState<Chosen | null>(null)
  // What was chosen can go while this is open
  const who = all?.find((s) => idOf(s) === chosen) ?? all?.[0] ?? null
  const project = projects?.find((p) => p.id === place) ?? projects?.[0] ?? null
  const account = who?.kind === 'account' ? who.id : null
  const { got } = useRead(computer, 'accounts-models', account === null ? null : { account }, sessionModels)
  const models = got && 'value' in got && got.value.models.length > 0 ? got.value : null
  const on = models && account !== null ? startOn(models, account, model) : null
  const live = computer.state.at === 'live'
  const long = text.length > TEXT_MAX
  const wish = { text, who, project: project?.id ?? null, live }
  const few = (all?.length ?? 0) <= 3
  return (
    <>
      <Part label={t('start.what')}>
        <TextInput
          multiline
          editable={!off}
          value={text}
          onChangeText={(s) => {
            setText(s)
            drafts.set(runtimeId, NEW, s)
          }}
          placeholder={hint(t('start.hint'))}
          placeholderTextColor={c.dim}
          accessibilityLabel={t('start.what')}
          selectionColor={c.accent}
          style={{ minHeight: 104, maxHeight: 28 + 24 * 6 * Math.min(fontScale, 1.5), paddingVertical: 14, paddingHorizontal: 16, borderRadius: 14, backgroundColor: c.ground, fontSize: 16, lineHeight: 24, color: c.strong, textAlignVertical: 'top' }}
        />
        {long && <Text as="small" colour="bad">{t('say.long', { n: TEXT_MAX.toLocaleString(language) })}</Text>}
      </Part>
      <Part label={t('start.who')}>
        {!all ? (
          <View accessible accessibilityLabel={t('talk.reading')} style={{ height: 84, alignItems: 'center', justifyContent: 'center' }}>{live && <Ring size={22} />}</View>
        ) : all.length === 0 ? (
          <Text>{t('start.nobody')}</Text>
        ) : (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={{ marginHorizontal: -20 }} contentContainerStyle={{ flexGrow: 1, paddingHorizontal: 20, gap: 8 }}>
            {all.map((s) => {
              const on = s === who
              const used = usedSaid(s, t)
              return (
                <Pressable
                  key={idOf(s)}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: on, disabled: off }}
                  accessibilityLabel={[plain(s.name), used].filter(Boolean).join(', ')}
                  disabled={off}
                  onPress={() => setChosen(idOf(s))}
                  style={({ pressed }) => ({
                    flexGrow: 1, flexBasis: few ? 0 : undefined, width: few ? undefined : 112, minHeight: 84, paddingHorizontal: 8, paddingVertical: 12, gap: 6, borderRadius: 16, alignItems: 'center', justifyContent: 'center',
                    borderWidth: 1.5, borderColor: on ? c.accent : 'transparent', backgroundColor: on ? c.accentSoft : pressed ? c.fill : c.ground
                  })}
                >
                  <AgentMark kind={s.mark} size={24} />
                  <Text as="name" center numberOfLines={2} style={{ fontSize: 14, lineHeight: 19 }}>{plain(s.name)}</Text>
                  {used && <Text as="small" center colour={s.full ? 'warn' : 'dim'}>{used}</Text>}
                </Pressable>
              )
            })}
          </ScrollView>
        )}
      </Part>
      {account !== null && (on || !got) && (
        <Part label={t('model')}>
          {models && on ? (
            <Pick
              key={account}
              label={t('model')}
              name={on.name || t('model.usual')}
              sub={on.usual && on.name !== '' ? t('model.usual') : undefined}
              all={models.models.map((m) => ({ id: m.id, name: plain(m.name), sub: m.id === models.model ? t('model.usual') : undefined, on: m.id === (on.model ?? models.model) }))}
              off={off}
              onPick={(id) => setModel({ account, model: id })}
            />
          ) : (
            <View accessible accessibilityLabel={t('talk.reading')} style={{ minHeight: 56, alignItems: 'center', justifyContent: 'center' }}>{live && <Ring size={22} />}</View>
          )}
        </Part>
      )}
      <Part label={t('start.where')}>
        {projects?.length === 0 ? (
          <Text>{t('start.nowhere')}</Text>
        ) : (
          <Pick label={t('start.where')} icon="files" name={project ? plain(project.name) : ''} all={(projects ?? []).map((p) => ({ id: p.id, name: plain(p.name), on: p === project }))} off={off} onPick={setPlace} />
        )}
      </Part>
      {foot}
      <Button
        label={t('start.go', { name: plain(computer.name) })}
        disabled={off || !canStart(wish)}
        onPress={() => {
          onGo()
          if (who && project) starting.session(runtimeId, { text, who, project: project.id, model: on?.model })
        }}
      />
    </>
  )
}

function Drafts({ computer, jobs, off, foot, onGo }: Side_ & { jobs: ReturnType<typeof draftsOf> | null }): ReactNode {
  const { c, t } = useLook()
  const { runtimeId } = computer
  const [chosen, setChosen] = useState<string | null>(null)
  const job = jobs?.find((j) => j.id === chosen) ?? jobs?.[0] ?? null
  if (!jobs) return <View accessible accessibilityLabel={t('talk.reading')} style={{ height: 136, alignItems: 'center', justifyContent: 'center' }}>{computer.state.at === 'live' && <Ring size={22} />}</View>
  if (jobs.length === 0)
    return (
      <View style={{ minHeight: 136, gap: 4, alignItems: 'center', justifyContent: 'center' }}>
        <Text as="name" center>{t('start.none')}</Text>
        <Text as="sub" center>{t('start.none.sub')}</Text>
        {foot}
      </View>
    )
  return (
    <>
      <View accessibilityRole="radiogroup" style={{ gap: 8 }}>
        {jobs.map((j) => {
          const on = j === job
          const where = computer.projects.value?.find((p) => p.id === j.projectId)?.name
          return (
            <Pressable
              key={j.id}
              accessibilityRole="radio"
              accessibilityState={{ checked: on, disabled: off }}
              disabled={off}
              onPress={() => setChosen(j.id)}
              style={({ pressed }) => ({
                minHeight: 68, paddingHorizontal: 16, paddingVertical: 11, gap: 2, borderRadius: 16, justifyContent: 'center', borderWidth: 1.5, borderColor: on ? c.accent : 'transparent', backgroundColor: on ? c.accentSoft : pressed ? c.fill : c.ground
              })}
            >
              <Text as="name" numberOfLines={2}>{nameOf(j.title, t)}</Text>
              <Text as="small" numberOfLines={1}>{[t(j.total === 1 ? 'start.tasks.one' : 'start.tasks', { n: j.total }), where && plain(where)].filter(Boolean).join(', ')}</Text>
            </Pressable>
          )
        })}
      </View>
      {foot}
      <Button
        label={t('start.run', { name: plain(computer.name) })}
        disabled={off || !job || computer.state.at !== 'live'}
        onPress={() => {
          onGo()
          if (job) starting.job(runtimeId, job.id)
        }}
      />
    </>
  )
}
