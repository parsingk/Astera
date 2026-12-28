// A server project's Git view (remote workspace screens design §2.7; server Git writes, design Part 2). On a full-control
// pairing whose Runtime serves `git-*` it is the local panel's daily loop: Fetch, Pull and Push, the changes split into
// staged and unstaged with their buttons, and the commit box; history, branches and merges stay in the server terminal,
// which its note links. On a read-only pairing it lists and opens diffs only. A Runtime without `remote.git-write` keeps
// the read-only list it had, saying an update brings commits.
import { useEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Download, RefreshCw, X } from 'lucide-react'
import type { ChangedFile } from '../../../../core/git/changedFile'
import type { GitAmendInfo, GitStatusEntry, GitWriteReply } from '../../../../core/git/panelTypes'
import type { MessageKey } from '../../../../core/i18n'
import type { ServerGitStatus } from '../../../../core/remote/serverGit'
import { useI18n } from '../../i18n/I18nProvider'
import { confirmModal } from '../../lib/confirm'
import { workingLists } from '../../lib/gitPanelModel'
import { commitBlock, credentialRemote, networkButtons, operationBand, writeFailureKind } from '../../lib/serverGitModel'
import { isDiskFull } from '../../lib/serverFailure'
import type { ServerAnswer, ServerChanges, ServerFailure, ServerSource } from '../../lib/serverSource'
import { subscribeWatch, watchKeyOf } from '../../lib/serverWatch'
import type { RemoteRoot } from '../../lib/workspaceRoot'
import { CommitBox } from './CommitBox'
import { splitPath } from './fileRow'
import { WorkingChanges } from './WorkingChanges'
import { coalesce } from '../../lib/coalesce'

const LETTER: Record<ChangedFile['status'], string> = { added: 'A', modified: 'M', deleted: 'D', renamed: 'R' }
const LETTER_CLASS: Record<ChangedFile['status'], string> = { added: 'git-new', modified: 'git-modified', deleted: 'git-deleted', renamed: 'git-modified' }

type Action = 'stage' | 'unstage' | 'discard' | 'commit' | 'fetch' | 'pull' | 'push'
const ACTION_LABEL: Record<Action, MessageKey> = {
  stage: 'git.file.stage',
  unstage: 'git.file.unstage',
  discard: 'git.file.discard',
  commit: 'git.commit.button',
  fetch: 'serverGit.fetch',
  pull: 'serverGit.pull',
  push: 'serverGit.push'
}
const NETWORK: ReadonlySet<Action> = new Set(['fetch', 'pull', 'push'])

/** A failed write as the view shows it: no credentials for a remote, no Git identity, a file too large to keep a copy
 *  of, a full disk on the remote, or anything else with git's (or the link's) words. `action` is the label of what was
 *  pressed. */
export type ServerGitFailureShown = { kind: 'credential' | 'identity' | 'tooLarge' | 'diskFull' | 'other'; action: MessageKey; remote: string; output: string; path?: string }

/** A refusal the Host answers for a write the view's buttons had not ruled out yet (the status it drew was older). */
const REFUSED: Partial<Record<string, MessageKey>> = {
  STAGED_OUTSIDE_FOLDER: 'serverGit.commit.outside',
  PULL_OUTSIDE_FOLDER: 'serverGit.off.pullSubfolder',
  DETACHED_HEAD: 'serverGit.off.detached',
  OPERATION_IN_PROGRESS: 'serverGit.fail.operation',
  DISCARD_OUTSIDE_FOLDER: 'serverGit.discard.outside',
  PATH_REFUSED: 'serverGit.fail.path',
  GIT_FAILED: 'serverGit.fail.git',
  RUNTIME_OUTCOME_UNKNOWN: 'serverGit.fail.unknown',
  NOT_A_REPOSITORY: 'workspace.server.git.notRepo',
  RUNTIME_PERMISSION_DENIED: 'serverGit.readOnly'
}

/** What a write's answer shows: nothing when it went, or stopped on conflicts (the band and the conflict list say that);
 *  git's answer by kind; or the link's state, the view's own copy for a refusal, or the Host's words. */
export function serverGitFailure(
  action: Action,
  a: ServerAnswer<GitWriteReply>,
  status: ServerGitStatus | null,
  t: (key: MessageKey, params?: Record<string, string | number>) => string
): ServerGitFailureShown | null {
  const label = ACTION_LABEL[action]
  if (!a.ok) {
    const f: ServerFailure = a.failure
    if (f.code === 'TOO_LARGE') return { kind: 'tooLarge', action: label, remote: '', output: '', path: f.path ?? '' }
    // The remote's own refusal of a write its disk had no room for (a discard keeps a copy first): the one sentence
    if (isDiskFull(f)) return { kind: 'diskFull', action: label, remote: '', output: '' }
    const refused = f.code === 'NO_UPSTREAM' ? (action === 'push' ? 'serverGit.off.pushNoUpstream' : 'serverGit.off.pullNoUpstream') : REFUSED[f.code]
    const output = f.offline ? t('workspace.server.picker.offline') : refused !== undefined ? t(refused) : f.message || f.code
    return { kind: 'other', action: label, remote: '', output }
  }
  if (a.value.ok || a.value.reason === 'conflicts') return null
  const kind = writeFailureKind(a.value)
  if (kind === 'disk-full') return { kind: 'diskFull', action: label, remote: '', output: a.value.output }
  // Only a network write reaches a remote: a credential line from anything else reads as git's own words
  if (kind === 'credential' && NETWORK.has(action) && status !== null)
    return { kind, action: label, remote: credentialRemote(status, action as 'fetch' | 'pull' | 'push', a.value.output), output: a.value.output }
  return { kind: kind === 'credential' ? 'other' : kind, action: label, remote: '', output: a.value.output }
}

/** Marks where the terminal link goes in a sentence; JSON leaves it as it is, so the tests' `t` keeps it too. */
const MARK = '\uE000'

export function ServerGitPanel(p: {
  root: RemoteRoot
  source: ServerSource
  /** Moved after the person's own save to a server file: read again. */
  refreshKey: number
  /** write: a full-control pairing whose Runtime serves git-*; read: a read-only pairing; old: a Runtime without them,
   *  old-read: that on a read-only pairing, which updating the server would not let commit. */
  mode: 'write' | 'read' | 'old' | 'old-read'
  /** A change against the last commit (the old view's rows). */
  onOpenDiff(file: ChangedFile): void
  /** A change's staged or unstaged side. */
  onOpenGitDiff(path: string, side: 'staged' | 'working'): void
  /** Opens or shows the project's server terminal; null where none can open (the links are not drawn). */
  onOpenTerminal: (() => void) | null
  /** The first answers drawn before asking (the markup tests'). */
  initial?: ServerAnswer<ServerChanges>
  initialStatus?: ServerAnswer<{ status: ServerGitStatus }>
}): React.JSX.Element {
  return p.mode === 'old' || p.mode === 'old-read' ? <ServerChangesView {...p} readOnly={p.mode === 'old-read'} /> : <ServerGitView {...p} mode={p.mode} />
}

/** The header every form shares: the project, its server, the branch with its short head, and the refresh button. */
function Head({ root, branch, head, busy, onRefresh }: { root: RemoteRoot; branch: string | null; head: string | null; busy: boolean; onRefresh: () => void }): React.JSX.Element {
  const { t } = useI18n()
  return (
    <header className="server-git-head">
      <span className="server-git-repo" title={root.path}>
        {root.projectName}
      </span>
      <span className="server-chip">{root.runtimeName}</span>
      {(branch !== null || head !== null) && (
        <span className="server-git-branch">
          {branch ?? ''}
          {head && <span className="server-git-sha">{head.slice(0, 7)}</span>}
        </span>
      )}
      <button className="icon-btn" aria-label={t('explorer.refresh')} title={t('explorer.refresh')} onClick={onRefresh}>
        <RefreshCw size={14} className={busy ? 'fx-refreshing' : undefined} />
      </button>
    </header>
  )
}

/** Reads again on mount and root change (unless a first answer was given), on `refreshKey`, on window focus and, when
 *  given, when the project's server watch hears a change. The newest read wins; `read` is the refresh button's. */
function useReads<T>(
  root: RemoteRoot,
  ask: () => Promise<T>,
  first: T | undefined,
  refreshKey: number,
  watch: boolean
): { answer: T | null; busy: boolean; read: () => Promise<void> } {
  const [answer, setAnswer] = useState<T | null>(first ?? null)
  const [busy, setBusy] = useState(false)
  const rootKey = `${root.runtimeId}:${root.projectId}`
  const seq = useRef(0)
  /** One read; an answer for a project the view has left is dropped. */
  const once = async (): Promise<void> => {
    const n = ++seq.current
    setBusy(true)
    const a = await ask()
    if (seq.current !== n) return
    setAnswer(a)
    setBusy(false)
  }
  const onceRef = useRef(once)
  onceRef.current = once
  // One read at a time: a watch answer, a focus or a write that ends while one runs asks for one more after it
  const reader = useRef(coalesce(() => onceRef.current())).current
  const read = (): Promise<void> => reader()
  useEffect(() => {
    if (first !== undefined) return
    setAnswer(null)
    void reader(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rootKey])
  useEffect(() => {
    if (refreshKey > 0) void reader()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey])
  useEffect(() => {
    const onFocus = (): void => void reader()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => {
    if (!watch) return
    // A commit typed in the server terminal shows on the next change the watch hears, or on focus (no polling)
    return subscribeWatch(watchKeyOf(root), () => void reader())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rootKey, watch])
  return { answer, busy, read }
}

/** A Runtime without git-*: the changes against the last commit, each opening its diff, and nothing that writes. */
function ServerChangesView({
  root,
  source,
  refreshKey,
  onOpenDiff,
  initial,
  readOnly
}: {
  root: RemoteRoot
  source: ServerSource
  refreshKey: number
  onOpenDiff(file: ChangedFile): void
  initial?: ServerAnswer<ServerChanges>
  readOnly: boolean
}): React.JSX.Element {
  const { t } = useI18n()
  const { answer, busy, read } = useReads(root, () => source.changes(), initial, refreshKey, false)
  const git = answer?.ok ? answer.value.git : null
  const why =
    answer === null
      ? null
      : !answer.ok
        ? answer.failure.offline
          ? t('workspace.server.picker.offline')
          : answer.failure.message || answer.failure.code
        : answer.value.git === null
          ? answer.value.reason === 'not-a-repository'
            ? t('workspace.server.git.notRepo')
            : t('workspace.server.git.failed')
          : null
  return (
    <div className="server-git">
      <Head root={root} branch={git?.branch ?? null} head={git?.head ?? null} busy={busy} onRefresh={() => void read()} />
      <p className="server-git-note">{t('workspace.server.git.note')}</p>
      <p className="server-git-note">{t(readOnly ? 'serverGit.readOnly' : 'serverGit.update')}</p>
      {why !== null && <div className="fx-note" role="status">{why}</div>}
      {git && (
        <ul className="server-git-files">
          {git.files.map((f) => {
            const { name, dir } = splitPath(f.path)
            return (
              <li key={f.id} className="server-git-file" title={f.oldPath ? `${f.oldPath} → ${f.path}` : f.path} onClick={() => onOpenDiff(f)}>
                <span className="server-git-name">{name}</span>
                {/* Drawn when empty too: it is the cell that pushes the counts and the letter to the right */}
                <span className="server-git-dir">{dir}</span>
                {f.additions !== undefined && <span className="server-git-add">+{f.additions}</span>}
                {f.deletions !== undefined && <span className="server-git-del">−{f.deletions}</span>}
                <span className={`fx-git-mark ${LETTER_CLASS[f.status]}`}>{LETTER[f.status]}</span>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

/** The link that opens the server terminal, or nothing where none can open. */
function TerminalLink({ label, onOpenTerminal }: { label: MessageKey; onOpenTerminal: (() => void) | null }): React.JSX.Element | null {
  const { t } = useI18n()
  if (onOpenTerminal === null) return null
  return (
    <button type="button" className="server-git-link" onClick={onOpenTerminal}>
      {t(label)}
    </button>
  )
}

/** A failed write: what went wrong in one line, git's words, and where to go next. */
export function ServerGitFailure({
  failure,
  serverName,
  onOpenTerminal,
  onDismiss
}: {
  failure: ServerGitFailureShown
  serverName: string
  onOpenTerminal: (() => void) | null
  onDismiss: () => void
}): React.JSX.Element {
  const { t } = useI18n()
  const action = t(failure.action)
  const line =
    failure.kind === 'credential'
      ? t('serverGit.fail.credential', { server: serverName, remote: failure.remote, action })
      : failure.kind === 'identity'
        ? t('serverGit.fail.identity')
        : failure.kind === 'tooLarge'
          ? failure.path
            ? t('serverGit.discard.tooLarge', { file: failure.path })
            : t('serverGit.discard.tooLargeAll')
          : failure.kind === 'diskFull'
            ? t('remote.diskFull')
            : t('serverGit.fail.other', { action })
  const output = failure.output.trim()
  return (
    <div className="git-write-error server-git-fail" role="alert">
      <div className="server-git-fail-line">
        <p className="git-write-error-text">{line}</p>
        <button type="button" className="icon-btn" aria-label={t('common.close')} title={t('common.close')} onClick={onDismiss}>
          <X size={13} />
        </button>
      </div>
      {output !== '' && <pre className="git-write-error-out">{output}</pre>}
      {failure.kind === 'credential' ? (
        <>
          <TerminalLink label="serverGit.fail.login" onOpenTerminal={onOpenTerminal} />
          <p className="server-git-fail-note">{t('serverGit.fail.notSent')}</p>
        </>
      ) : (
        <TerminalLink label="serverGit.terminal" onOpenTerminal={onOpenTerminal} />
      )}
    </div>
  )
}

const PULL_OFF: Record<NonNullable<ReturnType<typeof networkButtons>['pull']>, MessageKey> = {
  subfolder: 'serverGit.off.pullSubfolder',
  detached: 'serverGit.off.detached',
  noUpstream: 'serverGit.off.pullNoUpstream'
}
const PUSH_OFF: Record<NonNullable<ReturnType<typeof networkButtons>['push']>, MessageKey> = {
  detached: 'serverGit.off.detached',
  noUpstream: 'serverGit.off.pushNoUpstream'
}
const COMMIT_OFF: Record<NonNullable<ReturnType<typeof commitBlock>>, MessageKey> = {
  conflicts: 'serverGit.commit.conflicts',
  outside: 'serverGit.commit.outside',
  rebase: 'serverGit.op.rebase',
  cherryPick: 'serverGit.op.cherryPick',
  revert: 'serverGit.op.revert'
}
/** The view on a pairing whose Runtime serves git-*: everything on `write`, the lists and diffs only on `read`. */
function ServerGitView({
  root,
  source,
  refreshKey,
  mode,
  onOpenGitDiff,
  onOpenTerminal,
  initialStatus
}: {
  root: RemoteRoot
  source: ServerSource
  refreshKey: number
  mode: 'write' | 'read'
  onOpenGitDiff(path: string, side: 'staged' | 'working'): void
  onOpenTerminal: (() => void) | null
  initialStatus?: ServerAnswer<{ status: ServerGitStatus }>
}): React.JSX.Element {
  const { t } = useI18n()
  const { answer, busy, read } = useReads(root, () => source.gitStatus(), initialStatus, refreshKey, true)
  const status = answer?.ok ? answer.value.status : null
  const [writing, setWriting] = useState<Action | null>(null)
  const writingRef = useRef<Action | null>(null)
  const [failure, setFailure] = useState<ServerGitFailureShown | null>(null)
  const rootKey = `${root.runtimeId}:${root.projectId}`
  const current = useRef(rootKey)
  current.current = rootKey
  useEffect(() => {
    writingRef.current = null
    setWriting(null)
    setFailure(null)
  }, [rootKey])

  const statusRef = useRef(status)
  statusRef.current = status
  const failureOf = (action: Action, a: ServerAnswer<GitWriteReply>): ServerGitFailureShown | null => serverGitFailure(action, a, statusRef.current, t)
  /** One write at a time; each reads the status again whatever it answered (design §12, as the local panel). */
  const run = async (action: Action, call: () => Promise<ServerAnswer<GitWriteReply>>): Promise<void> => {
    if (writingRef.current !== null) return
    const asked = rootKey
    writingRef.current = action
    setWriting(action)
    setFailure(null)
    const a = await call().catch((e: unknown): ServerAnswer<GitWriteReply> => ({
      ok: false,
      failure: { status: 0, code: 'FAILED', message: e instanceof Error ? e.message : String(e), offline: false }
    }))
    if (current.current !== asked) return
    writingRef.current = null
    setWriting(null)
    setFailure(failureOf(action, a))
    void read()
  }
  const discard = async (entries: GitStatusEntry[]): Promise<void> => {
    if (entries.length === 0) return
    const ok = await confirmModal({
      title: entries.length === 1 ? t('serverGit.discard.title', { file: splitPath(entries[0].path).name }) : t('serverGit.discard.titleMany', { count: entries.length }),
      body: t('serverGit.discard.body'),
      // Several files are named, and then Cancel has focus
      ...(entries.length > 1 ? { code: entries.map((e) => e.path).join('\n') } : {}),
      confirmLabel: t('serverGit.discard.confirm')
    })
    if (ok) await run('discard', () => source.gitDiscard(entries.map((e) => e.path)))
  }
  /** The commit box's commit, run as one of the view's writes. A refusal or a lost link comes back as git's words, so
   *  the box hands it to onFailed like any failed commit. */
  const commit = async (req: { message: string; amend: boolean }): Promise<GitWriteReply> => {
    if (writingRef.current !== null) return { ok: false, reason: 'failed', output: '' }
    const asked = rootKey
    writingRef.current = 'commit'
    setWriting('commit')
    setFailure(null)
    const a = await source.gitCommit(req)
    if (current.current === asked) {
      writingRef.current = null
      setWriting(null)
    }
    if (a.ok) return a.value
    return { ok: false, reason: 'failed', output: failureOf('commit', a)?.output ?? '' }
  }
  const amendInfo = async (): Promise<GitAmendInfo | null> => {
    const a = await source.gitAmendInfo()
    return a.ok ? a.value.info : null
  }

  const why =
    answer === null || answer.ok
      ? null
      : answer.failure.offline
        ? t('workspace.server.picker.offline')
        : answer.failure.code === 'NOT_A_REPOSITORY'
          ? t('workspace.server.git.notRepo')
          : answer.failure.message || answer.failure.code
  const write = mode === 'write'
  const off = writing !== null
  const net = status ? networkButtons(status) : null
  const band = status ? operationBand(status) : null
  const blocked = status ? commitBlock(status) : null
  const [noteBefore, noteAfter = ''] = t('serverGit.note', { terminal: MARK }).split(MARK)
  return (
    <div className="server-git">
      <Head root={root} branch={status?.branch ?? null} head={status?.head ?? null} busy={busy} onRefresh={() => void read()} />
      {write && status && net && (
        <div className="git-toolbar server-git-actions">
          <button type="button" className="git-tool" disabled={off} onClick={() => void run('fetch', () => source.gitFetch())}>
            <Download size={13} className={writing === 'fetch' ? 'fx-refreshing' : undefined} />
            {t('serverGit.fetch')}
          </button>
          <button
            type="button"
            className="git-tool"
            disabled={off || net.pull !== null}
            title={net.pull !== null ? t(PULL_OFF[net.pull]) : undefined}
            onClick={() => void run('pull', () => source.gitPull())}
          >
            <ArrowDown size={13} className={writing === 'pull' ? 'fx-refreshing' : undefined} />
            {t('serverGit.pull')}
            {net.behind !== null && <span className="git-tool-count">↓{net.behind}</span>}
          </button>
          <button
            type="button"
            className="git-tool"
            disabled={off || net.push !== null}
            title={net.push !== null ? t(PUSH_OFF[net.push]) : undefined}
            onClick={() => void run('push', () => source.gitPush())}
          >
            <ArrowUp size={13} className={writing === 'push' ? 'fx-refreshing' : undefined} />
            {t('serverGit.push')}
            {net.ahead !== null && <span className="git-tool-count">↑{net.ahead}</span>}
          </button>
        </div>
      )}
      {failure && <ServerGitFailure failure={failure} serverName={root.runtimeName} onOpenTerminal={onOpenTerminal} onDismiss={() => setFailure(null)} />}
      {band && (
        <div className="server-git-band" role="status">
          <span>
            {band.kind === 'merge'
              ? t('serverGit.op.merge', { count: band.conflicts })
              : band.kind === 'mergeReady'
                ? t('serverGit.op.mergeReady')
                : t(`serverGit.op.${band.kind}` as MessageKey)}
          </span>
          {band.kind !== 'mergeReady' && <TerminalLink label="serverGit.terminal" onOpenTerminal={onOpenTerminal} />}
        </div>
      )}
      {why !== null && <div className="fx-note" role="status">{why}</div>}
      {status && (
        <WorkingChanges
          status={status}
          writing={off}
          readOnly={!write}
          onOpen={(e, side) => onOpenGitDiff(e.path, side)}
          onStage={(paths) => void run('stage', () => source.gitStage(paths))}
          onUnstage={(paths) => void run('unstage', () => source.gitUnstage(paths))}
          onDiscard={(entries) => void discard(entries)}
          footer={
            write ? (
              <CommitBox
                root={`server:${root.runtimeId}:${root.projectId}`}
                staged={workingLists(status).staged.length}
                headless={status.head === null}
                running={off}
                focusAsk={0}
                pushAfter={null}
                onWritten={() => void read()}
                commit={commit}
                amendInfo={amendInfo}
                blocked={blocked !== null ? t(COMMIT_OFF[blocked]) : null}
                merging={band?.kind === 'mergeReady'}
                onFailed={(reply) => setFailure(failureOf('commit', { ok: true, value: reply }))}
              />
            ) : undefined
          }
        />
      )}
      {write ? (
        <p className="server-git-note">
          {noteBefore}
          {onOpenTerminal !== null ? <TerminalLink label="serverGit.terminal" onOpenTerminal={onOpenTerminal} /> : t('serverGit.terminal')}
          {noteAfter}
        </p>
      ) : (
        <p className="server-git-note">{t('serverGit.readOnly')}</p>
      )}
    </div>
  )
}
