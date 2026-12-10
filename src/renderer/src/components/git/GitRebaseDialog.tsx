// The interactive rebase dialog (git panel design §10, board G5d 1): the current branch's commits above the chosen one,
// oldest first, each with an action picked from the app's menu (그대로, 메시지 고치기, 앞 커밋에 합치기, 메시지 버리고
// 합치기, 빼기). Rows move by dragging their grip, by their arrows, or by Alt+↑ / Alt+↓. A reword is edited in place,
// the whole message. A warning names the pushed commits the rebase rewrites; a range git cannot rebase here (merge
// commits, too many, not this branch's) is said instead of the list. The agent sessions in the folder are named above
// the buttons, and 리베이스 시작 is the one question (§11.2).
import { useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronUp, GripVertical } from 'lucide-react'
import type { GitRebaseAction, GitRebasePlan, GitRebaseRequest } from '../../../../core/git/panelTypes'
import type { MessageKey } from '../../../../core/i18n'
import type { GitAgent } from '../../lib/gitAgents'
import { discardFooter } from '../../lib/gitAgents'
import { backdropProps } from '../../lib/backdrop'
import { useDialogFocus } from '../../lib/dialogFocus'
import { canFold, changedPushed, initialRows, mergeRows, moveRow, rebaseSteps, type RebaseRefusal, type RebaseRow } from '../../lib/gitRebaseRows'
import { useI18n } from '../../i18n/I18nProvider'
import { ContextMenu, type MenuItem } from '../ContextMenu'

const ACTIONS: readonly GitRebaseAction[] = ['pick', 'reword', 'squash', 'fixup', 'drop']
/** The most lines a reword box shows before it scrolls. */
const EDIT_MAX_ROWS = 6
const REFUSAL: Partial<Record<RebaseRefusal, MessageKey>> = {
  emptyMessage: 'git.irebase.emptyMessage',
  orphanFold: 'git.irebase.orphanFold',
  allDropped: 'git.irebase.allDropped'
}

type Read = { kind: 'loading' } | { kind: 'failed' } | { kind: 'plan'; plan: GitRebasePlan }

/** The rows: grip, action, short hash, the message (its first line, or the whole of it in a box while reworded) and the
 *  arrows. onActionMenu opens the action menu under the button. */
export function RebaseList({
  rows,
  onActionMenu,
  onMove,
  onMessage
}: {
  rows: RebaseRow[]
  onActionMenu: (i: number, anchor: HTMLElement) => void
  onMove: (from: number, to: number) => void
  onMessage: (i: number, text: string) => void
}): React.JSX.Element {
  const { t } = useI18n()
  const [from, setFrom] = useState<number | null>(null)
  const [over, setOver] = useState<number | null>(null)
  const end = (): void => {
    setFrom(null)
    setOver(null)
  }
  return (
    <div className="git-rebase-list">
      {rows.map((r, i) => (
        <div
          key={r.hash}
          className={'git-rebase-row' + (r.action === 'drop' ? ' drop' : '') + (over === i && from !== null && from !== i ? ' over' : '')}
          data-hash={r.hash}
          onDragOver={(e) => {
            if (from === null) return
            e.preventDefault()
            setOver(i)
          }}
          onDrop={(e) => {
            e.preventDefault()
            if (from !== null && from !== i) onMove(from, i)
            end()
          }}
          onKeyDown={(e) => {
            // The action menu open over the row takes its own arrow keys first
            if (e.defaultPrevented || !(e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown'))) return
            const to = e.key === 'ArrowUp' ? i - 1 : i + 1
            e.preventDefault()
            if (to >= 0 && to < rows.length) onMove(i, to)
          }}
        >
          <span
            className="git-rebase-grip"
            draggable
            aria-label={t('git.irebase.drag')}
            onDragStart={(e) => {
              setFrom(i)
              e.dataTransfer.effectAllowed = 'move'
              e.dataTransfer.setData('application/x-astera-rebase-row', String(i))
            }}
            onDragEnd={end}
          >
            <GripVertical size={14} />
          </span>
          <button type="button" className="git-rebase-action" onClick={(e) => onActionMenu(i, e.currentTarget)}>
            {t(`git.irebase.action.${r.action}`)}
            <ChevronDown size={12} />
          </button>
          <span className="git-rebase-hash">{r.hash.slice(0, 8)}</span>
          {r.action === 'reword' ? (
            <textarea
              className="git-rebase-edit"
              rows={Math.min(EDIT_MAX_ROWS, r.message.split('\n').length)}
              value={r.message}
              onChange={(e) => onMessage(i, e.target.value)}
            />
          ) : (
            <span className="git-rebase-msg" title={r.message}>
              {r.message.split('\n')[0]}
            </span>
          )}
          <span className="git-rebase-arrows">
            <button type="button" aria-label={t('git.irebase.up')} disabled={i === 0} onClick={() => onMove(i, i - 1)}>
              <ChevronUp size={12} />
            </button>
            <button type="button" aria-label={t('git.irebase.down')} disabled={i === rows.length - 1} onClick={() => onMove(i, i + 1)}>
              <ChevronDown size={12} />
            </button>
          </span>
        </div>
      ))}
    </div>
  )
}

export function GitRebaseDialog({
  root,
  base,
  agents,
  moved,
  busy,
  onSubmit,
  onCancel
}: {
  root: string
  /** The commit chosen in the history: the commits above it are rebased onto it. */
  base: string
  agents: GitAgent[]
  /** How many starts main refused as moved: each reads the commits again, keeping the person's rows that still apply. */
  moved: number
  /** The rebase is running: 리베이스 시작 waits. */
  busy: boolean
  onSubmit(req: GitRebaseRequest): void
  onCancel(): void
}): React.JSX.Element {
  const { t } = useI18n()
  const [read, setRead] = useState<Read>({ kind: 'loading' })
  const [rows, setRows] = useState<RebaseRow[]>([])
  const [menu, setMenu] = useState<{ x: number; y: number; hash: string } | null>(null)
  const box = useRef<HTMLDivElement>(null)
  useDialogFocus(box, true, { first: (d) => d.querySelector<HTMLElement>('.git-rebase-action'), onClose: onCancel })

  useEffect(() => {
    let live = true
    const asked = window.api.gitPanel.rebasePlan(root, { base }).catch(() => null)
    void asked.then((plan) => {
      if (!live) return
      setRead(plan ? { kind: 'plan', plan } : { kind: 'failed' })
      if (plan?.kind === 'ready') {
        setRows((prev) => (moved > 0 ? mergeRows(prev, plan.commits) : initialRows(plan.commits)))
        // The list mounts with the plan: the first action button takes the focus the dialog gave itself
        requestAnimationFrame(() => box.current?.querySelector<HTMLElement>('.git-rebase-action')?.focus())
      }
    })
    return () => {
      live = false
    }
  }, [root, base, moved])

  const plan = read.kind === 'plan' && read.plan.kind === 'ready' ? read.plan : null
  const check = plan !== null ? rebaseSteps(plan.commits, rows) : null
  const pushed = plan !== null ? changedPushed(plan.commits, rows) : 0
  const footer = discardFooter(agents, t)

  /** Rows moved by the arrows or the keys keep the focus on the moved row's action button. */
  const move = (from: number, to: number): void => {
    const hash = rows[from].hash
    setRows((rs) => moveRow(rs, from, to))
    requestAnimationFrame(() => box.current?.querySelector<HTMLElement>(`[data-hash="${hash}"] .git-rebase-action`)?.focus())
  }
  const setAction = (i: number, action: GitRebaseAction): void => {
    const hash = rows[i].hash
    setRows((rs) => rs.map((r, j) => (j === i ? { ...r, action } : r)))
    if (action === 'reword') requestAnimationFrame(() => box.current?.querySelector<HTMLTextAreaElement>(`[data-hash="${hash}"] .git-rebase-edit`)?.focus())
  }
  const menuItems = (i: number): MenuItem[] =>
    ACTIONS.map((a) => ({
      label: t(`git.irebase.action.${a}`),
      disabled: (a === 'squash' || a === 'fixup') && !canFold(rows, i),
      onSelect: () => setAction(i, a)
    }))

  /** The row the open menu is for, found by its commit: rows move, and a read after a move may drop it. */
  const menuAt = menu === null ? -1 : rows.findIndex((r) => r.hash === menu.hash)

  let note: string | null = null
  if (read.kind === 'loading') note = t('git.irebase.reading')
  else if (read.kind === 'failed') note = t('git.irebase.failed')
  else if (read.plan.kind === 'merges') note = t('git.irebase.merges')
  else if (read.plan.kind === 'tooMany') note = t('git.irebase.tooMany', { count: read.plan.count })
  else if (read.plan.kind === 'notAncestor') note = t('git.irebase.notAncestor')
  else if (read.plan.kind === 'detached') note = t('git.irebase.detached')
  else if (read.plan.kind === 'empty') note = t('git.irebase.empty')
  const refusal = check !== null && !check.ok ? REFUSAL[check.reason] : undefined

  return (
    <div className="modal-backdrop" {...backdropProps(onCancel)}>
      <div ref={box} className="modal git-rebase-dialog" role="dialog" aria-modal="true" tabIndex={-1} onClick={(e) => e.stopPropagation()}>
        <h2>{t('git.irebase.title')}</h2>
        {plan !== null ? (
          <>
            <p className="confirm-text confirm-body">{t('git.irebase.body', { branch: plan.branch, count: plan.commits.length, base: plan.base.slice(0, 8) })}</p>
            {moved > 0 && <p className="git-rebase-refusal">{t('git.irebase.moved')}</p>}
            <RebaseList
              rows={rows}
              onActionMenu={(i, anchor) => {
                const at = anchor.getBoundingClientRect()
                setMenu({ x: at.left, y: at.bottom + 2, hash: rows[i].hash })
              }}
              onMove={move}
              onMessage={(i, text) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, message: text } : r)))}
            />
            <p className="git-rebase-legend">{t('git.irebase.legend')}</p>
            {refusal !== undefined && <p className="git-rebase-refusal">{t(refusal)}</p>}
            {pushed > 0 && (
              <p className="git-rebase-warn">
                {plan.upstream !== null ? t('git.irebase.pushedUpstream', { upstream: plan.upstream, count: pushed }) : t('git.irebase.pushedRemote', { count: pushed })}
              </p>
            )}
          </>
        ) : (
          <p className="confirm-text confirm-body">{note}</p>
        )}
        {footer !== undefined && plan !== null && (
          <div className="git-dialog-agents">
            {footer.split('\n').map((line, i) => (
              <span key={i} className="modal-hint">
                {line}
              </span>
            ))}
          </div>
        )}
        <div className="row right">
          <button onClick={onCancel}>{t('common.cancel')}</button>
          <button className="primary" disabled={busy || check === null || !check.ok} onClick={() => check?.ok && plan && onSubmit({ base: plan.base, head: plan.head, branch: plan.branch, steps: check.steps })}>
            {t('git.irebase.start')}
          </button>
        </div>
      </div>
      {menu && menuAt >= 0 && <ContextMenu x={menu.x} y={menu.y} items={menuItems(menuAt)} onClose={() => setMenu(null)} />}
    </div>
  )
}
