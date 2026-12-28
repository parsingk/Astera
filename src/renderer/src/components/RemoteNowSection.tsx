// "지금" in a paired Runtime's detail (remote status design §7.7 to §7.11): how busy the remote computer is, what runs
// there with a stop on each row, what waits to start and the limits it waits on (short resources design §5.5, §6), its
// checks, and the three actions, each with the line that says what it ends. The view is pure; what its buttons do is
// `nowActions`, a plain object of functions with every effect handed in; the section joins the two to the reading loop
// (lib/remoteNow.ts).
import { useEffect, useId, useRef, useState } from 'react'
import { CircleArrowUp, Clock } from 'lucide-react'
import type { RemoteApi, RemoteRuntimeInfo } from '../../../core/types'
import type { MessageKey } from '../../../core/i18n'
import { LIMIT_RANGES, type RuntimeLimits } from '../../../core/remote/limits'
import { cpuLevel, diskLevel, memoryLevel, parseNetworkChecks, type Level, type OverviewCheck, type OverviewRow, type RuntimeOverview } from '../../../core/remote/overview'
import type { RuntimeUpdate } from '../../../core/remote/update'
import { LevelMark } from './RemoteNowMark'
import { DIAGNOSTICS_CAPABILITY } from '../../../core/diagnostics/types'
import { RemoteDiagnostics, type RemoteDiagnosticsOpen } from './RemoteDiagnostics'
import { RemoteNowAction as Action } from './RemoteNowAction'
import { useI18n } from '../i18n/I18nProvider'
import { toast } from '../lib/toast'
import { confirmModal } from '../lib/confirm'
import { remoteCall } from '../lib/remoteSessions'
import { canTurnOnServer, disconnectServer, noteServerPing } from '../lib/serverLinks'
import {
  NOW_POLL_MS,
  NOW_FAILED_POLL_MS,
  byWord,
  caseKeys,
  checkSummary,
  createNowLoop,
  elapsedMs,
  gbText,
  holdIsShort,
  holdReason,
  limitInRange,
  limitUnit,
  limitValue,
  overviewAsk,
  sizeText,
  spanText,
  stopAllAsk,
  stopArgs,
  turnOffAsk,
  windowShown,
  type LimitKey,
  type NowState
} from '../lib/remoteNow'
import { changeFollow, changeOf, coordinatedText, endsAsk, endsText, waitsForText, workingText, type Change } from '../lib/remoteUpdate'
import { failureLine } from './remoteRuntimesText'

type T = (key: MessageKey, params?: Record<string, string | number>) => string
type Ping = Awaited<ReturnType<RemoteApi['ping']>>
type Reply = { status: number; body: unknown }
/** What `runtime-update` is asked for (remote update design §5.3). */
type UpdateWhen = 'idle' | 'now' | 'cancel'

/** One of this app's own preview tabs of the Runtime: the remote does not count them, so the app lists them itself. */
export interface NowPreview {
  tabId: string
  title: string
}
/** The wide action, the check read or the save of a limit in flight, if any. */
export type NowBusy = null | 'stopAll' | 'turnOff' | 'checks' | 'limits' | 'update'
/** The limit whose row is a number field, with what is typed in it. `invalid` once 저장 was pressed on a value outside
 *  the limit's range: the row then says the range, until the value is one that can be sent. */
export interface LimitEdit {
  key: LimitKey
  text: string
  invalid: boolean
}

const LEVEL_CLASS: Record<Level, string> = { ok: '', warn: ' is-warn', danger: ' is-danger' }
/** A share as a whole percent a bar can be as wide as. */
const share = (n: number): number => Math.max(0, Math.min(100, Math.round(n)))

function Card(p: { level: Level; word: string; label: string; value: string; bar: number | null; foot: string }): React.JSX.Element {
  return (
    <div className={`remote-now-card${LEVEL_CLASS[p.level]}`}>
      <span className="remote-now-label">{p.label}</span>
      <span className="remote-now-figure">
        {p.value}
        <LevelMark level={p.level} word={p.word} />
      </span>
      <span className="remote-now-bar" role="img" aria-label={p.bar === null ? p.label : `${p.label} ${p.bar}%`}>
        {p.bar !== null && <span style={{ width: `${p.bar}%` }} />}
      </span>
      <span className="remote-now-foot">{p.foot}</span>
    </div>
  )
}

const LIMIT_ROWS: ReadonlyArray<{ key: LimitKey; label: MessageKey }> = [
  { key: 'jobWorkers', label: 'settings.remote.now.limits.jobWorkers' },
  { key: 'freeDiskGb', label: 'settings.remote.now.limits.freeDisk' },
  { key: 'freeMemoryPercent', label: 'settings.remote.now.limits.freeMemory' }
]
/** A limit as its row says it: a count alone, gigabytes, a percent. */
const limitText = (key: LimitKey, n: number, t: T): string =>
  key === 'jobWorkers' ? String(n) : t(key === 'freeDiskGb' ? 'settings.remote.now.limits.gb' : 'settings.remote.now.limits.percent', { n })

/** The three limits a Runtime keeps for its Jobs' work agents (short resources design §5.5). A pairing with full control
 *  has 바꾸기 on each row, which turns that one row into a number field with 저장 and 취소; a read-only pairing sees the
 *  values. The range is said only for a value outside it. */
function Limits(p: {
  limits: RuntimeLimits
  canChange: boolean
  /** Something else is on its way: nothing here is pressed meanwhile. */
  off: boolean
  saving: boolean
  edit: LimitEdit | null
  t: T
  onChange(key: LimitKey): void
  onText(text: string): void
  onSave(): void
  onCancel(): void
}): React.JSX.Element {
  const { t } = p
  const id = useId()
  const open = p.canChange ? (p.edit?.key ?? null) : null
  /** A row that closes hands the focus back to its 바꾸기, so the keyboard stays where the person was. */
  const changers = useRef<Partial<Record<LimitKey, HTMLButtonElement | null>>>({})
  const was = useRef<LimitKey | null>(null)
  useEffect(() => {
    if (was.current !== null && open === null) changers.current[was.current]?.focus()
    was.current = open
  }, [open])
  /** The field of the row being changed: a save refused for its range hands the focus back to it. */
  const field = useRef<HTMLInputElement | null>(null)
  return (
    <div className="remote-now-block">
      <div className="remote-now-head">
        <h3 className="remote-now-title">{t('settings.remote.now.limits.title')}</h3>
        <span className="remote-now-sub">{t('settings.remote.now.limits.note')}</span>
      </div>
      <div className="remote-now-limits">
        {LIMIT_ROWS.map(({ key, label }) => {
          const name = t(label)
          if (p.edit !== null && open === key) {
            const edit = p.edit
            const unit = limitUnit(key, t)
            const [min, max] = LIMIT_RANGES[key]
            const fieldId = `${id}-${key}`
            const rangeId = `${fieldId}-range`
            return (
              <form
                key={key}
                className="remote-now-limit-row is-edit"
                noValidate
                onKeyDown={(e) => {
                  if (e.key !== 'Escape' || p.saving) return
                  e.preventDefault()
                  p.onCancel()
                }}
                onSubmit={(e) => {
                  e.preventDefault()
                  if (limitValue(key, edit.text) === null) field.current?.focus()
                  p.onSave()
                }}
              >
                <label htmlFor={fieldId}>{name}</label>
                <input
                  ref={field}
                  id={fieldId}
                  className="remote-now-limit-edit"
                  type="number"
                  inputMode="numeric"
                  min={min}
                  max={max}
                  step={1}
                  value={edit.text}
                  disabled={p.saving}
                  autoFocus
                  aria-label={unit === null ? undefined : `${name} ${unit}`}
                  aria-invalid={edit.invalid ? true : undefined}
                  aria-describedby={edit.invalid ? rangeId : undefined}
                  onChange={(e) => p.onText(e.target.value)}
                />
                {unit !== null && (
                  <span className="remote-now-limit-unit" aria-hidden="true">
                    {unit}
                  </span>
                )}
                <button type="submit" className="remote-now-row-act is-primary" disabled={p.off}>
                  {t('settings.remote.now.limits.save')}
                </button>
                <button type="button" className="remote-now-row-act" disabled={p.saving} onClick={p.onCancel}>
                  {t('common.cancel')}
                </button>
                {edit.invalid && (
                  <span id={rangeId} className="remote-now-limit-range" role="alert">
                    {t('settings.remote.now.limits.range', { min, max })}
                  </span>
                )}
              </form>
            )
          }
          return (
            <div key={key} className="remote-now-limit-row">
              <span className="remote-now-limit-name">{name}</span>
              <span className="remote-now-limit-value">{limitText(key, p.limits[key], t)}</span>
              {p.canChange && (
                <button
                  className="remote-now-row-act"
                  disabled={p.off}
                  aria-label={`${t('settings.remote.now.limits.change')} ${name}`}
                  ref={(el) => {
                    changers.current[key] = el
                  }}
                  onClick={() => p.onChange(key)}
                >
                  {t('settings.remote.now.limits.change')}
                </button>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

/** The work folders a check names (`worktrees.leftover` sends them one to a line), which the block lists in the code
 *  face under its line: they are what the person removes on the remote. No other check lists anything. */
const checkPaths = (c: OverviewCheck): string[] =>
  c.code === 'worktrees.leftover' && typeof c.params?.paths === 'string' ? c.params.paths.split('\n').filter((x) => x !== '') : []

/** A check that is not ok: its status word, then the case's title and line, or its name alone for a case this build has
 *  no words for (§7.4). */
function CheckBlock(p: { check: OverviewCheck; t: T }): React.JSX.Element {
  const { check: c, t } = p
  const keys = caseKeys(c)
  const fail = c.status === 'fail'
  const paths = checkPaths(c)
  return (
    <div className={`remote-now-check ${fail ? 'is-fail' : 'is-warn'}`}>
      <span className="remote-now-check-status">{t(fail ? 'settings.remote.now.checks.fail' : 'settings.remote.now.checks.warn')}</span>
      {keys === null ? (
        <span className="remote-now-check-title">{t(`settings.remote.now.check.${c.id}` as MessageKey)}</span>
      ) : (
        <span>
          <span className="remote-now-check-title">{t(keys.title, c.params)}</span> <span className="remote-now-check-line">{t(keys.line, c.params)}</span>
          {paths.length > 0 && (
            <span className="remote-now-check-paths">
              {paths.map((x) => (
                <code key={x}>{x}</code>
              ))}
            </span>
          )}
        </span>
      )}
    </div>
  )
}

/** The newer version installed there (remote update design §6): what a change waits for and ends, and the change itself.
 *  In the tone of news, not of a warning: nothing is wrong. */
function UpdateBlock(p: { update: RuntimeUpdate; buttons: boolean; busy: boolean; t: T; onUpdate(when: UpdateWhen): void }): React.JSX.Element {
  const { t, update: u } = p
  const working = workingText(u, t as never)
  const ends = endsText(u, t as never)
  const coordinated = coordinatedText(u, t as never)
  const button = (when: UpdateWhen, key: string, primary = false): React.JSX.Element => (
    <button className={primary ? 'remote-now-act is-primary' : 'remote-now-act'} disabled={p.busy} onClick={() => p.onUpdate(when)}>
      {t(`settings.remote.now.update.${key}` as MessageKey)}
    </button>
  )
  return (
    <div className="remote-now-update">
      {u.waiting ? <Clock size={16} aria-hidden /> : <CircleArrowUp size={16} aria-hidden />}
      <div className="remote-now-update-text">
        <div className="remote-now-update-head">
          <b>{t(u.waiting ? 'settings.remote.now.update.waiting' : 'settings.remote.now.update.title', { installed: u.installed })}</b>
          <span className="remote-now-sub">{t('settings.remote.now.update.running', { running: u.running })}</span>
        </div>
        {(working !== null || ends !== null) && (
          <dl className="remote-now-update-lines">
            {working !== null && (
              <div>
                <dt>{t(u.waiting ? 'settings.remote.now.update.waitsFor' : 'settings.remote.now.update.working')}</dt>
                <dd>{u.waiting ? waitsForText(u, t as never) : working}</dd>
              </div>
            )}
            {ends !== null && (
              <div>
                <dt>{t('settings.remote.now.update.ends')}</dt>
                <dd>{ends}</dd>
              </div>
            )}
          </dl>
        )}
        {coordinated !== null && <p className="remote-now-sub">{coordinated}</p>}
        {p.buttons && (
          <div className="remote-now-update-actions">
            {u.waiting ? (
              <>
                {button('now', 'now')}
                {button('cancel', 'cancel')}
              </>
            ) : working === null ? (
              button('now', 'go', true)
            ) : (
              <>
                {button('idle', 'whenDone', true)}
                {button('now', 'now')}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

export function RemoteNowView(p: {
  runtime: RemoteRuntimeInfo
  state: NowState
  previews: readonly NowPreview[]
  busy: NowBusy
  /** The rows being stopped, as `<kind>:<id>`: their buttons are off until they are gone. */
  stopping?: ReadonlySet<string>
  notice: string | null
  /** The limit being changed, if any. */
  limitEdit?: LimitEdit | null
  /** Whether the remote reaches what its agents need (remote logs and diagnosis design §5.9), once it has said: asked for
   *  apart from the rest, which does not wait for it. */
  network?: readonly OverviewCheck[] | null
  onDiagnostics?(what: RemoteDiagnosticsOpen['what']): void
  /** The Runtime is changing to a new version (remote update design §5.10): the link drops and comes back. */
  changing?: boolean
  onUpdate?(when: UpdateWhen): void
  onRowStop(row: OverviewRow): void
  onClosePreview(tabId: string): void
  onRecheck(): void
  onDisconnect(): void
  onStopAll(): void
  onTurnOff(): void
  onLimitChange?(key: LimitKey): void
  onLimitText?(text: string): void
  onLimitSave?(): void
  onLimitCancel?(): void
}): React.JSX.Element {
  const { t: translate } = useI18n()
  const t = translate as unknown as T
  const { runtime, state } = p
  const fullControl = runtime.permission === 'full-control'
  /** A wide action is on its way: nothing else is pressed meanwhile. */
  const wait = p.busy === 'stopAll' || p.busy === 'turnOff'
  const runningId = useId()
  const title = (
    <div className="remote-now-head">
      <h3 className="remote-now-title">{t('settings.remote.now.title')}</h3>
      {state.phase === 'ready' && (
        <span className="remote-now-sub">
          {t('settings.remote.now.uptime', { span: spanText(state.overview.at - Date.parse(state.overview.startedAt), t, 2) })}
        </span>
      )}
    </div>
  )
  const disconnect = (
    <Action
      label={t('settings.remote.now.disconnect.label')}
      line={fullControl ? t('settings.remote.now.disconnect.line') : t('serverRun.readOnly')}
      disabled={wait}
      onClick={p.onDisconnect}
    />
  )

  const changing = p.changing === true && (
    <div className="remote-now-update" role="status">
      <Clock size={16} aria-hidden />
      <div className="remote-now-update-head">
        <b>{t('settings.remote.now.update.changing')}</b>
        <span className="remote-now-sub">{t('settings.remote.now.update.linkDrops')}</span>
      </div>
    </div>
  )

  if (state.phase === 'reading')
    return (
      <div className="remote-now">
        {title}
        <p className="settings-hint">{t('settings.remote.now.reading')}</p>
      </div>
    )
  // The link dropped with the old version: that is the change, not a failure to say
  if (changing && state.phase !== 'ready')
    return (
      <div className="remote-now">
        {title}
        {changing}
      </div>
    )
  // An older remote says nothing of itself, and a read that failed says why: either way this computer can still leave
  if (state.phase !== 'ready')
    return (
      <div className="remote-now">
        {title}
        {state.phase === 'older' ? (
          <p className="settings-hint">{t('settings.remote.now.older', { name: runtime.name })}</p>
        ) : (
          <p className="settings-hint is-warning">{failureLine({ ok: false, code: state.code, message: state.message }, t as never)}</p>
        )}
        {/* Its Host hangs: its files and its command line are there all the same, and its log may say why */}
        {state.phase === 'failed' && state.code === 'REMOTE_TIMEOUT' && canTurnOnServer(runtime) && runtime.capabilities?.includes(DIAGNOSTICS_CAPABILITY) === true && (
          <RemoteDiagnostics place="detail" bytes={null} onOpen={(what) => p.onDiagnostics?.(what)} />
        )}
        <div className="remote-now-actions">{disconnect}</div>
      </div>
    )

  const o = state.overview
  const rows = o.rows ?? []
  const used = Math.max(0, o.memory.total - o.memory.available)
  const shown = rows.length + p.previews.length
  /** With the rows the Runtime left out past its limit: the head then says how many are shown of how many. */
  const count = shown + (o.more ?? 0)
  const ask = stopAllAsk(o)
  const checks = o.checks === undefined ? null : checkSummary([...(p.network ?? []), ...o.checks])
  /** What a reader hears for a meter that is not well, at either level: the word the checks use. */
  const levelWord = t('settings.remote.now.checks.warn')
  const checkName = (id: string): string => t(`settings.remote.now.check.${id}` as MessageKey)
  /** The Job work agents that wait to start, when there is one, and whether a shortage holds them. */
  const waiting = o.waiting !== undefined && o.waiting.n > 0 ? o.waiting : null
  const short = waiting !== null && holdIsShort(waiting.hold)

  return (
    <div className="remote-now">
      <div className="remote-now-block">
        {title}
        {changing ||
          (o.update !== undefined && (
            <UpdateBlock update={o.update} buttons={fullControl} busy={p.busy !== null} t={t} onUpdate={(when) => p.onUpdate?.(when)} />
          ))}
        <div className="remote-now-meters">
          <Card
            level={cpuLevel(o.cpu.percent)}
            word={levelWord}
            label={t('settings.remote.now.cpu')}
            value={o.cpu.percent === null ? '' : `${Math.round(o.cpu.percent)}%`}
            bar={o.cpu.percent === null ? null : share(o.cpu.percent)}
            foot={t('settings.remote.now.cores', { n: o.cpu.cores })}
          />
          <Card
            level={memoryLevel(o.memory, o.limits)}
            word={levelWord}
            label={t('settings.remote.now.memory')}
            value={`${gbText(used)} GB`}
            bar={o.memory.total > 0 ? share((used / o.memory.total) * 100) : null}
            foot={t('settings.remote.now.memoryCard', { total: gbText(o.memory.total) })}
          />
          {o.disk !== null && (
            <Card
              level={diskLevel(o.disk.free, o.limits)}
              word={levelWord}
              label={t('settings.remote.now.disk')}
              value={t('settings.remote.now.diskFree', { free: gbText(o.disk.free) })}
              bar={o.disk.total > 0 ? share(((o.disk.total - o.disk.free) / o.disk.total) * 100) : null}
              foot={t(o.disk.where === 'projects' ? 'settings.remote.now.diskCard.projects' : 'settings.remote.now.diskCard.astera', { total: gbText(o.disk.total) })}
            />
          )}
        </div>
      </div>

      <div className="remote-now-block">
        <div className="remote-now-head">
          <h3 className="remote-now-title" id={runningId}>
            {t('settings.remote.now.running')}
          </h3>
          <span className="remote-now-sub">{count > shown ? `${shown} / ${count}` : count}</span>
        </div>
        {count === 0 ? (
          <p className="settings-hint">{t('settings.remote.now.empty')}</p>
        ) : (
          <div className="remote-now-table-wrap">
            <table className="remote-now-table" aria-labelledby={runningId}>
              <thead>
                <tr>
                  <th scope="col">{t('settings.remote.now.col.kind')}</th>
                  <th scope="col">{t('settings.remote.now.col.name')}</th>
                  <th scope="col">{t('settings.remote.now.col.by')}</th>
                  <th scope="col">{t('settings.remote.now.col.elapsed')}</th>
                  <th scope="col" className="is-num" title={t('settings.remote.now.cpuTip')}>
                    {t('settings.remote.now.cpu')}
                  </th>
                  <th scope="col" className="is-num">
                    {t('settings.remote.now.memory')}
                  </th>
                  {fullControl && (
                    <th scope="col" className="is-act">
                      <span className="sr-only">{t('settings.remote.now.col.action')}</span>
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const elapsed = elapsedMs(o, row.startedAt)
                  const label = t(row.kind === 'terminal' ? 'settings.remote.now.row.close' : 'settings.remote.now.row.stop')
                  return (
                    <tr key={`${row.kind}:${row.id}`}>
                      <td className="is-dim">{t(`settings.remote.now.kind.${row.kind}`)}</td>
                      <th scope="row">{row.name}</th>
                      <td>{byWord(row.by, t)}</td>
                      <td>{elapsed === null ? '' : spanText(elapsed, t, 1)}</td>
                      <td className="is-num">{o.rowUsage && row.cpu !== null ? `${Math.round(row.cpu)}%` : ''}</td>
                      <td className="is-num">{o.rowUsage && row.memory !== null ? sizeText(row.memory) : ''}</td>
                      {fullControl && (
                        <td className="is-act">
                          {row.stop !== null && (
                            <button
                              className="remote-now-row-act"
                              disabled={wait || p.stopping?.has(`${row.kind}:${row.id}`) === true}
                              aria-label={`${label} ${row.name}`}
                              onClick={() => p.onRowStop(row)}
                            >
                              {label}
                            </button>
                          )}
                        </td>
                      )}
                    </tr>
                  )
                })}
                {p.previews.map((v) => (
                  <tr key={`preview:${v.tabId}`}>
                    <td className="is-dim">{t('settings.remote.now.kind.preview')}</td>
                    <th scope="row">{v.title}</th>
                    <td>{t('settings.remote.now.by.you')}</td>
                    <td />
                    <td className="is-num" />
                    <td className="is-num" />
                    {fullControl && (
                      <td className="is-act">
                        <button
                          className="remote-now-row-act"
                          disabled={wait}
                          aria-label={`${t('settings.remote.now.row.close')} ${v.title}`}
                          onClick={() => p.onClosePreview(v.tabId)}
                        >
                          {t('settings.remote.now.row.close')}
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {waiting !== null && (
          <p className={short ? 'remote-now-waiting is-danger' : 'remote-now-waiting'}>
            {short && <LevelMark level="danger" word={levelWord} />}
            <span>
              {t('settings.remote.now.waiting', { n: waiting.n })}
              {waiting.hold !== null && <span className="remote-now-waiting-why">{` · ${holdReason(waiting.hold, t)}`}</span>}
            </span>
          </p>
        )}
        {o.rowUsage && typeof o.own?.memory === 'number' && <span className="settings-hint">{t('settings.remote.now.own', { size: sizeText(o.own.memory) })}</span>}
      </div>

      {o.limits !== undefined && (
        <Limits
          limits={o.limits}
          canChange={fullControl}
          off={p.busy !== null}
          saving={p.busy === 'limits'}
          edit={p.limitEdit ?? null}
          t={t}
          onChange={(key) => p.onLimitChange?.(key)}
          onText={(text) => p.onLimitText?.(text)}
          onSave={() => p.onLimitSave?.()}
          onCancel={() => p.onLimitCancel?.()}
        />
      )}

      <div className="remote-now-block">
        <div className="remote-now-head">
          <h3 className="remote-now-title">{t('settings.remote.now.checks.title')}</h3>
          {checks !== null && (
            <span className="remote-now-sub">
              {checks.fail > 0
                ? t('settings.remote.now.checks.countsFail', { ok: checks.ok, warn: checks.warn, fail: checks.fail })
                : t('settings.remote.now.checks.counts', { ok: checks.ok, warn: checks.warn })}
            </span>
          )}
          <button className="remote-now-row-act is-end" disabled={p.busy !== null} onClick={p.onRecheck}>
            {t('settings.remote.now.checks.again')}
          </button>
        </div>
        {/* An id can come twice: a row for each address that does not answer */}
        {checks?.open.map((c, i) => <CheckBlock key={`${c.id}:${i}`} check={c} t={t} />)}
        {checks !== null && checks.passed.length > 0 && (
          <span className="settings-hint">{t('settings.remote.now.checks.passed', { names: checks.passed.map(checkName).join(', ') })}</span>
        )}
        {o.tools !== undefined && o.tools.length > 0 && (
          <div className="remote-now-tools">
            {o.tools.map((tool) => (
              <span key={tool.name}>
                {tool.name} <b>{tool.version ?? t('settings.remote.now.tools.none')}</b>
              </span>
            ))}
          </div>
        )}
      </div>

      {/* A remote that says what its logs take can give them (remote logs and diagnosis design §5.3) */}
      {fullControl && o.logs !== undefined && <RemoteDiagnostics place="detail" bytes={o.logs.bytes} onOpen={(what) => p.onDiagnostics?.(what)} />}

      <div className="remote-now-actions">
        {disconnect}
        {fullControl && (
          <Action
            label={t('settings.remote.now.stopAll.label')}
            line={ask.total === 0 ? t('settings.remote.now.stopAll.none') : t('settings.remote.now.stopAll.line', { n: ask.total })}
            disabled={p.busy !== null || ask.total === 0}
            onClick={p.onStopAll}
          />
        )}
        {canTurnOnServer(runtime) && (
          <Action
            danger
            label={t(p.busy === 'turnOff' ? 'settings.remote.now.turnOff.busy' : 'settings.remote.now.turnOff.label')}
            line={o.appAttached ? t('settings.remote.now.turnOff.appOpen') : t('settings.remote.now.turnOff.line')}
            disabled={p.busy !== null || o.appAttached}
            onClick={p.onTurnOff}
          />
        )}
        <p className="settings-hint" role="status">
          {p.notice ?? ''}
        </p>
      </div>
    </div>
  )
}

/** Everything `nowActions` touches, handed in: the section gives the real ones, a test its own. */
export interface NowActionsDeps {
  runtime: { runtimeId: string; name: string }
  t: T
  /** A Host command on the Runtime. */
  call(cmd: string, args: Record<string, unknown>): Promise<Reply>
  confirm(q: { title: string; body: string; confirmLabel: string; cancelFocus: true }): Promise<boolean>
  /** Turns the Runtime's Astera off over the pairing's SSH route. */
  shutdown(): Promise<{ ok: true; ping: Ping } | { ok: false; code: string; message: string }>
  /** Disconnects this computer from the Runtime; `onRefused` hears why not. */
  disconnect(onRefused: (why: { code: string; message: string }) => void): Promise<boolean>
  /** Reads the status again now, the checks too when asked. */
  again(checks: boolean): Promise<void>
  /** Has the remote try the addresses its agents need. Only a person's own ask does (remote logs and diagnosis design §5.9). */
  network(): Promise<void>
  /** Says a failure to the person. */
  fail(line: string): void
  busy(): NowBusy
  setBusy(b: NowBusy): void
  setNotice(line: string | null): void
  /** Tells the link store what the Runtime answered after it was turned off. */
  notePing(ping: Ping): void
  /** The pairing's state changed (disconnected, or its Astera off): whoever lists the Runtimes reads again. */
  onChanged(): void
  /** The rows whose stop is on its way, so a second press sends nothing more. A row stays here until it is gone. */
  inFlight: { has(key: string): boolean; add(key: string): unknown; delete(key: string): unknown }
  /** Whether the status read last still lists the row. */
  listed(key: string): boolean
  sleep(ms: number): Promise<void>
  /** The Runtime is changing to `installed`: the screen says so until another Host answers (lib/remoteUpdate.ts). */
  changing(o: RuntimeOverview, installed: string, lost?: string): void
}

/** After a row's stop was answered, how long until the status is read again while the row is still listed, and how many
 *  times: the Runtime answers when it has ended the row, and the row's processes may take a moment more to leave. */
export const ROW_GONE_LOOK_MS = 1_000
export const ROW_GONE_LOOKS = 3
/** How often the status is asked while the Runtime changes its version. */
export const CHANGE_LOOK_MS = 2_000

/** The codes of a call whose answer did not come back over the link. */
const LOST_ANSWER: ReadonlySet<string> = new Set(['RUNTIME_OFFLINE', 'RUNTIME_OUTCOME_UNKNOWN', 'REMOTE_TIMEOUT'])

const answered = (status: number): boolean => status >= 200 && status < 300
/** The sum of a tally the Runtime sent (`{ job, session, run, terminal }`), nothing for anything else. */
const tallied = (v: unknown): number =>
  typeof v === 'object' && v !== null ? Object.values(v as Record<string, unknown>).reduce<number>((n, x) => n + (typeof x === 'number' && Number.isFinite(x) && x > 0 ? x : 0), 0) : 0

/** What the buttons of "지금" do (§7.7 to §7.10). A row's stop and 연결 끊기 ask nothing first; the two wide actions ask,
 *  one at a time. Every one of them ends with the status read again, so the screen shows what is there now. */
export function nowActions(d: NowActionsDeps): {
  rowStop(row: OverviewRow): Promise<void>
  stopAll(o: RuntimeOverview): Promise<void>
  turnOff(o: RuntimeOverview): Promise<void>
  disconnect(): Promise<void>
  recheck(): Promise<void>
  /** Sets one limit on the Runtime. True when it was saved. */
  setLimit(key: LimitKey, value: number): Promise<boolean>
  /** Changes the Runtime to the version installed on it: when its work is done, now, or not after all. */
  update(when: UpdateWhen, o: RuntimeOverview): Promise<void>
} {
  const { t } = d
  const refusal = (r: Reply): string => {
    const body = typeof r.body === 'object' && r.body !== null ? (r.body as Record<string, unknown>) : {}
    return failureLine({ ok: false, code: typeof body.code === 'string' ? body.code : String(r.status), message: typeof body.error === 'string' ? body.error : '' }, t as never)
  }
  const thrown = (err: unknown): string => failureLine({ ok: false, code: 'FAILED', message: err instanceof Error ? err.message : String(err) }, t as never)

  return {
    async rowStop(row) {
      const key = `${row.kind}:${row.id}`
      if (row.stop === null || d.inFlight.has(key)) return
      d.inFlight.add(key)
      let ended = false
      try {
        const r = await d.call(row.stop, stopArgs(row))
        // 404: it ended by itself between the read and the press, which the read below shows
        ended = answered(r.status) || r.status === 404
        if (!ended) d.fail(refusal(r))
      } catch (err) {
        d.fail(thrown(err))
      }
      try {
        await d.again(false)
        // Ended, and the read right after may list it still: its button stays off and the list is read again shortly,
        // so the row goes without the person waiting for the next turn or pressing twice
        for (let look = 0; ended && look < ROW_GONE_LOOKS && d.listed(key); look++) {
          await d.sleep(ROW_GONE_LOOK_MS)
          await d.again(false)
        }
      } finally {
        d.inFlight.delete(key)
      }
    },

    async stopAll(o) {
      if (d.busy() !== null) return
      const ask = stopAllAsk(o)
      if (ask.total === 0) return
      const list = ask.parts.map((part) => `${t(`settings.remote.now.kind.${part.kind}`)} ${part.n}`).join(', ')
      const lines = [t('settings.remote.now.stopAll.ends', { list }), ...(ask.others > 0 ? [t('settings.remote.now.stopAll.others', { n: ask.others })] : [])]
      const yes = await d.confirm({
        title: t('settings.remote.now.stopAll.title', { name: d.runtime.name }),
        body: lines.join('\n'),
        confirmLabel: t('settings.remote.now.stopAll.label'),
        cancelFocus: true
      })
      if (!yes) return
      d.setBusy('stopAll')
      d.setNotice(null)
      try {
        const r = await d.call('runtime-stop-all', {})
        if (answered(r.status)) {
          const body = typeof r.body === 'object' && r.body !== null ? (r.body as { ended?: unknown; left?: unknown }) : {}
          const n = tallied(body.ended)
          const m = tallied(body.left)
          d.setNotice(m > 0 ? t('settings.remote.now.stopAll.doneSome', { n, m }) : t('settings.remote.now.stopAll.done', { n }))
        } else d.fail(refusal(r))
      } catch (err) {
        d.fail(thrown(err))
      }
      await d.again(false)
      d.setBusy(null)
    },

    async turnOff(o) {
      if (d.busy() !== null) return
      const ask = turnOffAsk(o)
      const lines = [
        ...(ask.total > 0 ? [t('settings.remote.now.turnOff.count', { n: ask.total })] : []),
        ...(ask.jobs === null ? [] : [t(ask.jobs === 'resume' ? 'settings.remote.now.turnOff.jobs' : 'settings.remote.now.turnOff.jobsOff')]),
        ...(o.counts.coordinated ? [t('settings.remote.now.update.coordinated', { n: o.counts.coordinated })] : [])
      ]
      const yes = await d.confirm({
        title: t('settings.remote.now.turnOff.title', { name: d.runtime.name }),
        body: lines.join('\n'),
        confirmLabel: t('settings.remote.now.turnOff.confirm'),
        cancelFocus: true
      })
      if (!yes) return
      d.setBusy('turnOff')
      d.setNotice(null)
      try {
        const r = await d.shutdown()
        if (r.ok) {
          // Off now: the band and the status bar say so at once, and the list shows the row with 켜기
          d.notePing(r.ping)
          d.onChanged()
        } else {
          d.fail(failureLine(r, t as never))
          await d.again(false)
        }
      } catch (err) {
        d.fail(thrown(err))
      }
      d.setBusy(null)
    },

    async disconnect() {
      if (await d.disconnect((why) => d.fail(failureLine({ ok: false, ...why }, t as never)))) d.onChanged()
    },

    async recheck() {
      if (d.busy() !== null) return
      d.setBusy('checks')
      // The internet's rows come when they come: a name server that says nothing there takes five seconds, and the other
      // actions do not wait for it
      const internet = d.network()
      await d.again(true)
      d.setBusy(null)
      await internet
    },

    async setLimit(key, value) {
      // A value the Runtime would refuse is never sent: the row says the range instead
      if (d.busy() !== null || !limitInRange(key, value)) return false
      d.setBusy('limits')
      let saved = false
      try {
        const r = await d.call('runtime-limits-set', { [key]: value })
        saved = answered(r.status)
        if (!saved) d.fail(refusal(r))
      } catch (err) {
        d.fail(thrown(err))
      }
      // The checks too: where the disk and the memory checks fail follows the limits
      if (saved) await d.again(true)
      d.setBusy(null)
      return saved
    },

    async update(when, o) {
      if (d.busy() !== null || o.update === undefined) return
      const installed = o.update.installed
      const ask = when === 'now' ? endsAsk(o, d.runtime.name, t as never) : null
      if (ask !== null && !(await d.confirm({ ...ask, confirmLabel: t('settings.remote.now.update.now'), cancelFocus: true }))) return
      d.setBusy('update')
      /** What was asked for ends the Host, at once or when nothing is at work by then, and the link its answer travels on: no
       *  answer is taken for the change, and the loop finds out (changeFollow). */
      const lost = (): boolean => when !== 'cancel'
      try {
        const r = await d.call('runtime-update', { when })
        const body = typeof r.body === 'object' && r.body !== null ? (r.body as { state?: unknown; code?: unknown }) : {}
        if (answered(r.status)) {
          if (body.state === 'leaving') d.changing(o, installed)
        } else if (lost() && typeof body.code === 'string' && LOST_ANSWER.has(body.code)) d.changing(o, installed, refusal(r))
        else d.fail(refusal(r))
      } catch (err) {
        if (lost()) d.changing(o, installed, thrown(err))
        else d.fail(thrown(err))
      }
      await d.again(false)
      d.setBusy(null)
    }
  }
}

/** Whether this answer is the first to say that the Astera there is off. Not while it changes its version, which is the
 *  one time it goes and comes back by itself, and this section says how that goes. */
export const wentOff = (before: NowState, s: NowState, changing: boolean): boolean => !changing && s.phase === 'failed' && s.off === true && !(before.phase === 'failed' && before.off === true)

/** "지금" for one paired Runtime: reads its status when it opens (the checks too) and every few seconds after, resting
 *  while the window is hidden, and stops reading when it closes. */
export function RemoteNowSection(p: {
  runtime: RemoteRuntimeInfo
  previews: readonly NowPreview[]
  onClosePreview(tabId: string): void
  /** This computer disconnected from the Runtime, or turned its Astera off. */
  onChanged(): void
  /** The remote was found to be off: its row has 켜기 and its logs, and takes this section's place. */
  onOff(): void
  /** 로그 보기 or 진단 파일 저장 was pressed. Whoever lists the Runtimes holds the window, which outlives this section. */
  onDiagnostics?(what: RemoteDiagnosticsOpen['what']): void
}): React.JSX.Element {
  const { t } = useI18n()
  const { runtimeId, name } = p.runtime
  const [state, setState] = useState<NowState>({ phase: 'reading' })
  const [busy, setBusy] = useState<NowBusy>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [limitEdit, setLimitEdit] = useState<LimitEdit | null>(null)
  /** A change of version under way there (lib/remoteUpdate.ts), and the same for the loop, which reads it between renders. */
  const [change, setChange] = useState<Change | null>(null)
  const changeNow = useRef<Change | null>(null)
  const noteChange = (c: Change | null): void => {
    changeNow.current = c
    setChange(c)
  }
  /** What is in flight, for a press that comes before the next render. */
  const busyNow = useRef<NowBusy>(null)
  const inFlight = useRef(new Set<string>())
  /** The same rows for the view, which turns their buttons off. */
  const [stopping, setStopping] = useState<ReadonlySet<string>>(new Set())
  /** The status read last, for an action that asks right after its own read. */
  const latest = useRef<NowState>({ phase: 'reading' })
  const loop = useRef<ReturnType<typeof createNowLoop> | null>(null)
  /** The internet's rows as the remote last said them, for this remote. An older remote has none, and an ask that failed
   *  leaves what was there: the status itself says what is wrong with the link. */
  const [network, setNetwork] = useState<{ of: string; checks: readonly OverviewCheck[] } | null>(null)
  const askNetwork = useRef<() => Promise<void>>(async () => {})
  askNetwork.current = async () => {
    const r = await remoteCall(runtimeId, 'runtime-network', {}).catch(() => null)
    const checks = r?.status === 200 ? parseNetworkChecks(r.body) : null
    if (checks !== null) setNetwork({ of: runtimeId, checks })
  }
  useEffect(() => {
    const made = createNowLoop({
      read: (args) => remoteCall(runtimeId, 'runtime-overview', overviewAsk(args)),
      onState: (s) => {
        const next = changeFollow(changeNow.current, latest.current, s, Date.now())
        if (next.change !== changeNow.current) noteChange(next.change)
        if (next.done !== null) toast.success((t as unknown as T)('settings.remote.now.update.done', { installed: next.done }))
        if (next.failed !== undefined) toast.error(next.failed)
        if (wentOff(latest.current, s, changeNow.current !== null)) p.onOff()
        latest.current = s
        setState(s)
      },
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      paused: () => document.hidden,
      resumed: windowShown,
      everyMs: NOW_POLL_MS,
      failedEveryMs: NOW_FAILED_POLL_MS
    })
    loop.current = made
    made.start({ rows: true, checks: true })
    void askNetwork.current()
    // Another Runtime's limits are not this one's: a row left open closes
    setLimitEdit(null)
    noteChange(null)
    return () => {
      made.stop()
      loop.current = null
    }
  }, [runtimeId])

  const actions = nowActions({
    runtime: { runtimeId, name },
    t: t as unknown as T,
    call: (cmd, args) => remoteCall(runtimeId, cmd, args),
    confirm: confirmModal,
    shutdown: () => window.api.remote.shutdownServer(runtimeId),
    disconnect: (onRefused) => disconnectServer(runtimeId, onRefused),
    again: (checks) => loop.current?.again({ rows: true, checks }) ?? Promise.resolve(),
    network: () => askNetwork.current(),
    fail: (line) => void toast.error(line),
    busy: () => busyNow.current,
    setBusy: (b) => {
      busyNow.current = b
      setBusy(b)
    },
    setNotice,
    notePing: (ping) => noteServerPing(runtimeId, ping),
    onChanged: p.onChanged,
    inFlight: {
      has: (key) => inFlight.current.has(key),
      add: (key) => {
        inFlight.current.add(key)
        setStopping(new Set(inFlight.current))
      },
      delete: (key) => {
        inFlight.current.delete(key)
        setStopping(new Set(inFlight.current))
      }
    },
    listed: (key) => latest.current.phase === 'ready' && (latest.current.overview.rows ?? []).some((r) => `${r.kind}:${r.id}` === key),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    changing: (o, installed, lost) => noteChange(changeOf(o, installed, Date.now(), lost))
  })
  // While it changes the status is asked sooner than a failed read's pace, so the screen follows the new version's start
  useEffect(() => {
    if (change === null) return
    const timer = setInterval(() => void loop.current?.again({ rows: true, checks: true }), CHANGE_LOOK_MS)
    return () => clearInterval(timer)
  }, [change])
  const overview = state.phase === 'ready' ? state.overview : null
  const saveLimit = (): void => {
    if (limitEdit === null) return
    const value = limitValue(limitEdit.key, limitEdit.text)
    if (value === null) return setLimitEdit({ ...limitEdit, invalid: true })
    void actions.setLimit(limitEdit.key, value).then((saved) => {
      if (saved) setLimitEdit(null)
    })
  }

  return (
    <RemoteNowView
      runtime={p.runtime}
      state={state}
      previews={p.previews}
      busy={busy}
      stopping={stopping}
      notice={notice}
      limitEdit={limitEdit}
      onLimitChange={(key) => overview?.limits && setLimitEdit({ key, text: String(overview.limits[key]), invalid: false })}
      onLimitText={(text) => setLimitEdit((e) => (e === null ? e : { ...e, text, invalid: e.invalid && limitValue(e.key, text) === null }))}
      onLimitSave={saveLimit}
      onLimitCancel={() => setLimitEdit(null)}
      changing={change !== null}
      network={network?.of === runtimeId ? network.checks : null}
      onDiagnostics={p.onDiagnostics}
      onUpdate={(when) => overview && void actions.update(when, overview)}
      onRowStop={(row) => void actions.rowStop(row)}
      onClosePreview={p.onClosePreview}
      onRecheck={() => void actions.recheck()}
      onDisconnect={() => void actions.disconnect()}
      onStopAll={() => overview && void actions.stopAll(overview)}
      onTurnOff={() => overview && void actions.turnOff(overview)}
    />
  )
}
