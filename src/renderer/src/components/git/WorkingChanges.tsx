// The Git panel's right column for the uncommitted row (git panel design §7): the conflicts first (a stop lands here),
// then the staged files and the files not staged, each opening its diff tab against the index or the work tree. An unstaged row stages or discards,
// a staged row unstages; Ctrl and Shift pick several rows of one list, and a picked row's button acts on all of them.
// A conflicted row (§9) takes the person's side, the other side, opens in the editor, or is marked resolved as it is.
// Read only (a server project on a read-only pairing, server Git writes): the rows open their diffs and nothing else.
import { useEffect, useState } from 'react'
import { Check, ChevronsLeft, ChevronsRight, FilePen, Minus, Plus, Undo2 } from 'lucide-react'
import type { GitFileState, GitStatusEntry, GitStatusSummary } from '../../../../core/git/panelTypes'
import type { MessageKey } from '../../../../core/i18n'
import { unstagePaths, workingLists } from '../../lib/gitPanelModel'
import { emptyPick, pickIn, type PickState } from '../../lib/gitPick'
import { useI18n } from '../../i18n/I18nProvider'
import { FileRow, moreFiles, type FileLetter } from './fileRow'

const LETTER: Record<GitFileState, FileLetter> = {
  modified: 'M',
  added: 'A',
  deleted: 'D',
  renamed: 'R',
  copied: 'C',
  typechange: 'T',
  untracked: '?',
  conflicted: 'U'
}

/** What a row of a list with buttons needs: its list and picks, and the buttons after it. */
type Pickable = { list: GitStatusEntry[]; pick: PickState<string>; setPick: React.Dispatch<React.SetStateAction<PickState<string>>>; actions: React.ReactNode }

export function WorkingChanges({
  status,
  writing,
  readOnly = false,
  onOpen,
  onStage,
  onUnstage,
  onDiscard,
  onPicked,
  onResolve,
  onEdit,
  canEdit,
  footer,
  onFileMenu
}: {
  status: GitStatusSummary
  /** A write runs: every button is off. */
  writing: boolean
  /** No button at all: the rows only open their diffs. */
  readOnly?: boolean
  onOpen: (e: GitStatusEntry, side: 'staged' | 'working') => void
  onStage: (paths: string[] | 'all') => void
  onUnstage: (paths: string[] | 'all') => void
  onDiscard: (entries: GitStatusEntry[]) => void
  /** The unstaged list's picks, which the toolbar's 버리기 starts checked. */
  onPicked?: (paths: ReadonlySet<string>) => void
  /** Without it, conflicted rows have no buttons. mine and other: the person's side and the other, as GitPanel maps them
   *  onto git's; done: the file as it is. */
  onResolve?: (e: GitStatusEntry, how: 'mine' | 'other' | 'done') => void
  /** 편집기로 열기, on a row whose path canEdit allows. */
  onEdit?: (e: GitStatusEntry) => void
  canEdit?: (path: string) => boolean
  footer?: React.ReactNode
  /** A right click on a file, at the pointer, with the list it is in (design §10). */
  onFileMenu?: (e: GitStatusEntry, side: 'staged' | 'working', x: number, y: number) => void
}): React.JSX.Element {
  const { t } = useI18n()
  const { staged, unstaged, conflicted } = workingLists(status)
  const [stagedPick, setStagedPick] = useState<PickState<string>>(emptyPick)
  const [unstagedPick, setUnstagedPick] = useState<PickState<string>>(emptyPick)
  // A pick of a file no longer in its list (staged, committed, discarded) counts for nothing
  const live = (p: PickState<string>, list: GitStatusEntry[]): GitStatusEntry[] => list.filter((e) => p.picked.has(e.path))
  const stagedLive = live(stagedPick, staged)
  const unstagedLive = live(unstagedPick, unstaged)
  const unstagedKey = unstagedLive.map((e) => e.path).join('\n')
  useEffect(() => onPicked?.(new Set(unstagedKey === '' ? [] : unstagedKey.split('\n'))), [unstagedKey, onPicked])
  useEffect(() => () => onPicked?.(new Set()), [onPicked])

  /** A picked row's button acts on the list's picks, another row's on that row alone. */
  const targets = (picks: GitStatusEntry[], e: GitStatusEntry): GitStatusEntry[] => (picks.includes(e) ? picks : [e])
  const act = (label: MessageKey, icon: React.ReactNode, run: () => void): React.ReactNode => (
    <button key={label} type="button" className="git-act" title={t(label)} aria-label={t(label)} disabled={writing} onClick={run}>
      {icon}
    </button>
  )
  const row = (e: GitStatusEntry, side: 'staged' | 'working', state: GitFileState, p?: Pickable) => (
    <FileRow
      key={`${side}:${e.path}`}
      letter={LETTER[state]}
      path={e.path}
      oldPath={e.oldPath}
      onOpen={() => onOpen(e, side)}
      onMenu={onFileMenu ? (x, y) => onFileMenu(e, side, x, y) : undefined}
      {...(p && !readOnly
        ? {
            picked: p.pick.picked.has(e.path),
            onPick: (mode: 'toggle' | 'range') => p.setPick((cur) => pickIn(cur, p.list.map((x) => x.path), e.path, mode)),
            actions: <span className="git-file-actions">{p.actions}</span>
          }
        : {})}
    />
  )
  const head = (key: MessageKey, count: number, all?: { label: MessageKey; run: () => void }) => (
    <div className="git-files-head">
      <span>{t(key, { count })}</span>
      {all && !readOnly && (
        <>
          <span className="git-spacer" />
          <button type="button" className="git-act git-act-text" disabled={writing} onClick={all.run}>
            {t(all.label)}
          </button>
        </>
      )}
    </div>
  )

  return (
    <div className="git-details">
      <div className="git-files">
        {status.entries.length === 0 && <p className="git-note">{t('git.working.none')}</p>}
        {conflicted.length > 0 && (
          <section className="git-working-group">
            {head('git.working.conflicted', conflicted.length)}
            {conflicted.map((e) =>
              onResolve ? (
                <FileRow
                  key={`conflict:${e.path}`}
                  letter="U"
                  path={e.path}
                  oldPath={e.oldPath}
                  onOpen={() => onOpen(e, 'working')}
                  onMenu={onFileMenu ? (x, y) => onFileMenu(e, 'working', x, y) : undefined}
                  actions={
                    <span className="git-file-actions">
                      {act('git.conflict.mine', <ChevronsLeft size={13} />, () => onResolve(e, 'mine'))}
                      {act('git.conflict.other', <ChevronsRight size={13} />, () => onResolve(e, 'other'))}
                      {onEdit && canEdit?.(e.path) === true && act('git.conflict.edit', <FilePen size={13} />, () => onEdit(e))}
                      {act('git.conflict.done', <Check size={13} />, () => onResolve(e, 'done'))}
                    </span>
                  }
                />
              ) : (
                row(e, 'working', 'conflicted')
              )
            )}
          </section>
        )}
        {staged.length > 0 && (
          <section className="git-working-group">
            {head('git.working.staged', staged.length, { label: 'git.working.unstageAll', run: () => onUnstage('all') })}
            {staged.map((e) =>
              row(e, 'staged', e.index ?? 'modified', {
                list: staged,
                pick: stagedPick,
                setPick: setStagedPick,
                actions: act('git.file.unstage', <Minus size={13} />, () => {
                  const picks = targets(stagedLive, e)
                  if (picks === stagedLive) setStagedPick(emptyPick())
                  onUnstage(picks.flatMap(unstagePaths))
                })
              })
            )}
          </section>
        )}
        {unstaged.length > 0 && (
          <section className="git-working-group">
            {head('git.working.unstaged', unstaged.length, { label: 'git.working.stageAll', run: () => onStage('all') })}
            {unstaged.map((e) =>
              row(e, 'working', e.worktree ?? 'modified', {
                list: unstaged,
                pick: unstagedPick,
                setPick: setUnstagedPick,
                actions: [
                  act('git.file.stage', <Plus size={13} />, () => {
                    const picks = targets(unstagedLive, e)
                    if (picks === unstagedLive) setUnstagedPick(emptyPick())
                    onStage(picks.map((x) => x.path))
                  }),
                  act('git.file.discard', <Undo2 size={13} />, () => onDiscard(targets(unstagedLive, e)))
                ]
              })
            )}
          </section>
        )}
        {status.total > status.entries.length && <p className="git-note">{moreFiles(status.total - status.entries.length, t)}</p>}
      </div>
      <div className="git-hint">{t('git.details.hint')}</div>
      {footer}
    </div>
  )
}
