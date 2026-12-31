// What a Task came to: first what Astera saw of it, last what its agent says (Mobile M3c design §6).
import { useRouter } from 'expo-router'
import type { ReactNode } from 'react'
import { View } from 'react-native'
import type { ComputerView, Said, TaskResult } from '../../../../packages/mobile-client/src'
import { agentName, type Mark } from '../lib/jobs'
import { checkSaid, commitSaid, commitsOf, failuresOf, headline, isCurrent, isOver, restOf, short, underHeadline, type Ink } from '../lib/result'
import { plain } from '../lib/words'
import type { Key } from '../words'
import { Button } from './Button'
import { CheckLine } from './CheckLine'
import { FilesCard } from './Files'
import { Failures } from './Findings'
import { Icon, Ring, type IconName } from './Icon'
import { useNotice } from './LinkNote'
import { useLook } from './Look'
import { Markdown } from './Markdown'
import { Note } from './Note'
import { Outputs } from './Outputs'
import { useNow } from './now'
import { Badge, Group, Part } from './Row'
import { Text, useLarge } from './Text'
import type { Palette } from './theme'

const HEROES = {
  done: ['check', 'good', 'goodSoft'],
  fail: ['x', 'bad', 'badSoft'],
  ask: ['ask', 'warn', 'warnSoft'],
  pause: ['pause', 'dim', 'card'],
  none: ['ask', 'dim', 'card']
} as const satisfies Record<Exclude<Mark, 'run'>, readonly [IconName, keyof Palette, keyof Palette]>

export function Hero({ mark, title, sub, still }: { mark: Mark; title: string; sub: string; still: boolean }): ReactNode {
  const { c } = useLook()
  const [icon, ink, ground] = mark === 'run' ? [null, null, 'accentSoft' as const] : HEROES[mark]
  return (
    <View accessible accessibilityRole="header" style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
      <View style={{ width: 52, height: 52, borderRadius: 26, alignItems: 'center', justifyContent: 'center', backgroundColor: c[ground] }}>
        {icon ? <Icon name={icon} size={28} colour={ink} width={2.6} /> : <Ring size={26} still={still} />}
      </View>
      <View style={{ flex: 1 }}>
        <Text as="sheet">{title}</Text>
        {sub !== '' && <Text as="sub">{sub}</Text>}
      </View>
    </View>
  )
}

const VERDICTS = { approved: 'good', 'changes-requested': 'bad', unknown: 'dim' } as const satisfies Record<NonNullable<TaskResult['review']>['verdict'], Ink>
/** Who reviewed it, and how much they found. */
export function useReviewer(r: TaskResult): string {
  const { t } = useLook()
  const n = r.findings.length
  return [r.review?.agent !== undefined && agentName(r.review.agent), n > 0 && t(n === 1 ? 'review.findings.one' : 'review.findings', { n })].filter(Boolean).join(', ')
}

export function Result({ computer, id, r }: { computer: ComputerView; id: string; r: TaskResult }): ReactNode {
  const { t, language } = useLook()
  const router = useRouter()
  const now = useNow()
  const still = computer.state.at !== 'live'
  const { mark, key, params } = headline(r)
  const current = isCurrent(r)
  const found = failuresOf(r)
  const rest = restOf(r)
  const again = r.recheck !== undefined
  const reviewer = useReviewer(r)
  const commit = current ? commitSaid(r.commit, t) : null
  const to = { computer: computer.runtimeId, id }
  const output = (check: string, name: string) => (): void => router.push({ pathname: '/output/[computer]/[id]', params: { ...to, check, name, title: r.title } })
  // They are looked at once the work is known to be right, and else why it is not comes before them
  const files = (
    <>
      <Outputs computer={computer} id={id} r={r} />
      <FilesCard computer={computer} id={id} r={r} />
    </>
  )
  return (
    <>
      <Hero mark={mark} title={t(key, params)} sub={underHeadline(r, now, language, t)} still={still} />
      {r.recheckFailed !== undefined && !again && <Note icon="ask" title={t('result.again.failed')} sub={plain(r.recheckFailed)} />}
      {mark === 'done' && files}
      {isOver(r) && !again && r.commit.changed && <Commits commit={r.commit} />}
      {found && <Failures check={found.check} tests={found.tests} onOutput={found.check.output ? output(found.check.id, found.check.name) : undefined} />}
      {(rest.length > 0 || (r.review && !again)) && (
        <View style={{ gap: 10 }}>
          <Part title={t(again ? 'result.seen.now' : !current ? 'result.before' : found ? 'result.rest' : 'result.seen')}>
            <Group inset={56}>
              {rest.map((x) =>
                again ? (
                  <CheckLine key={x.id} title={plain(x.name)} ink="dim" said={t('task.checking')} runs={still ? 'still' : 'on'} />
                ) : (
                  <CheckLine key={x.id} title={plain(x.name)} {...checkSaid(x, t)} earlier={!current} onPress={x.output ? output(x.id, x.name) : undefined} />
                )
              )}
              {r.review && !again && (
                <CheckLine title={t('review')} sub={reviewer} ink={VERDICTS[r.review.verdict]} said={t(`review.${r.review.verdict}`)} earlier={!current} onPress={r.findings.length > 0 ? () => router.push({ pathname: '/findings/[computer]/[id]', params: to }) : undefined} />
              )}
            </Group>
          </Part>
          {commit && (
            <Text as="small" style={{ paddingHorizontal: 4 }}>
              {commit[0]}
              <Text as="small" mono>{commit[1]}</Text>
              {commit[2]}
            </Text>
          )}
          {again && <Text as="small" style={{ paddingHorizontal: 4 }}>{t('result.again.closed')}</Text>}
        </View>
      )}
      {mark !== 'done' && files}
      {r.report !== null && r.report.trim() !== '' && isOver(r) && (
        <Part title={t('result.report')}>
          <View style={{ paddingHorizontal: 4 }}>
            <Markdown text={r.report} />
          </View>
        </Part>
      )}
    </>
  )
}

/** The commit its checks ran on, beside the one the code is at. */
function Commits({ commit }: { commit: TaskResult['commit'] }): ReactNode {
  const { c, t } = useLook()
  const large = useLarge()
  return (
    <View style={{ flexDirection: large ? 'column' : 'row', gap: 10 }}>
      {commitsOf(commit).map(([title, id]) => (
        <View key={title} accessible style={{ flex: large ? undefined : 1, gap: 3, paddingHorizontal: 14, paddingVertical: 12, borderRadius: 14, backgroundColor: c.card }}>
          <Text as="small">{t(title)}</Text>
          <Text as="name" mono colour={title === 'result.commit.now' ? 'strong' : 'dim'}>{short(id)}</Text>
        </View>
      ))}
    </View>
  )
}

/** In the place of what was asked for, where it is not there: it is on its way, it cannot be seen, or it did not come. */
export function Missing({ computer, problem, gone, reading, again, children }: { computer: ComputerView; /** Null while it is on its way. */ problem: Said | null; gone: Key; reading: Key; again(): void; /** While it is on its way. */ children?: ReactNode }): ReactNode {
  const { t } = useLook()
  const note = useNotice(computer)
  // The note over it says that the computer is not there
  if (note) return null
  if (!problem)
    return (
      children ?? (
        <View accessible accessibilityLabel={t(reading)} style={{ flexGrow: 1, minHeight: 200, alignItems: 'center', justifyContent: 'center' }}>
          <Ring size={26} />
        </View>
      )
    )
  const names = problem.say === 'names-only'
  const lost = problem.say === 'gone' || problem.say === 'not-allowed'
  return (
    <View style={{ flexGrow: 1, alignItems: 'center', justifyContent: 'center', gap: 18, paddingHorizontal: 24, paddingVertical: 40 }}>
      <Badge icon={names ? 'lock' : 'file'} ground="card" ink="dim" />
      <View style={{ gap: 6 }}>
        <Text as="sheet" center style={{ fontSize: 20, lineHeight: 28 }}>{t(names ? 'job.names' : lost ? gone : 'read.failed')}</Text>
        {names && <Text center colour="dim">{t('job.names.sub')}</Text>}
      </View>
      {!names && !lost && <Button label={t('retry')} kind="plain" height={48} onPress={again} />}
    </View>
  )
}
