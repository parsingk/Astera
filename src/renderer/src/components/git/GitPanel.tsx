// The Git tab's body (git panel design §2 to §5, board 1): the toolbar with the repository picker, then the sidebar, the
// history graph and the right column (the selected commit, or the uncommitted changes). The toolbar's 커밋 and 버리기
// and the uncommitted lists' buttons write (G2, design §7), one write at a time, and the status reads again after each.
// Pull, Push and Fetch reach the remotes, and branches and tags are made, checked out and deleted from the toolbar, the
// sidebar and the graph's rows (G3, design §8). Merge, rebase, cherry-pick, revert and reset start from the toolbar's
// 병합 and the menus; one that stops part way shows a bar to continue, skip or abort it, and its conflicted files get
// buttons in the uncommitted view (G4, design §9).
// The panel reports the repository it shows through `onRoot`; App watches it (one watcher for the panel and the status
// bar).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Archive, Download, GitBranch, GitCommitHorizontal, GitFork, GitMerge, History, RefreshCw, Tag, Undo2, Upload } from 'lucide-react'
import { GIT_LOG_MAX_COUNT, GIT_SEARCH_MAX, type GitBranchRow, type GitCheckoutRequest, type GitCommitDetail, type GitBlameTarget, type GitCommitRow, type GitCompare, type GitDiffTarget, type GitFileHistory, type GitOperation, type GitOperationKind, type GitPullRequest, type GitRefTarget, type GitResetMode, type GitSidebarRefs, type GitStash, type GitStashDetail, type GitStatusEntry, type GitStatusSummary, type GitSubmodule, type GitFlowConfig, type GitFlowFinish, type GitFlowKind, type GitWorkTree, type GitWriteFailure, type GitWriteKind, type GitWriteReply, type OpenedRepo } from '../../../../core/git/panelTypes'
import type { MessageKey } from '../../../../core/i18n'
import { stopOf } from '../../../../core/git/operation'
import { badRefName } from '../../../../core/git/refName'
import type { ProjectRepo } from '../../hooks/useProjectRepo'
import { appendPage, batchTouches, compareOf, dotsGraph, emptyHistory, initialTarget, nextRunning, runningIn, scopeForTip, stashAfterReload, stashOnlyUntracked, workingLists, type GitPanelAsk, type GitSelection, type HistoryState, type PanelTarget, type RunningWrites } from '../../lib/gitPanelModel'
import { thrownWrite } from '../../lib/gitWriteFailure'
import { askPastAgents, discardFooter, inFolder, type GitAgent } from '../../lib/gitAgents'
import { absPath, mergeTargetOf, targetLabel } from '../../lib/gitOperations'
import { defaultRemote, pullDefaults, pushAfterCommit, upstreamRemote } from '../../lib/gitRemoteModel'
import { flowMenu, rowMenu, sideMenu, type GitMenuEntry, type GitRowEntry, type GitSideItem } from '../../lib/gitMenus'
import { confirmModal, confirmModalWithChoices, confirmModalWithInput } from '../../lib/confirm'
import { onFileChanges } from '../../lib/fileChanges'
import { toast } from '../../lib/toast'
import { useI18n } from '../../i18n/I18nProvider'
import { ContextMenu, type MenuItem } from '../ContextMenu'
import { CommitBox } from './CommitBox'
import { GitAgentBar } from './GitAgentBar'
import { CommitDetails } from './CommitDetails'
import { CompareDetails } from './CompareDetails'
import { GitSearchBox } from './GitSearchBox'
import { splitPath } from './fileRow'
import { GitGraph } from './GitGraph'
import { GitOperationBar } from './GitOperationBar'
import { GitPicker, GitPickerMenu, sameRoot } from './GitPicker'
import { GitPullDialog } from './GitPullDialog'
import { GitPushDialog } from './GitPushDialog'
import { GitResetDialog, hardResetQuestion } from './GitResetDialog'
import { GitRebaseDialog } from './GitRebaseDialog'
import { GitStashDialog } from './GitStashDialog'
import { GitTagDialog } from './GitTagDialog'
import { GitRemoteDialog } from './GitRemoteDialog'
import { GitFlowFinishDialog, GitFlowSetupDialog, GitFlowStartDialog } from './GitFlowDialogs'
import { GitSidebar } from './GitSidebar'
import { GitWriteError } from './GitWriteError'
import { ResizableColumn } from './ResizableColumn'
import { StashDetails } from './StashDetails'
import { WorkingChanges } from './WorkingChanges'

const SCOPE_KEY = 'astera.git.scope'
const savedScope = (): 'all' | 'current' => {
  try {
    return localStorage.getItem(SCOPE_KEY) === 'current' ? 'current' : 'all'
  } catch {
    return 'all'
  }
}
const PRUNE_KEY = 'astera.git.fetchPrune'
const savedPrune = (): boolean => {
  try {
    return localStorage.getItem(PRUNE_KEY) === 'true'
  } catch {
    return false
  }
}
/** What the toolbar knows of the shown repository: the counts beside Pull and Push, and when its buttons are off.
 *  operation: a merge, rebase, cherry-pick or revert is stopped part way (병합 is off). */
type RepoInfo = { unstaged: number; ahead: number; behind: number; remotes: number; detached: boolean; noCommit: boolean; operation: boolean; stashable: boolean }
const NO_INFO: RepoInfo = { unstaged: 0, ahead: 0, behind: 0, remotes: 0, detached: true, noCommit: true, operation: false, stashable: false }
type Asks = { commit: number; discard: number; pull: number; push: number; fetch: number; branch: number; merge: number; stash: number; tag: number; flow: number }
/** A burst of work tree events reads once. */
const REFRESH_DELAY = 200
const RUNNING: Record<GitWriteKind, MessageKey> = {
  stage: 'git.write.running.stage',
  unstage: 'git.write.running.unstage',
  discard: 'git.write.running.discard',
  commit: 'git.write.running.commit',
  fetch: 'git.write.running.fetch',
  pull: 'git.write.running.pull',
  push: 'git.write.running.push',
  checkout: 'git.write.running.checkout',
  branch: 'git.write.running.branch',
  tag: 'git.write.running.tag',
  merge: 'git.write.running.merge',
  rebase: 'git.write.running.rebase',
  cherryPick: 'git.write.running.cherryPick',
  revert: 'git.write.running.revert',
  reset: 'git.write.running.reset',
  resolve: 'git.write.running.resolve',
  continue: 'git.write.running.continue',
  abort: 'git.write.running.abort',
  skip: 'git.write.running.skip',
  stash: 'git.write.running.stash',
  stashApply: 'git.write.running.stashApply',
  stashDrop: 'git.write.running.stashDrop',
  remote: 'git.write.running.remote',
  submodule: 'git.write.running.submodule',
  flow: 'git.write.running.flow'
}
const ABORT_BODY: Record<GitOperationKind, MessageKey> = {
  merge: 'git.op.abortBody.merge',
  rebase: 'git.op.abortBody.rebase',
  cherryPick: 'git.op.abortBody.cherryPick',
  revert: 'git.op.abortBody.revert'
}
const CANCELLED: GitWriteReply = { ok: false, reason: 'cancelled', output: '' }

/** What says HEAD or a ref moved, so the history must be read again. */
const refsKey = (s: GitStatusSummary, r: GitSidebarRefs): string =>
  [s.head ?? '', ...r.branches.map((b) => `${b.name}=${b.tip}`), ...r.remotes.flatMap((x) => x.branches.map((b) => `${x.name}/${b.name}=${b.tip}`)), ...r.tags.map((x) => `t:${x.name}=${x.tip}`)].join('\n')

/** A search runs this long after the last key, so typing does not start one search per letter. */
const SEARCH_DELAY = 300

/** What a file history's rename note names: the old file name, or the old path when only the folder changed. */
const renamedFrom = (p: { path: string; oldPath?: string }): string => {
  const old = p.oldPath ?? ''
  const name = splitPath(old).name
  return name === splitPath(p.path).name ? old : name
}

type SearchWanted = { text: string; content: boolean }

export function GitPanel({
  projectRoot,
  projectRepo,
  visible,
  onOpenDiff,
  onOpenBlame,
  panelAsk,
  onAskDone,
  onRoot,
  agents,
  onOpenSession,
  onOpenFile
}: {
  projectRoot: string | null
  projectRepo: ProjectRepo
  /** The bottom panel is open on the Git tab. The panel stays mounted while hidden (App draws it into its own element),
   *  reads nothing then, and reads again when shown. */
  visible: boolean
  onOpenDiff: (t: GitDiffTarget) => void
  /** A file's blame, from the file menu (design §10). */
  onOpenBlame: (t: GitBlameTarget) => void
  /** A blame tab's ask, until onAskDone: shown in its repository, which the panel switches to. */
  panelAsk: GitPanelAsk | null
  onAskDone: (n: number) => void
  onRoot: (root: string | null) => void
  /** The agent sessions working in the shown repository's folder (git panel design §11.2). */
  agents: GitAgent[]
  onOpenSession: (id: string) => void
  /** A conflicted file in the project, in the editor. */
  onOpenFile: (absPath: string) => void
}): React.JSX.Element {
  const { t } = useI18n()
  const [opened, setOpened] = useState<OpenedRepo[] | null>(null)
  const [workTrees, setWorkTrees] = useState<GitWorkTree[]>([])
  const projectTop = projectRepo !== null && 'root' in projectRepo ? projectRepo.root : null
  const [chosen, setChosen] = useState<{ root: string; source: 'project' | 'opened' } | null>(null)
  /** The toolbar's buttons reach the repository view as counters: a new value is a new press. */
  const [asks, setAsks] = useState<Asks>({ commit: 0, discard: 0, pull: 0, push: 0, fetch: 0, branch: 0, merge: 0, stash: 0, tag: 0, flow: 0 })
  const ask = (k: keyof Asks): void => setAsks((a) => ({ ...a, [k]: a[k] + 1 }))
  /** Where the Git-flow menu opens: under its button (board G5e 3). */
  const [flowAt, setFlowAt] = useState({ x: 0, y: 0 })
  const openFlow = (el: HTMLElement): void => {
    const r = el.getBoundingClientRect()
    setFlowAt({ x: r.left, y: r.bottom + 2 })
    ask('flow')
  }
  const [info, setInfo] = useState<RepoInfo>(NO_INFO)
  /** The toolbar's commit search (G5b): the text as typed and 내용 포함. */
  const [search, setSearch] = useState<SearchWanted>({ text: '', content: false })
  /** The write main is running, by repository (`gitPanel:write`): from this panel or a diff tab. */
  const [writesNow, setWritesNow] = useState<RunningWrites>([])
  /** A fetch this panel asked for, queued behind another write or running: 취소 stops it either way. */
  const [fetchPending, setFetchPending] = useState(false)
  useEffect(() => window.api.on('gitPanel:write', (e) => setWritesNow((w) => nextRunning(w, e))), [])

  /** The latest opened-list request: an older answer arriving after a newer one (× then the picker opened again) would
   *  put back the repository just taken off. */
  const openedSeq = useRef(0)
  const loadOpened = useCallback((): void => {
    const seq = ++openedSeq.current
    void window.api.gitPanel.opened().then(
      (o) => {
        if (seq === openedSeq.current) setOpened(o)
      },
      () => {
        if (seq === openedSeq.current) setOpened([])
      }
    )
  }, [])
  useEffect(loadOpened, [loadOpened])

  // The choice goes back to the project's own work tree when the project changes
  const firstProject = useRef(true)
  useEffect(() => {
    if (firstProject.current) {
      firstProject.current = false
      return
    }
    setChosen(null)
  }, [projectRoot])

  useEffect(() => {
    setWorkTrees([])
    if (projectTop === null) return
    let live = true
    void window.api.gitPanel.workTrees(projectTop).then(
      (w) => {
        if (live) setWorkTrees(w ?? [])
      },
      () => undefined
    )
    return () => {
      live = false
    }
  }, [projectTop])

  // Still asking which repository holds the project, or reading the opened list: nothing to show yet
  const waiting = chosen === null && ((projectRoot !== null && projectRepo === null) || (projectRoot === null && opened === null))
  const target: PanelTarget | null = waiting ? null : chosen ? { kind: 'repo', ...chosen } : initialTarget({ projectRepo: projectRoot === null ? null : projectRepo, opened: opened ?? [] })
  const root = target?.kind === 'repo' ? target.root : null
  useEffect(() => onRoot(root), [root, onRoot])
  // Each repository starts with no search
  useEffect(() => setSearch({ text: '', content: false }), [root])
  const running = root !== null ? runningIn(writesNow, root) : null

  const choose = (r: string, source: 'project' | 'opened'): void => {
    // A refused mark as used reads the list again too, as a refused forget does
    if (source === 'opened') void window.api.gitPanel.use(r).then(loadOpened, loadOpened)
    setChosen({ root: r, source })
  }
  const forget = (r: string): void => {
    // A refused forget reads the list again too, so the menu shows what main holds
    void window.api.gitPanel.forget(r).then(loadOpened, loadOpened)
    if (sameRoot(chosen?.root ?? null, r)) setChosen(null)
  }
  // A blame tab asks about its repository: the panel switches to it, as a project one when it is the project's top or
  // one of its work trees (never added to the opened list then)
  useEffect(() => {
    if (panelAsk === null || sameRoot(panelAsk.root, root)) return
    const r = panelAsk.root
    choose(r, sameRoot(r, projectTop) || workTrees.some((w) => sameRoot(w.path, r)) ? 'project' : 'opened')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panelAsk?.n])
  const openOther = (): void => {
    void window.api.gitPanel.openRepo().then(
      (r) => {
        if (r === null) return
        if ('notRepo' in r) {
          toast.info(t('git.picker.notRepo'))
          return
        }
        loadOpened()
        setChosen({ root: r.root, source: 'opened' })
      },
      () => toast.info(t('git.error.read'))
    )
  }

  return (
    <div className="git-panel">
      <div className="git-toolbar">
        <GitPicker current={root} workTrees={workTrees} opened={opened ?? []} onChoose={choose} onForget={forget} onOpenOther={openOther} />
        <button type="button" className="git-tool" disabled={root === null} onClick={() => ask('commit')}>
          <GitCommitHorizontal size={14} />
          {t('git.toolbar.commit')}
        </button>
        <button type="button" className="git-tool" disabled={root === null || running !== null || info.detached || info.remotes === 0 || info.operation} onClick={() => ask('pull')}>
          <Download size={14} />
          {t('git.toolbar.pull')}
          {info.behind > 0 && <span className="git-tool-count">↓{info.behind}</span>}
        </button>
        <button type="button" className="git-tool" disabled={root === null || running !== null || info.remotes === 0} onClick={() => ask('push')}>
          <Upload size={14} />
          {t('git.toolbar.push')}
          {info.ahead > 0 && <span className="git-tool-count">↑{info.ahead}</span>}
        </button>
        <button type="button" className="git-tool" disabled={root === null || running !== null || info.remotes === 0} onClick={() => ask('fetch')}>
          <RefreshCw size={14} />
          {t('git.toolbar.fetch')}
        </button>
        <button type="button" className="git-tool" disabled={root === null || info.noCommit} onClick={() => ask('branch')}>
          <GitBranch size={14} />
          {t('git.toolbar.branch')}
        </button>
        <button type="button" className="git-tool" disabled={root === null || running !== null || info.noCommit || info.operation} onClick={() => ask('merge')}>
          <GitMerge size={14} />
          {t('git.toolbar.merge')}
        </button>
        <button type="button" className="git-tool" disabled={root === null || running !== null || info.noCommit || info.operation || !info.stashable} onClick={() => ask('stash')}>
          <Archive size={14} />
          {t('git.toolbar.stash')}
        </button>
        <button type="button" className="git-tool" disabled={root === null || info.unstaged === 0} onClick={() => ask('discard')}>
          <Undo2 size={14} />
          {t('git.toolbar.discard')}
        </button>
        <button type="button" className="git-tool" disabled={root === null || info.noCommit} onClick={() => ask('tag')}>
          <Tag size={14} />
          {t('git.toolbar.tag')}
        </button>
        <button type="button" className="git-tool" disabled={root === null || running !== null || info.noCommit || info.operation} onClick={(e) => openFlow(e.currentTarget)}>
          <GitFork size={14} />
          {t('git.toolbar.flow')}
        </button>
        {running !== null && (
          <span className="git-toolbar-running">
            <span className="git-toolbar-running-text">{t(RUNNING[running])}</span>
            {(running === 'fetch' || fetchPending) && root !== null && (
              <button type="button" className="git-toolbar-cancel" onClick={() => void window.api.gitPanel.cancelFetch(root).catch(() => undefined)}>
                {t('git.fetch.cancel')}
              </button>
            )}
          </span>
        )}
        <GitSearchBox
          text={search.text}
          content={search.content}
          disabled={root === null || info.noCommit}
          onText={(text) => setSearch((s) => ({ ...s, text }))}
          onContent={(content) => setSearch((s) => ({ ...s, content }))}
        />
      </div>
      {root !== null && <GitAgentBar agents={agents} onOpen={onOpenSession} />}
      {root !== null ? (
        <RepoView
          key={root}
          root={root}
          projectRoot={projectRoot}
          visible={visible}
          onOpenDiff={onOpenDiff}
          onOpenFile={onOpenFile}
          asks={asks}
          onStatus={setInfo}
          agents={agents}
          running={running}
          onFetching={setFetchPending}
          search={search}
          onClearSearch={() => setSearch((s) => ({ ...s, text: '' }))}
          onOpenBlame={onOpenBlame}
          ask={panelAsk !== null && sameRoot(panelAsk.root, root) ? panelAsk : null}
          onAskDone={onAskDone}
          onOpenRepo={(r) => void choose(r, 'opened')}
          flowAt={flowAt}
        />
      ) : target === null ? null : (
        <div className="git-empty">
          <p className="git-note">{t(target.kind === 'notRepo' ? 'git.empty.notRepo' : 'git.empty.noRepos')}</p>
          {opened !== null && opened.length > 0 && (
            <GitPickerMenu current={null} workTrees={[]} opened={opened} onChoose={choose} onForget={forget} onOpenOther={openOther} openOther={false} />
          )}
          <button type="button" className="primary git-empty-open" onClick={openOther}>
            {t('git.empty.open')}
          </button>
        </div>
      )}
    </div>
  )
}

type Detail = { hash: string; value: GitCommitDetail | null | 'loading' }
type StashDetail = { hash: string; value: GitStashDetail | null | 'loading' }
type Failed = Extract<GitWriteReply, { ok: false }>

/** One repository's sidebar, graph and right column. Keyed by root, so a switch starts from nothing. */
function RepoView({
  root,
  projectRoot,
  visible,
  onOpenDiff,
  onOpenFile,
  asks,
  onStatus,
  agents,
  running,
  onFetching,
  search,
  onClearSearch,
  onOpenBlame,
  ask,
  onAskDone,
  onOpenRepo,
  flowAt
}: {
  root: string
  /** The open project: a conflicted file inside it opens in the editor. */
  projectRoot: string | null
  visible: boolean
  onOpenDiff: (t: GitDiffTarget) => void
  onOpenFile: (absPath: string) => void
  asks: Asks
  /** Unstaged files (버리기 is off at none), ahead and behind (beside Push and Pull), remotes (Pull, Push and Fetch are
   *  off at none), a detached HEAD (Pull is off), no commit yet (브랜치, 병합 and 태그 are off), an operation stopped part
   *  way (병합 and Stash are off) and whether there is anything to stash (changes, none conflicted). */
  onStatus: (info: RepoInfo) => void
  /** The agent sessions working in this folder, named by a discard, pull or forced push question. */
  agents: GitAgent[]
  /** The write main is running for this repository, from any tab. */
  running: GitWriteKind | null
  /** Whether a fetch this view asked for is queued or running. */
  onFetching: (on: boolean) => void
  /** The toolbar's commit search (G5b). */
  search: SearchWanted
  /** Empties the toolbar's search text: a file history opened. */
  onClearSearch: () => void
  onOpenBlame: (t: GitBlameTarget) => void
  /** A blame tab's ask for this repository, answered once with onAskDone. */
  ask: GitPanelAsk | null
  onAskDone: (n: number) => void
  /** Switches the panel to a repository just added to the opened list (a submodule's 저장소로 열기). */
  onOpenRepo: (root: string) => void
  /** Where the Git-flow menu opens, under its button. */
  flowAt: { x: number; y: number }
}): React.JSX.Element {
  const { t } = useI18n()
  const [status, setStatus] = useState<GitStatusSummary | null>(null)
  const [refs, setRefs] = useState<GitSidebarRefs | null>(null)
  /** Read with the refs (G5e); the sidebar shows the section only when there are some. */
  const [submodules, setSubmodules] = useState<GitSubmodule[]>([])
  const refsRef = useRef(refs)
  refsRef.current = refs
  const [hist, setHist] = useState<HistoryState>(emptyHistory)
  const [scope, setScope] = useState<'all' | 'current'>(savedScope)
  const [sel, setSel] = useState<GitSelection | null>(null)
  const [detail, setDetail] = useState<Detail | null>(null)
  const [stashDetail, setStashDetail] = useState<StashDetail | null>(null)
  const [failed, setFailed] = useState(false)
  const [reveal, setReveal] = useState<{ index: number; n: number } | null>(null)
  /** A merge, rebase, cherry-pick or revert stopped part way, read with the status (G4, design §9). */
  const [operation, setOperation] = useState<GitOperation | null>(null)
  /** The file whose history the graph shows instead of the history (G5b); null for none. */
  const [historyOf, setHistoryOf] = useState<string | null>(null)
  /** Counts history reads after a ref moved, so a search or a file history reads again with them. */
  const [refsTick, setRefsTick] = useState(0)
  /** The rows a search or a file history shows, for a selection kept across reads. */
  const shownRef = useRef<GitCommitRow[]>([])
  const visibleRef = useRef(visible)
  visibleRef.current = visible

  // History reads run one after another, from the latest state, and a read for an older scope or a later reset lands
  // nowhere.
  const histRef = useRef(hist)
  const gen = useRef(0)
  const queue = useRef<Promise<void>>(Promise.resolve())
  const lastKey = useRef<string | null>(null)
  const scopeRef = useRef(scope)
  scopeRef.current = scope
  /** A sidebar tip clicked while the scope switched to all branches: looked for once the new history is read. */
  const pendingTip = useRef<string | null>(null)
  /** The latest blame line click: an older one stops looking and never widens the scope after it. */
  const revealToken = useRef(0)
  /** A blame line's commit the current branch lacks, looked for once the widened history is read (n: its click). */
  const pendingReveal = useRef<{ hash: string; n: number } | null>(null)
  /** A refresh is queued and has not started: another changes nothing, so a burst of edits never piles reads up. */
  const refreshWaiting = useRef(false)
  // Queued reads end with the view (a switch of repository or tab), not after it
  useEffect(
    () => () => {
      gen.current++
    },
    []
  )
  const put = (h: HistoryState): void => {
    histRef.current = h
    setHist(h)
  }
  const enqueue = (job: (g: number) => Promise<void>): void => {
    const g = gen.current
    queue.current = queue.current.then(() => (g === gen.current ? job(g) : undefined)).catch(() => undefined)
  }
  /** Reads from the top until `count` rows or the end, as few reads as GIT_LOG_MAX_COUNT allows: a refresh after a ref
   *  move reads back every row shown, which a page at a time took one full history walk per page. */
  const readFromTop = async (g: number, count: number): Promise<HistoryState | null> => {
    let h = emptyHistory()
    do {
      const page = await window.api.gitPanel.log(root, { skip: h.rows.length, scope: scopeRef.current, count: Math.min(GIT_LOG_MAX_COUNT, count - h.rows.length) }).catch(() => null)
      if (g !== gen.current) return null
      if (page === null) {
        setFailed(true)
        return null
      }
      h = appendPage(h, page)
    } while (h.more && h.rows.length < count)
    return h
  }

  const firstSelection = (s: GitStatusSummary | null, h: HistoryState): GitSelection | null =>
    s !== null && s.total > 0 ? { kind: 'working' } : h.rows.length > 0 ? { kind: 'commit', hash: h.rows[0].hash } : null
  /** A commit the graph holds, or the search or file history shows: a selection of it stays across reads. */
  const known = (h: HistoryState, hash: string): boolean => h.rows.some((r) => r.hash === hash) || shownRef.current.some((r) => r.hash === hash)
  /** A stash selection by its hash after the stashes were read again, with the ref it has now; a dropped one gives way to
   *  the first selection (stashAfterReload). Any other selection is kept. */
  const keepStash = (stashes: readonly GitStash[], cur: GitSelection | null, s: GitStatusSummary | null): GitSelection | null => {
    const next = stashAfterReload(stashes, cur)
    return next === 'gone' ? firstSelection(s, histRef.current) : next
  }

  const load = (): void => {
    gen.current++
    refreshWaiting.current = false
    setFailed(false)
    put({ ...emptyHistory(), loading: true })
    enqueue(async (g) => {
      const [s, r, o, subs] = await Promise.all([
        window.api.gitPanel.status(root).catch(() => null),
        window.api.gitPanel.refs(root).catch(() => null),
        window.api.gitPanel.operation(root).catch(() => null),
        window.api.gitPanel.submodules(root).catch(() => null)
      ])
      if (g !== gen.current) return
      setOperation(o)
      setSubmodules(subs ?? [])
      // The history needs neither: a status that times out on a huge work tree still leaves the graph to read, and the
      // next refresh asks again (a null key never matches)
      setStatus(s)
      setRefs(r)
      if (r !== null) setSel((cur) => keepStash(r.stashes, cur, s))
      lastKey.current = s !== null && r !== null ? refsKey(s, r) : null
      const h = await readFromTop(g, 1)
      if (h === null) return
      put(h)
      setSel((cur) =>
        cur?.kind === 'stash'
          ? cur
          : cur?.kind === 'commit' && known(h, cur.hash)
            ? cur
            : cur?.kind === 'compare' && known(h, cur.from) && known(h, cur.to)
              ? cur
              : firstSelection(s, h)
      )
      const tip = pendingTip.current
      pendingTip.current = null
      if (tip !== null) await seek(g, tip)
      const rv = pendingReveal.current
      pendingReveal.current = null
      if (rv !== null && rv.n === revealToken.current) {
        await seek(g, rv.hash, () => rv.n === revealToken.current)
        if (g === gen.current && rv.n === revealToken.current && !histRef.current.rows.some((r) => r.hash === rv.hash)) notInHistory(true)
      }
    })
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(load, [root, scope])

  const loadMore = useCallback((): void => {
    if (!histRef.current.more || histRef.current.loading) return
    put({ ...histRef.current, loading: true })
    enqueue(async (g) => {
      const h = histRef.current
      const page = await window.api.gitPanel.log(root, { skip: h.rows.length, scope: scopeRef.current }).catch(() => null)
      if (g !== gen.current) return
      if (page === null) {
        put({ ...histRef.current, loading: false, more: false })
        setFailed(true)
        return
      }
      put(appendPage(histRef.current, page))
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root])

  /** Status and refs again; the history from the top when HEAD or a ref moved, as many rows as were read. */
  const refresh = useCallback((): void => {
    if (refreshWaiting.current) return
    refreshWaiting.current = true
    enqueue(async (g) => {
      refreshWaiting.current = false
      const [s, r, o, subs] = await Promise.all([
        window.api.gitPanel.status(root).catch(() => null),
        window.api.gitPanel.refs(root).catch(() => null),
        window.api.gitPanel.operation(root).catch(() => null),
        window.api.gitPanel.submodules(root).catch(() => null)
      ])
      if (g !== gen.current || s === null || r === null) return
      setOperation(o)
      // A list git did not answer for this time keeps the one shown
      if (subs !== null) setSubmodules(subs)
      setStatus(s)
      setRefs(r)
      // Stashes are not in the history, so a list that moved changes no key: the selection follows it here
      setSel((cur) => keepStash(r.stashes, cur, s))
      const key = refsKey(s, r)
      if (key === lastKey.current) return
      lastKey.current = key
      const h = await readFromTop(g, Math.max(1, histRef.current.rows.length))
      if (h === null) return
      put(h)
      setRefsTick((n) => n + 1)
      setSel((cur) =>
        cur?.kind === 'commit'
          ? known(h, cur.hash)
            ? cur
            : firstSelection(s, h)
          : cur?.kind === 'compare'
            ? known(h, cur.from) && known(h, cur.to)
              ? cur
              : firstSelection(s, h)
            : cur
      )
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root])

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    // Hidden, it reads nothing: it reads again when shown (below)
    const soon = (): void => {
      if (!visibleRef.current) return
      clearTimeout(timer)
      timer = setTimeout(refresh, REFRESH_DELAY)
    }
    const off = window.api.on('gitPanel:changed', soon)
    // The git watcher sees the git dir only; an agent's edits to the work tree come through the file watcher
    const offFiles = onFileChanges((b) => {
      if (batchTouches(root, b)) soon()
    })
    window.addEventListener('focus', soon)
    return () => {
      clearTimeout(timer)
      off()
      offFiles()
      window.removeEventListener('focus', soon)
    }
  }, [refresh, root])
  const wasVisible = useRef(visible)
  useEffect(() => {
    if (visible && !wasVisible.current) refresh()
    wasVisible.current = visible
  }, [visible, refresh])

  // The selected commit's details
  const selectedHash = sel?.kind === 'commit' ? sel.hash : null
  useEffect(() => {
    if (selectedHash === null) {
      setDetail(null)
      return
    }
    let live = true
    setDetail({ hash: selectedHash, value: 'loading' })
    void window.api.gitPanel.detail(root, selectedHash).then(
      (d) => {
        if (live) setDetail({ hash: selectedHash, value: d })
      },
      () => {
        if (live) setDetail({ hash: selectedHash, value: null })
      }
    )
    return () => {
      live = false
    }
  }, [root, selectedHash])

  // The selected stash's changes, read by its hash: the ref shifts as stashes are saved and dropped
  const selectedStash = sel?.kind === 'stash' ? sel.hash : null
  useEffect(() => {
    if (selectedStash === null) {
      setStashDetail(null)
      return
    }
    let live = true
    setStashDetail({ hash: selectedStash, value: 'loading' })
    void window.api.gitPanel.stashDetail(root, selectedStash).then(
      (d) => {
        if (live) setStashDetail({ hash: selectedStash, value: d })
      },
      () => {
        if (live) setStashDetail({ hash: selectedStash, value: null })
      }
    )
    return () => {
      live = false
    }
  }, [root, selectedStash])

  // Search (G5b, design §10): a moment after the last key, in the scope shown; an older answer never lands over a newer
  const q = search.text.trim()
  /** text: what the rows shown matched, which a newer search still reading has not replaced. */
  const [found, setFound] = useState<{ text: string; rows: GitCommitRow[]; capped: boolean; reading: boolean; failed: boolean; contentFailed: boolean } | null>(null)
  const searchGen = useRef(0)
  // Typing a search closes a file history: the graph shows one list at a time
  useEffect(() => {
    if (q !== '') setHistoryOf(null)
  }, [q])
  useEffect(() => {
    const my = ++searchGen.current
    if (q === '') {
      setFound(null)
      return
    }
    setFound((cur) => ({ text: cur?.text ?? q, rows: cur?.rows ?? [], capped: cur?.capped ?? false, reading: true, failed: false, contentFailed: false }))
    const timer = setTimeout(() => {
      void window.api.gitPanel.search(root, { text: q, content: search.content, scope }).then(
        (r) => {
          if (my === searchGen.current)
            setFound(
              r
                ? { text: q, rows: r.rows, capped: r.capped, reading: false, failed: false, contentFailed: r.contentFailed === true }
                : { text: q, rows: [], capped: false, reading: false, failed: true, contentFailed: false }
            )
        },
        () => {
          if (my === searchGen.current) setFound({ text: q, rows: [], capped: false, reading: false, failed: true, contentFailed: false })
        }
      )
    }, SEARCH_DELAY)
    return () => clearTimeout(timer)
  }, [root, q, search.content, scope, refsTick])

  // File history (G5b, design §10): the commits that changed one file, across renames, in the scope shown
  const [fileHist, setFileHist] = useState<{ path: string; reply: GitFileHistory | null; reading: boolean } | null>(null)
  const historyGen = useRef(0)
  useEffect(() => {
    const my = ++historyGen.current
    if (historyOf === null) {
      setFileHist(null)
      return
    }
    setFileHist((cur) => ({ path: historyOf, reply: cur?.path === historyOf ? cur.reply : null, reading: true }))
    void window.api.gitPanel.fileHistory(root, { path: historyOf, scope }).then(
      (r) => {
        if (my === historyGen.current) setFileHist({ path: historyOf, reply: r, reading: false })
      },
      () => {
        if (my === historyGen.current) setFileHist({ path: historyOf, reply: null, reading: false })
      }
    )
  }, [root, historyOf, scope, refsTick])
  /** From a file row's menu: the graph shows that file's commits, and the search is emptied. */
  const openHistory = (path: string): void => {
    setHistoryOf(path)
    onClearSearch()
  }

  // Compare (G5b, design §10): what changed from the older commit to the newer
  const compareSel = sel?.kind === 'compare' ? sel : null
  const compareKey = compareSel ? `${compareSel.from}..${compareSel.to}` : null
  const [cmp, setCmp] = useState<{ key: string; value: GitCompare | null | 'loading' } | null>(null)
  useEffect(() => {
    if (compareSel === null || compareKey === null) {
      setCmp(null)
      return
    }
    let live = true
    setCmp({ key: compareKey, value: 'loading' })
    void window.api.gitPanel.compare(root, { from: compareSel.from, to: compareSel.to }).then(
      (c) => {
        if (live) setCmp({ key: compareKey, value: c })
      },
      () => {
        if (live) setCmp({ key: compareKey, value: null })
      }
    )
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root, compareKey])

  // What the graph lists: a search's matches, a file's commits, or the history
  const listed: { kind: 'search' | 'history'; rows: GitCommitRow[] } | null =
    q !== '' && found !== null ? { kind: 'search', rows: found.rows } : fileHist !== null ? { kind: 'history', rows: fileHist.reply?.rows ?? [] } : null
  /** A search typed or a file history asked for, though its answer may still be on the way. */
  const listing = q !== '' || historyOf !== null
  const shownRows = listed?.rows ?? hist.rows
  shownRef.current = listed?.rows ?? []
  const listedCount = listed?.rows.length ?? 0
  const plainGraph = useMemo(() => dotsGraph(listedCount), [listedCount])
  const notes = useMemo(() => {
    if (!fileHist?.reply) return undefined
    const out: Record<string, string> = {}
    for (const [h, p] of Object.entries(fileHist.reply.paths)) if (p.oldPath !== undefined) out[h] = t('git.history.renamed', { from: renamedFrom(p) })
    return out
  }, [fileHist, t])

  /** Select a commit, reading further pages until it shows, the history ends or `live` says a newer ask took over.
   *  Pages as large as a read takes: with --topo-order every page walks the history again. */
  async function seek(g: number, hash: string, live: () => boolean = () => true): Promise<void> {
    let h = histRef.current
    while (!h.rows.some((r) => r.hash === hash) && h.more && live()) {
      put({ ...h, loading: true })
      const page = await window.api.gitPanel.log(root, { skip: h.rows.length, scope: scopeRef.current, count: GIT_LOG_MAX_COUNT }).catch(() => null)
      if (g !== gen.current) return
      if (page === null) {
        put({ ...histRef.current, loading: false })
        return
      }
      h = appendPage(histRef.current, page)
      put(h)
    }
    const index = h.rows.findIndex((r) => r.hash === hash)
    if (index < 0) return
    setSel({ kind: 'commit', hash })
    setReveal((cur) => ({ index, n: (cur?.n ?? 0) + 1 }))
  }
  /** Set when the one leaving a list seeks a commit itself, so the selection is not sought after it (below). */
  const leaveSeeks = useRef(false)
  /** Back to the history from a search or a file history, so a commit they do not list can show. seeks: the caller
   *  brings its own commit into view. */
  const leaveList = (seeks = false): void => {
    if (listing) leaveSeeks.current = seeks
    onClearSearch()
    setHistoryOf(null)
  }
  /** A parent: always in the history already read or below it. A search or a file history that lists it keeps
   *  showing; one that does not gives way to the history. */
  const selectCommit = (hash: string): void => {
    if (listed !== null && listed.rows.some((r) => r.hash === hash)) {
      setSel({ kind: 'commit', hash })
      return
    }
    leaveList(true)
    enqueue((g) => seek(g, hash))
  }
  /** A branch, tag or remote branch from the sidebar, kept in a search or file history that lists it as a parent is: in
   *  the current branch's scope a tip it has not shown switches the history to all branches first. */
  const selectTip = (hash: string): void => {
    if (listed !== null && listed.rows.some((r) => r.hash === hash)) {
      setSel({ kind: 'commit', hash })
      return
    }
    leaveList(true)
    if (scopeForTip(scopeRef.current, histRef.current.rows, hash) === scopeRef.current) {
      enqueue((g) => seek(g, hash))
      return
    }
    pendingTip.current = hash
    chooseScope('all')
  }
  /** A commit a blame line names: a stash's selects the stash; any other is read into view, the history widened to all
   *  branches for this once (not remembered: the person never chose it) when the current branch's ends without it. A
   *  newer click stops an older one looking. */
  const revealCommit = (hash: string): void => {
    const n = ++revealToken.current
    const stash = refsRef.current?.stashes.find((s) => s.hash === hash)
    if (stash) {
      leaveList()
      setSel({ kind: 'stash', ref: stash.ref, hash })
      return
    }
    leaveList(true)
    const mine = (): boolean => n === revealToken.current
    enqueue(async (g) => {
      await seek(g, hash, mine)
      if (g !== gen.current || !mine() || histRef.current.rows.some((r) => r.hash === hash)) return
      if (scopeRef.current === 'current') {
        pendingReveal.current = { hash, n }
        setScope('all')
      } else notInHistory()
    })
  }
  /** No history holds a blame line's commit (a stash's index or untracked part, a deleted branch's): says so, and puts
   *  back the current branch's scope when the reveal widened it. */
  const notInHistory = (widened = false): void => {
    toast.info(t('git.blame.notInHistory'))
    if (widened) setScope('current')
  }
  // An ask from a blame tab (design §10), answered once
  useEffect(() => {
    if (ask === null) return
    if (ask.kind === 'commit') revealCommit(ask.hash)
    else if (ask.kind === 'working') {
      leaveList()
      setSel({ kind: 'working' })
    } else openHistory(ask.path)
    onAskDone(ask.n)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ask?.n])
  // Back from a list (its clear or close button, or emptying the box): the commit picked in it is read into the history
  // and scrolled to, with a new reveal
  const wasListing = useRef(listing)
  useEffect(() => {
    if (wasListing.current && !listing && !leaveSeeks.current && sel?.kind === 'commit') {
      const hash = sel.hash
      enqueue((g) => seek(g, hash))
    }
    if (!listing) leaveSeeks.current = false
    wasListing.current = listing
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listing])

  const chooseScope = (s: 'all' | 'current'): void => {
    setScope(s)
    try {
      localStorage.setItem(SCOPE_KEY, s)
    } catch {
      // the scope just is not remembered
    }
  }
  const copy = (hash: string): void => {
    window.api.clipboard.writeText(hash)
    toast.info(t('git.details.copied'))
  }

  // Writes (G2): every button is off while one runs; a refusal shows at the top of the right column with git's output
  const [writing, setWriting] = useState(false)
  /** switchTo: the checkout that was refused, which Stash 하고 전환 tries again behind a stash. noRetryAfterRefusal: a
   *  refusal git gives the same way the second time (a stash write: what was in the way still is), so 다시 시도 is
   *  offered only for a lock or a repository that could not be reached. */
  const [writeFailure, setWriteFailure] = useState<{ reply: Failed; again?: () => void; switchTo?: GitCheckoutRequest } | null>(null)
  /** Runs a write and shows how it failed; the answer goes back to a caller that acts on it. `quiet`: failures the caller
   *  says itself (the rebase dialog stays open on `moved`, a flow finish names the tag taken), so no failure box. */
  const write = async (job: () => Promise<GitWriteReply>, o: { switchTo?: GitCheckoutRequest; noRetryAfterRefusal?: true; quiet?: readonly GitWriteFailure[] } = {}): Promise<GitWriteReply> => {
    setWriting(true)
    setWriteFailure(null)
    let answer: GitWriteReply = { ok: false, reason: 'failed', output: '' }
    try {
      answer = await job().catch(thrownWrite)
      // A fetch the person stopped is what they asked for, not a failure
      if (!answer.ok && answer.reason !== 'cancelled' && !(o.quiet?.includes(answer.reason) ?? false)) {
        setWriteFailure({
          reply: answer,
          ...(o.noRetryAfterRefusal && answer.reason === 'failed' ? {} : { again: () => void write(job, o) }),
          ...(o.switchTo ? { switchTo: o.switchTo } : {})
        })
      }
      // A merge, rebase, cherry-pick, revert, pull or stash stopped on conflicts: the list where they are resolved
      if (!answer.ok && (answer.reason === 'conflicts' || answer.reason === 'stashConflicts')) setSel({ kind: 'working' })
    } finally {
      setWriting(false)
      refresh()
    }
    return answer
  }
  const unstagedCount = status ? workingLists(status).unstaged.length : 0
  const ahead = status?.ahead ?? 0
  const behind = status?.behind ?? 0
  const remoteCount = refs?.remotes.length ?? 0
  const detached = status === null || status.branch === null
  const noCommit = status === null || status.head === null
  const inOperation = operation !== null
  const stashable = status !== null && status.total > 0 && workingLists(status).conflicted.length === 0
  useEffect(
    () => onStatus({ unstaged: unstagedCount, ahead, behind, remotes: remoteCount, detached, noCommit, operation: inOperation, stashable }),
    [unstagedCount, ahead, behind, remoteCount, detached, noCommit, inOperation, stashable, onStatus]
  )
  /** The unstaged list's picks, which the toolbar's 버리기 starts checked. */
  const unstagedPicked = useRef<ReadonlySet<string>>(new Set())
  const onPicked = useCallback((p: ReadonlySet<string>): void => {
    unstagedPicked.current = p
  }, [])
  const trashNote = (entries: GitStatusEntry[], body: string): string => (entries.some((e) => e.worktree === 'untracked') ? `${body} ${t('git.discard.trash')}` : body)
  /** A row's 버리기: asks, naming the files. */
  const discardFiles = async (entries: GitStatusEntry[]): Promise<void> => {
    const paths = entries.map((e) => e.path)
    const footer = discardFooter(agents, t)
    const ok = await confirmModal({
      title: t('git.discard.title'),
      body: trashNote(entries, t('git.discard.files')),
      code: paths.join('\n'),
      ...(footer !== undefined ? { footer } : {}),
      confirmLabel: t('git.discard.confirm')
    })
    if (ok) await write(() => window.api.gitPanel.discard(root, paths))
  }
  /** The toolbar's 버리기: every file with unstaged changes to check, the picked ones checked. */
  const discardPicked = async (): Promise<void> => {
    if (!status) return
    const { unstaged } = workingLists(status)
    if (unstaged.length === 0) return
    const footer = discardFooter(agents, t)
    const answer = await confirmModalWithChoices({
      title: t('git.discard.title'),
      body: trashNote(unstaged, t('git.discard.pick')),
      choices: unstaged.map((e) => ({ id: e.path, label: e.path, defaultChecked: unstagedPicked.current.has(e.path) })),
      ...(footer !== undefined ? { footer } : {}),
      confirmLabel: t('git.discard.confirm'),
      cancelFocus: true
    })
    if (answer.ok && answer.checked.length > 0) await write(() => window.api.gitPanel.discard(root, answer.checked))
  }
  // Pull, Push and Fetch (G3, design §8)
  const [dialog, setDialog] = useState<
    | { kind: 'pull'; initial: GitPullRequest }
    | { kind: 'push'; initial: { remote: string; branches: string[] } }
    | { kind: 'tag'; at: { hash: string; label: string } }
    | { kind: 'reset'; hash: string }
    | { kind: 'stash' }
    | { kind: 'irebase'; base: string; moved: number }
    | { kind: 'remote' }
    | { kind: 'flowSetup'; found: Partial<GitFlowConfig> }
    | { kind: 'flowStart'; start: GitFlowKind; config: GitFlowConfig }
    | { kind: 'flowFinish'; finish: { kind: GitFlowKind; name: string }; config: GitFlowConfig }
    | null
  >(null)
  const openPull = async (): Promise<void> => {
    if (!status || !refs) return
    const rebase = await window.api.gitPanel.pullRebase(root).catch(() => false)
    const initial = pullDefaults(status, refs, rebase)
    if (initial !== null) setDialog({ kind: 'pull', initial })
  }
  const openPush = (): void => {
    if (!status || !refs) return
    const remote = defaultRemote(status, refs.remotes.map((r) => r.name))
    if (remote !== null) setDialog({ kind: 'push', initial: { remote, branches: status.branch !== null ? [status.branch] : [] } })
  }
  /** Asks whether to prune, remembering the answer, then fetches every remote. */
  const askFetch = async (): Promise<void> => {
    const answer = await confirmModalWithChoices({
      title: t('git.fetch.title'),
      body: t('git.fetch.body'),
      choices: [{ id: 'prune', label: t('git.fetch.prune'), defaultChecked: savedPrune() }],
      confirmLabel: t('git.toolbar.fetch')
    })
    if (!answer.ok) return
    const prune = answer.checked.includes('prune')
    try {
      localStorage.setItem(PRUNE_KEY, String(prune))
    } catch {
      // the choice just is not remembered
    }
    onFetching(true)
    try {
      await write(() => window.api.gitPanel.fetch(root, { prune }))
    } finally {
      onFetching(false)
    }
  }
  // Branches and tags (G3, design §8): from the toolbar (on the selected commit or HEAD), the sidebar and the graph's rows
  const remoteNames = refs?.remotes.map((r) => r.name) ?? []
  /** The selected commit, or HEAD when none is (or the selection is HEAD itself). */
  const startPoint = (): string => (sel?.kind === 'commit' && sel.hash !== status?.head ? sel.hash : 'HEAD')
  const whereOf = (start: string): string => (start !== 'HEAD' ? start.slice(0, 8) : status?.branch ? `HEAD (${status.branch})` : 'HEAD')
  const nameCheck = (bad: MessageKey) => (s: string): string | null => (s === '' || !badRefName(s) ? null : t(bad))
  const checkoutRef = async (req: GitCheckoutRequest): Promise<void> => {
    if (!(await askPastAgents(agents, t, 'git.agent.askCheckout'))) return
    await write(() => window.api.gitPanel.checkout(root, req), { switchTo: req })
  }
  const createBranchAt = async (start: string): Promise<void> => {
    const lines = discardFooter(agents, t)
    const answer = await confirmModalWithChoices({
      title: t('git.branch.createTitle'),
      body: t('git.branch.createBody', { where: whereOf(start) }),
      input: { label: t('git.branch.name'), maxLength: 255, check: nameCheck('git.branch.badName') },
      choices: [{ id: 'switch', label: t('git.branch.switchAfter'), defaultChecked: true }],
      ...(lines !== undefined ? { footer: `${lines}\n${t('git.agent.askCheckout')}` } : {}),
      confirmLabel: t('git.confirm.create')
    })
    const name = answer.text ?? ''
    if (!answer.ok || name === '') return
    await write(() => window.api.gitPanel.createBranch(root, { name, start, switch: answer.checked.includes('switch') }))
  }
  const renameBranchRow = async (row: GitBranchRow): Promise<void> => {
    const to = await confirmModalWithInput({
      title: t('git.branch.renameTitle'),
      body: t('git.branch.renameBody', { name: row.name }),
      input: { label: t('git.branch.name'), maxLength: 255, initial: row.name, check: nameCheck('git.branch.badName') },
      confirmLabel: t('git.confirm.rename')
    })
    if (to === null || to === '' || to === row.name) return
    await write(() => window.api.gitPanel.renameBranch(root, { from: row.name, to }))
  }
  /** One question, naming the branch; an unmerged one says what is lost and keeps Enter from deleting it. */
  const deleteBranchRow = async (row: GitBranchRow): Promise<void> => {
    const ok = await confirmModal({
      title: t('git.branch.deleteTitle'),
      body: t(row.merged ? 'git.branch.deleteBody' : 'git.branch.deleteUnmergedBody'),
      code: row.name,
      confirmLabel: t('git.confirm.delete'),
      ...(row.merged ? {} : { cancelFocus: true })
    })
    if (ok) await write(() => window.api.gitPanel.deleteBranch(root, { name: row.name, force: !row.merged }))
  }
  const deleteTagNamed = async (name: string): Promise<void> => {
    const ok = await confirmModal({ title: t('git.tag.deleteTitle'), body: t('git.tag.deleteBody'), code: name, confirmLabel: t('git.confirm.delete') })
    if (ok) await write(() => window.api.gitPanel.deleteTag(root, name))
  }
  // Remotes (G5e, design §10): from the + on the 원격 heading and a remote row's menu. None asks past the agent sessions:
  // none touches the work tree.
  /** Fetches one remote with the prune choice the Fetch question remembers, shown and cancelled as Fetch is. */
  const fetchOne = async (remote: string): Promise<void> => {
    onFetching(true)
    try {
      await write(() => window.api.gitPanel.fetch(root, { prune: savedPrune(), remote }))
    } finally {
      onFetching(false)
    }
  }
  const renameRemoteNamed = async (name: string): Promise<void> => {
    const to = await confirmModalWithInput({
      title: t('git.remote.renameTitle'),
      body: t('git.remote.renameBody', { name }),
      input: { label: t('git.remote.name'), maxLength: 255, initial: name, check: nameCheck('git.remote.badName') },
      confirmLabel: t('git.confirm.rename')
    })
    if (to === null || to === '' || to === name) return
    await write(() => window.api.gitPanel.renameRemote(root, { from: name, to }))
  }
  /** One question naming the remote and its URL; Cancel holds the focus, as its remote branches go with it. */
  const removeRemoteNamed = async (name: string): Promise<void> => {
    const url = refs?.remotes.find((r) => r.name === name)?.url ?? null
    const ok = await confirmModal({
      title: t('git.remote.removeTitle'),
      body: t('git.remote.removeBody', { name }),
      code: url === null ? name : `${name}  ${url}`,
      confirmLabel: t('git.confirm.delete'),
      cancelFocus: true
    })
    if (ok) await write(() => window.api.gitPanel.removeRemote(root, name))
  }
  // Submodules (G5e, design §10): 초기화와 업데이트 rewrites the submodule's working files, so it asks past the agent
  // sessions; 저장소로 열기 switches the panel to it as an opened repository
  const updateSubmoduleRow = async (s: GitSubmodule): Promise<void> => {
    if (!(await askPastAgents(agents, t, 'git.agent.askFiles'))) return
    await write(() => window.api.gitPanel.updateSubmodule(root, s.path))
  }
  const openSubmoduleRow = async (s: GitSubmodule): Promise<void> => {
    const opened = await window.api.gitPanel.openSubmodule(root, s.path).catch(() => null)
    if (opened !== null) onOpenRepo(opened.root)
  }
  // Git-flow (G5e, design §10): the menu is built from the state read when the button is pressed. A start and 마치기
  // 이어가기 ask past the agent sessions; the finish dialog names them inside, its button being the one question.
  const startFlowNamed = async (kind: GitFlowKind, name: string): Promise<void> => {
    if (!(await askPastAgents(agents, t, 'git.agent.askCheckout'))) return
    await write(() => window.api.gitPanel.startFlow(root, { kind, name }), { noRetryAfterRefusal: true })
  }
  /** `resuming`: a finish that stopped before, whose earlier merges stay done when it stops again. A refused finish is
   *  not tried again from the failure box: a retry would find the repository moved or repeat the refusal. */
  const runFinish = async (finish: GitFlowFinish, resuming = false): Promise<void> => {
    const answer = await write(() => window.api.gitPanel.finishFlow(root, finish), { quiet: ['exists'], noRetryAfterRefusal: true })
    if (!answer.ok && answer.reason === 'conflicts') toast.info(t('git.flow.stopped'))
    if (!answer.ok && answer.reason === 'exists') toast.info(t(resuming ? 'git.flow.tagExistsResume' : 'git.flow.tagExists', { tag: finish.tag }))
  }
  const resumeFlow = async (finish: GitFlowFinish): Promise<void> => {
    if (!(await askPastAgents(agents, t, 'git.agent.askCheckout'))) return
    await runFinish(finish, true)
  }
  /** After 계속 or 중단 ends a merge, a finish that stopped on it is named again: the toast at the stop may be gone. */
  const remindFlow = async (key: 'git.flow.resumeNow' | 'git.flow.stillPending'): Promise<void> => {
    const state = await window.api.gitPanel.flow(root).catch(() => null)
    if (state?.config && state.pending) toast.info(t(key, { branch: `${state.config[state.pending.kind]}${state.pending.name}` }))
  }
  const openFlowMenu = async (): Promise<void> => {
    const state = await window.api.gitPanel.flow(root).catch(() => null)
    if (state === null) {
      toast.info(t('git.error.read'))
      return
    }
    const cfg = state.config
    const items = flowMenu(state, status?.branch ?? null, running !== null || operation !== null).map((e): MenuItem => {
      switch (e.action) {
        case 'heading':
          return { heading: t('git.flow.heading') }
        case 'separator':
          return 'separator'
        case 'setup':
          return { label: t('git.flow.setup'), onSelect: () => setDialog({ kind: 'flowSetup', found: state.found }) }
        case 'start':
          return { label: t(`git.flow.start.${e.kind}`), disabled: e.disabled === true, onSelect: () => cfg && setDialog({ kind: 'flowStart', start: e.kind, config: cfg }) }
        case 'finish':
          return {
            label: t(`git.flow.finish.${e.kind}`, { branch: status?.branch ?? '' }),
            disabled: e.disabled === true,
            onSelect: () => cfg && setDialog({ kind: 'flowFinish', finish: { kind: e.kind, name: e.name }, config: cfg })
          }
        case 'resume':
          return { label: t('git.flow.resume', { branch: cfg ? `${cfg[e.finish.kind]}${e.finish.name}` : e.finish.name }), disabled: e.disabled === true, onSelect: () => void resumeFlow(e.finish) }
        case 'forget':
          return { label: t('git.flow.forget'), onSelect: () => void write(() => window.api.gitPanel.forgetFlow(root), { noRetryAfterRefusal: true }) }
      }
    })
    setMenu({ x: flowAt.x, y: flowAt.y, items })
  }
  const deleteOnRemote = async (remote: string, kind: 'branch' | 'tag', name: string): Promise<void> => {
    const ok = await confirmModal({ title: t('git.remote.deleteTitle'), body: t('git.remote.deleteBody'), code: `${remote}/${name}`, confirmLabel: t('git.confirm.delete'), cancelFocus: true })
    if (ok) await write(() => window.api.gitPanel.deleteRemoteRef(root, { remote, kind, name }))
  }
  const openTag = (start: string): void => setDialog({ kind: 'tag', at: { hash: start, label: whereOf(start) } })
  /** The Push dialog with one branch checked, to the remote it tracks or the default one. */
  const openPushFor = (row: GitBranchRow): void => {
    if (!status) return
    const remote = upstreamRemote(row.upstream, remoteNames) ?? defaultRemote(status, remoteNames)
    if (remote !== null) setDialog({ kind: 'push', initial: { remote, branches: [row.name] } })
  }
  // Merge, rebase, cherry-pick, revert and reset (G4, design §9): one question each, naming the agent sessions in the
  // folder in its footer. One that stops on conflicts opens the conflict list (write, above).
  /** The current branch, as the questions name it. */
  const here = status?.branch ?? 'HEAD'
  /** The agent sessions in the folder and what the write does to the work tree, for a question's footer. With sessions
   *  named, Enter cancels, as askPastAgents does. */
  const filesFooter = (): { footer?: string; cancelFocus?: boolean } => {
    const lines = discardFooter(agents, t)
    return lines !== undefined ? { footer: `${lines}\n${t('git.agent.askFiles')}`, cancelFocus: true } : {}
  }
  // Stash (G5a, design §10): apply and drop name the stash by its ref and hash, so a list that moved meanwhile changes
  // nothing (main answers moved)
  /** From the menu, the right column or a double click: one question, with a box that drops it after (a pop). */
  const applyStashQ = async (s: GitStash): Promise<void> => {
    if (writing || running !== null || operation !== null) return
    const answer = await confirmModalWithChoices({
      title: t('git.stash.applyTitle'),
      body: t('git.stash.applyBody'),
      code: `${s.ref}: ${s.message}`,
      choices: [{ id: 'drop', label: t('git.stash.dropAfter') }],
      ...filesFooter(),
      confirmLabel: t('git.confirm.apply')
    })
    if (answer.ok) {
      await write(() => window.api.gitPanel.applyStash(root, { ref: s.ref, hash: s.hash, drop: answer.checked.includes('drop') }), { noRetryAfterRefusal: true })
    }
  }
  /** Always asks, Enter keeping it: a dropped stash is hard to get back, and a session's work may be in it. */
  const dropStashQ = async (s: GitStash): Promise<void> => {
    const lines = agents.map((a) => t('git.agent.inStash', { name: a.name })).join('\n')
    const ok = await confirmModal({
      title: t('git.stash.dropTitle'),
      body: t('git.stash.dropBody'),
      code: `${s.ref}: ${s.message}`,
      ...(lines !== '' ? { footer: lines } : {}),
      confirmLabel: t('git.confirm.delete'),
      cancelFocus: true
    })
    if (ok) await write(() => window.api.gitPanel.dropStash(root, { ref: s.ref, hash: s.hash }), { noRetryAfterRefusal: true })
  }
  /** Stash 하고 전환, after a checkout git refused: every change into a stash, then the checkout again. Nothing is applied
   *  back after: the stash waits in the sidebar. */
  const stashSwitchTo = async (to: GitCheckoutRequest): Promise<void> => {
    if (!(await askPastAgents(agents, t, 'git.agent.askStash'))) return
    await write(
      async () => {
        const answer = await window.api.gitPanel.stashSwitch(root, { checkout: to, message: t('git.stash.switchMessage', { branch: to.branch }) })
        if (answer.ok) toast.info(t('git.stash.switched', { branch: to.branch }))
        return answer
      },
      { noRetryAfterRefusal: true }
    )
  }
  const subjectOf = (hash: string): string => hist.rows.find((r) => r.hash === hash)?.subject ?? ''
  const commitLine = (hash: string): string => `${hash.slice(0, 8)} ${subjectOf(hash)}`.trim()
  /** What a history row merges or rebases onto: a branch on it, or the commit. */
  const rowTarget = (hash: string): GitRefTarget => {
    const row = hist.rows.find((r) => r.hash === hash)
    return row ? mergeTargetOf(row, status?.branch ?? null, remoteNames) : { commit: hash }
  }
  /** After the reset dialog. A hard reset asks again, naming the files whose changes go (untracked ones the commit writes
   *  over among them) and how many commits leave the branch; with none, nothing is lost and it asks only past the agent
   *  sessions, as it still rewrites working files (design §11.2). Enter keeps everything. */
  const resetTo = async (hash: string, mode: GitResetMode): Promise<void> => {
    if (mode === 'hard') {
      const loss = await window.api.gitPanel.leaving(root, hash).catch(() => null)
      const question = hardResetQuestion(status, loss, here, t)
      if (question !== null) {
        const ok = await confirmModal({ ...question, ...filesFooter(), confirmLabel: t('git.confirm.reset'), cancelFocus: true })
        if (!ok) return
      } else if (!(await askPastAgents(agents, t, 'git.agent.askFiles'))) return
    }
    await write(() => window.api.gitPanel.reset(root, { hash, mode }))
  }
  const startMerge = async (target: GitRefTarget): Promise<void> => {
    const answer = await confirmModalWithChoices({
      title: t('git.merge.title'),
      body: t('git.merge.body', { target: here, source: targetLabel(target) }),
      choices: [{ id: 'noFf', label: t('git.merge.noFf') }],
      ...filesFooter(),
      confirmLabel: t('git.confirm.merge')
    })
    if (answer.ok) await write(() => window.api.gitPanel.merge(root, { target, noFf: answer.checked.includes('noFf') }))
  }
  const startRebase = async (target: GitRefTarget): Promise<void> => {
    const ok = await confirmModal({ title: t('git.rebase.title'), body: t('git.rebase.body', { target: here, onto: targetLabel(target) }), ...filesFooter(), confirmLabel: t('git.confirm.rebase') })
    if (ok) await write(() => window.api.gitPanel.rebase(root, target))
  }
  const cherryPickAt = async (hash: string): Promise<void> => {
    const ok = await confirmModal({ title: t('git.cherryPick.title'), body: t('git.cherryPick.body', { target: here }), code: commitLine(hash), ...filesFooter(), confirmLabel: t('git.confirm.cherryPick') })
    if (ok) await write(() => window.api.gitPanel.cherryPick(root, hash))
  }
  const revertAt = async (hash: string): Promise<void> => {
    const ok = await confirmModal({ title: t('git.revert.title'), body: t('git.revert.body', { target: here }), code: commitLine(hash), ...filesFooter(), confirmLabel: t('git.confirm.revert') })
    if (ok) await write(() => window.api.gitPanel.revert(root, hash))
  }
  /** The toolbar's 병합: what the selected row offers. With no commit picked, or HEAD's own row, it asks for a pick. */
  const mergeSelected = (): void => {
    if (sel?.kind !== 'commit' || sel.hash === status?.head) {
      toast.info(t('git.merge.pick'))
      return
    }
    void startMerge(rowTarget(sel.hash))
  }
  /** The bar's 계속. A rebase replays the commits left, which rewrites working files: it asks past the agent sessions. */
  const continueOp = async (): Promise<void> => {
    if (operation === null) return
    const kind = operation.kind
    if (kind === 'rebase' && !(await askPastAgents(agents, t, 'git.agent.askFiles'))) return
    const answer = await write(() => window.api.gitPanel.continueOperation(root, kind))
    if (answer.ok) void remindFlow('git.flow.resumeNow')
  }
  const abortOp = async (): Promise<void> => {
    if (operation === null) return
    const kind = operation.kind
    const ok = await confirmModal({ title: t('git.op.abortTitle'), body: t(ABORT_BODY[kind]), ...filesFooter(), confirmLabel: t('git.op.abortConfirm'), cancelFocus: true })
    if (!ok) return
    const answer = await write(() => window.api.gitPanel.abortOperation(root, kind))
    if (answer.ok) void remindFlow('git.flow.stillPending')
  }
  /** The bar's 건너뛰기, for the step it showed: main refuses it if the repository has moved on since. */
  const skipOp = async (): Promise<void> => {
    const stop = stopOf(operation)
    if (stop === null) return
    const ok = await confirmModal({ title: t('git.op.skipTitle'), body: t('git.op.skipBody'), ...filesFooter(), confirmLabel: t('git.op.skipConfirm'), cancelFocus: true })
    if (ok) await write(() => window.api.gitPanel.skipOperation(root, stop))
  }
  /** 해결됨으로 표시, as one write: a file that still holds conflict markers asks first, and Enter keeps it conflicted. */
  const markDone = (e: GitStatusEntry): Promise<GitWriteReply> =>
    write(async (): Promise<GitWriteReply> => {
      const first = await window.api.gitPanel.markResolved(root, { path: e.path, force: false })
      if (first.ok || first.reason !== 'markers') return first
      const ok = await confirmModal({ title: t('git.conflict.markersTitle'), body: t('git.conflict.markersBody'), code: e.path, confirmLabel: t('git.conflict.done'), cancelFocus: true })
      return ok ? window.api.gitPanel.markResolved(root, { path: e.path, force: true }) : CANCELLED
    })
  /** 내 것으로 or 저쪽 것으로, as one write, with the operation the panel shows (main maps the pick to git's side and
   *  refuses if another is in progress). A file changed by hand asks first, and Enter keeps it. */
  const takeSide = (e: GitStatusEntry, pick: 'mine' | 'other'): Promise<GitWriteReply> =>
    write(async (): Promise<GitWriteReply> => {
      const kind = operation?.kind ?? null
      const first = await window.api.gitPanel.resolveSide(root, { path: e.path, pick, kind, force: false })
      if (first.ok || first.reason !== 'edited') return first
      const ok = await confirmModal({ title: t('git.conflict.editedTitle'), body: t('git.conflict.editedBody'), code: e.path, confirmLabel: t(pick === 'mine' ? 'git.conflict.mine' : 'git.conflict.other'), cancelFocus: true })
      return ok ? window.api.gitPanel.resolveSide(root, { path: e.path, pick, kind, force: true }) : CANCELLED
    })
  /** A conflicted row's buttons: 내 것으로, 저쪽 것으로 or 해결됨으로 표시. */
  const resolveFile = (e: GitStatusEntry, how: 'mine' | 'other' | 'done'): void => {
    void (how === 'done' ? markDone(e) : takeSide(e, how))
  }
  const activate = (item: GitSideItem): void => {
    if (item.kind === 'branch' && !item.row.current) void checkoutRef({ branch: item.row.name })
    if (item.kind === 'remoteBranch' && remoteNames.includes(item.remote)) void checkoutRef({ remote: item.remote, branch: item.name })
    if (item.kind === 'stash') void applyStashQ(item.stash)
  }
  const MENU_LABEL: Record<GitMenuEntry['action'], MessageKey> = {
    checkout: 'git.menu.checkout',
    merge: 'git.menu.merge',
    rebase: 'git.menu.rebase',
    push: 'git.menu.push',
    rename: 'git.menu.rename',
    delete: 'git.menu.delete',
    pushTag: 'git.menu.pushTag',
    deleteRemote: 'git.menu.deleteRemote',
    applyStash: 'git.menu.applyStash',
    dropStash: 'git.menu.dropStash',
    fetchRemote: 'git.menu.fetchRemote',
    renameRemote: 'git.menu.renameRemote',
    removeRemote: 'git.menu.removeRemote',
    updateSubmodule: 'git.menu.updateSubmodule',
    openSubmodule: 'git.menu.openSubmodule',
    copySubmodulePath: 'git.menu.copySubmodulePath'
  }
  const runEntry = (item: GitSideItem, e: GitMenuEntry): void => {
    const remote = e.remote ?? ''
    if (item.kind === 'branch') {
      if (e.action === 'checkout') void checkoutRef({ branch: item.row.name })
      if (e.action === 'merge') void startMerge({ branch: item.row.name })
      if (e.action === 'rebase') void startRebase({ branch: item.row.name })
      if (e.action === 'push') openPushFor(item.row)
      if (e.action === 'rename') void renameBranchRow(item.row)
      if (e.action === 'delete') void deleteBranchRow(item.row)
    } else if (item.kind === 'submodule') {
      if (e.action === 'updateSubmodule') void updateSubmoduleRow(item.sub)
      if (e.action === 'openSubmodule') void openSubmoduleRow(item.sub)
      if (e.action === 'copySubmodulePath') window.api.clipboard.writeText(item.sub.path)
    } else if (item.kind === 'remote') {
      if (e.action === 'fetchRemote') void fetchOne(item.name)
      if (e.action === 'renameRemote') void renameRemoteNamed(item.name)
      if (e.action === 'removeRemote') void removeRemoteNamed(item.name)
    } else if (item.kind === 'remoteBranch') {
      if (e.action === 'checkout') void checkoutRef({ remote: item.remote, branch: item.name })
      if (e.action === 'merge') void startMerge({ remote: item.remote, branch: item.name })
      if (e.action === 'rebase') void startRebase({ remote: item.remote, branch: item.name })
      if (e.action === 'deleteRemote') void deleteOnRemote(remote, 'branch', item.name)
    } else if (item.kind === 'tag') {
      if (e.action === 'pushTag') void write(() => window.api.gitPanel.push(root, { remote, branches: [], tags: [item.name], force: false }))
      if (e.action === 'delete') void deleteTagNamed(item.name)
      if (e.action === 'deleteRemote') void deleteOnRemote(remote, 'tag', item.name)
    } else {
      if (e.action === 'applyStash') void applyStashQ(item.stash)
      if (e.action === 'dropStash') void dropStashQ(item.stash)
    }
  }
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null)
  const openSideMenu = (item: GitSideItem, x: number, y: number): void => {
    const items = sideMenu(item, remoteNames, { busy: operation !== null || noCommit }).map(
      (e): MenuItem => ({
        label: t(MENU_LABEL[e.action], e.remote !== undefined ? { remote: e.remote } : undefined),
        onSelect: () => runEntry(item, e),
        disabled: e.disabled === true,
        danger: e.action === 'delete' || e.action === 'deleteRemote' || e.action === 'dropStash' || e.action === 'removeRemote'
      })
    )
    // A remote's Fetch apart from what changes the remote itself, as board G5e 1 draws it
    if (item.kind === 'remote') items.splice(1, 0, 'separator')
    // A submodule's path apart from what acts on the submodule, as board G5e 2 draws it
    if (item.kind === 'submodule') items.splice(2, 0, 'separator')
    if (items.length > 0) setMenu({ x, y, items })
  }
  const ROW_LABEL: Record<GitRowEntry['action'], MessageKey> = {
    branchHere: 'git.menu.branchHere',
    tagHere: 'git.menu.tagHere',
    merge: 'git.menu.merge',
    rebase: 'git.menu.rebase',
    cherryPick: 'git.menu.cherryPick',
    revert: 'git.menu.revert',
    reset: 'git.menu.reset',
    interactiveRebase: 'git.menu.interactiveRebase',
    compare: 'git.menu.compare'
  }
  const runRow = (hash: string, action: GitRowEntry['action']): void => {
    const start = hash === status?.head ? 'HEAD' : hash
    if (action === 'branchHere') void createBranchAt(start)
    if (action === 'tagHere') openTag(start)
    if (action === 'merge') void startMerge(rowTarget(hash))
    if (action === 'rebase') void startRebase(rowTarget(hash))
    if (action === 'cherryPick') void cherryPickAt(hash)
    if (action === 'revert') void revertAt(hash)
    if (action === 'reset') setDialog({ kind: 'reset', hash })
    if (action === 'interactiveRebase') setDialog({ kind: 'irebase', base: hash, moved: 0 })
  }
  const openRowMenu = (hash: string, x: number, y: number, compareWith: string | null): void => {
    const items = rowMenu(hash, { head: status?.head ?? null, busy: operation !== null || noCommit, branch: (status?.branch ?? null) !== null, compareWith }).flatMap((e): MenuItem[] => {
      const item: MenuItem = {
        label: t(ROW_LABEL[e.action]),
        onSelect: () => (e.action === 'compare' && compareWith !== null ? setSel(compareOf(shownRows, compareWith, hash)) : runRow(hash, e.action))
      }
      return e.action === 'compare' ? ['separator', item] : [item]
    })
    setMenu({ x, y, items })
  }
  /** What Blame opens for a file row: null when the side has no such file (deleted, untracked) or nothing is committed. */
  const blameAt = (rev: string | 'working', path: string, gone: boolean): GitBlameTarget | null => (gone || noCommit ? null : { root, rev, path })
  /** A file row's right-click menu (design §10): its diff, its history or its blame. */
  const openFileMenu = (target: GitDiffTarget, x: number, y: number, blame: GitBlameTarget | null): void => {
    setMenu({
      x,
      y,
      items: [
        { label: t('git.fileMenu.diff'), onSelect: () => onOpenDiff(target) },
        { label: t('git.fileMenu.history'), disabled: noCommit, onSelect: () => openHistory(target.path) },
        { label: t('git.fileMenu.blame'), disabled: blame === null, onSelect: () => blame && onOpenBlame(blame) }
      ]
    })
  }
  const [focusAsk, setFocusAsk] = useState(0)
  const seenAsks = useRef(asks)
  useEffect(() => {
    const was = seenAsks.current
    seenAsks.current = asks
    if (asks.commit !== was.commit) {
      setSel({ kind: 'working' })
      // A frame later, so a commit box mounted by this selection sees the press
      requestAnimationFrame(() => setFocusAsk((n) => n + 1))
    }
    if (asks.discard !== was.discard) void discardPicked()
    if (asks.pull !== was.pull) void openPull()
    if (asks.push !== was.push) openPush()
    if (asks.fetch !== was.fetch) void askFetch()
    if (asks.branch !== was.branch) void createBranchAt(startPoint())
    if (asks.merge !== was.merge) mergeSelected()
    if (asks.stash !== was.stash && stashable) setDialog({ kind: 'stash' })
    if (asks.tag !== was.tag) openTag(startPoint())
    if (asks.flow !== was.flow) void openFlowMenu()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asks])

  if (failed)
    return (
      <div className="git-empty">
        <p className="git-note">{t('git.error.read')}</p>
        <button type="button" onClick={load}>
          {t('git.error.retry')}
        </button>
      </div>
    )

  const total = status?.total ?? 0
  let right: React.ReactNode = null
  if (sel?.kind === 'working' && status)
    right = (
      <WorkingChanges
        status={status}
        writing={writing || running !== null}
        onOpen={(e, side) => onOpenDiff({ root, side, path: e.path, ...(e.oldPath ? { oldPath: e.oldPath } : {}) })}
        onFileMenu={(e, side, x, y) =>
          openFileMenu({ root, side, path: e.path, ...(e.oldPath ? { oldPath: e.oldPath } : {}) }, x, y, blameAt('working', e.path, e.worktree === 'deleted' || (side === 'staged' ? e.index === 'deleted' : e.worktree === 'untracked')))
        }
        onStage={(paths) => void write(() => window.api.gitPanel.stage(root, paths))}
        onUnstage={(paths) => void write(() => window.api.gitPanel.unstage(root, paths))}
        onDiscard={(entries) => void discardFiles(entries)}
        onPicked={onPicked}
        onResolve={resolveFile}
        onEdit={(e) => onOpenFile(absPath(root, e.path))}
        canEdit={(p) => projectRoot !== null && inFolder(projectRoot, absPath(root, p))}
        footer={<CommitBox root={root} staged={workingLists(status).staged.length} headless={status.head === null} running={writing || running !== null} focusAsk={focusAsk} pushAfter={refs ? pushAfterCommit(status, refs) : null} onPush={async (req) => { await write(() => window.api.gitPanel.push(root, req)) }} onWritten={refresh} commit={(req) => window.api.gitPanel.commit(root, req)} amendInfo={() => window.api.gitPanel.amendInfo(root)} />}
      />
    )
  else if (sel?.kind === 'stash') {
    const shown = stashDetail?.hash === sel.hash ? stashDetail.value : 'loading'
    if (shown === 'loading') right = <p className="git-note">{t('git.details.loading')}</p>
    else if (shown === null) right = <p className="git-note">{t('git.error.read')}</p>
    else {
      const stash: GitStash = refs?.stashes.find((x) => x.hash === sel.hash) ?? { ref: sel.ref, hash: sel.hash, message: shown.message }
      right = (
        <StashDetails
          stash={stash}
          detail={shown}
          busy={writing || running !== null || operation !== null}
          onApply={() => void applyStashQ(stash)}
          onDrop={() => void dropStashQ(stash)}
          onSelectBase={selectTip}
          onOpenFile={(f, commit) => onOpenDiff({ root, side: { commit }, path: f.path, ...(f.oldPath ? { oldPath: f.oldPath } : {}) })}
          onFileMenu={(f, commit, x, y) => openFileMenu({ root, side: { commit }, path: f.path, ...(f.oldPath ? { oldPath: f.oldPath } : {}) }, x, y, blameAt(commit, f.path, f.status === 'deleted'))}
        />
      )
    }
  } else if (sel?.kind === 'compare') {
    const shown = cmp?.key === `${sel.from}..${sel.to}` ? cmp.value : 'loading'
    if (shown === 'loading') right = <p className="git-note">{t('git.details.loading')}</p>
    else if (shown === null) right = <p className="git-note">{t('git.error.read')}</p>
    else
      right = (
        <CompareDetails
          compare={shown}
          onSelect={(hash) => setSel({ kind: 'commit', hash })}
          onOpenFile={(f) => onOpenDiff({ root, side: { commit: shown.to, base: shown.from }, path: f.path, ...(f.oldPath ? { oldPath: f.oldPath } : {}) })}
          onFileMenu={(f, x, y) => openFileMenu({ root, side: { commit: shown.to, base: shown.from }, path: f.path, ...(f.oldPath ? { oldPath: f.oldPath } : {}) }, x, y, blameAt(shown.to, f.path, f.status === 'deleted'))}
        />
      )
  } else if (detail?.value === 'loading') right = <p className="git-note">{t('git.details.loading')}</p>
  else if (detail && detail.value === null) right = <p className="git-note">{t('git.error.read')}</p>
  else if (detail && detail.value)
    right = (
      <CommitDetails
        detail={detail.value}
        onSelectParent={selectCommit}
        onCopy={() => copy(detail.hash)}
        onOpenFile={(f) => onOpenDiff({ root, side: { commit: detail.hash }, path: f.path, ...(f.oldPath ? { oldPath: f.oldPath } : {}) })}
        onFileMenu={(f, x, y) => openFileMenu({ root, side: { commit: detail.hash }, path: f.path, ...(f.oldPath ? { oldPath: f.oldPath } : {}) }, x, y, blameAt(detail.hash, f.path, f.status === 'deleted'))}
        mark={historyOf !== null ? fileHist?.reply?.paths[detail.hash]?.path : undefined}
      />
    )

  // The bar over a search's matches or a file's commits
  let bar: React.ReactNode = null
  if (listed?.kind === 'search' && found)
    bar = (
      <div className="git-result-bar" role="status">
        <span>{found.reading && found.rows.length === 0 ? t('git.search.readingFor', { text: q }) : t('git.search.found', { text: found.text, count: listed.rows.length })}</span>
        <span className="git-faint">
          {t(search.content ? 'git.search.whereContent' : 'git.search.where')} · {t(scope === 'all' ? 'git.graph.scope.all' : 'git.graph.scope.current')}
        </span>
        {found.capped && <span className="git-faint">{t('git.search.capped', { count: GIT_SEARCH_MAX })}</span>}
        {found.reading && found.rows.length > 0 && <span className="git-faint">{t('git.search.reading')}</span>}
        {found.failed && <span className="git-result-failed">{t('git.search.failed')}</span>}
        {found.contentFailed && <span className="git-result-failed">{t('git.search.contentFailed')}</span>}
        <span className="git-spacer" />
        <button type="button" className="git-result-close" onClick={onClearSearch}>
          {t('git.search.clear')}
        </button>
      </div>
    )
  else if (listed?.kind === 'history' && fileHist)
    bar = (
      <div className="git-result-bar" role="status">
        <History size={13} className="git-result-icon" aria-hidden="true" />
        <span>{t('git.history.title')}</span>
        <span className="git-result-path" title={fileHist.path}>
          {fileHist.path}
        </span>
        {fileHist.reply ? (
          <span className="git-faint">{t('git.history.count', { count: fileHist.reply.rows.length })}</span>
        ) : fileHist.reading ? (
          <span className="git-faint">{t('git.search.reading')}</span>
        ) : (
          <span className="git-result-failed">{t('git.history.failed')}</span>
        )}
        {fileHist.reply?.capped && <span className="git-faint">{t('git.search.capped', { count: GIT_SEARCH_MAX })}</span>}
        <span className="git-spacer" />
        <button type="button" className="git-result-close" onClick={() => setHistoryOf(null)}>
          {t('git.history.close')}
        </button>
      </div>
    )

  return (
    <>
      {operation !== null && (
        <GitOperationBar
          operation={operation}
          conflicts={status ? workingLists(status).conflicted.length : 0}
          writing={writing || running !== null}
          onContinue={() => void continueOp()}
          onAbort={() => void abortOp()}
          onSkip={() => void skipOp()}
        />
      )}
      <div className="git-main">
        <ResizableColumn edge="right" storageKey="astera.git.sidebarW" def={190} min={140} max={360} label={t('git.resizeSidebar')} className="git-side-col">
          <GitSidebar
            statusTotal={total}
            refs={refs}
            view={sel?.kind === 'working' ? 'working' : sel?.kind === 'stash' ? 'stash' : 'history'}
            selectedStash={sel?.kind === 'stash' ? sel.hash : null}
            onFileStatus={() => setSel({ kind: 'working' })}
            onHistory={() => undefined}
            onTip={selectTip}
            onStash={(s) => setSel({ kind: 'stash', ref: s.ref, hash: s.hash })}
            onActivate={activate}
            onMenu={openSideMenu}
            onAddRemote={() => setDialog({ kind: 'remote' })}
            submodules={submodules}
            onOpenSubmodule={(s) => void openSubmoduleRow(s)}
          />
        </ResizableColumn>
        <GitGraph
          rows={shownRows}
          graph={listed !== null ? plainGraph : hist.graph}
          head={status?.head ?? null}
          statusTotal={total}
          selected={sel}
          onSelect={setSel}
          loading={listed !== null ? false : hist.loading}
          more={listed !== null ? false : hist.more}
          onNearEnd={loadMore}
          reveal={listed !== null ? null : reveal}
          shown={visible}
          scope={scope}
          onScope={chooseScope}
          onRowMenu={openRowMenu}
          plain={listed !== null}
          highlight={listed?.kind === 'search' ? found?.text : undefined}
          notes={listed?.kind === 'history' ? notes : undefined}
          bar={bar}
        />
        <ResizableColumn edge="left" storageKey="astera.git.detailW" def={330} min={240} max={560} label={t('git.resizeDetail')} className="git-detail-col">
          <section className="git-right" aria-label={t('git.details.label')}>
            {writeFailure && (
              <GitWriteError
                reply={writeFailure.reply}
                onRetry={writeFailure.again}
                onStashSwitch={writeFailure.switchTo !== undefined && total > 0 && operation === null ? () => void stashSwitchTo(writeFailure.switchTo!) : undefined}
                onDismiss={() => setWriteFailure(null)}
              />
            )}
            {right}
          </section>
        </ResizableColumn>
        {dialog?.kind === 'pull' && refs && (
          <GitPullDialog
            remotes={refs.remotes}
            initial={dialog.initial}
            agents={agents}
            onSubmit={(req) => {
              setDialog(null)
              void write(() => window.api.gitPanel.pull(root, req))
            }}
            onCancel={() => setDialog(null)}
          />
        )}
        {dialog?.kind === 'push' && refs && (
          <GitPushDialog
            refs={refs}
            initial={dialog.initial}
            agents={agents}
            onSubmit={(req) => {
              setDialog(null)
              void write(() => window.api.gitPanel.push(root, req))
            }}
            onCancel={() => setDialog(null)}
          />
        )}
        {dialog?.kind === 'tag' && (
          <GitTagDialog
            at={dialog.at}
            onSubmit={(tag) => {
              setDialog(null)
              void write(() => window.api.gitPanel.createTag(root, { name: tag.name, at: dialog.at.hash, message: tag.message }))
            }}
            onCancel={() => setDialog(null)}
          />
        )}
        {dialog?.kind === 'remote' && (
          <GitRemoteDialog
            taken={remoteNames}
            onSubmit={(req) => {
              setDialog(null)
              void write(() => window.api.gitPanel.addRemote(root, req))
            }}
            onCancel={() => setDialog(null)}
          />
        )}
        {dialog?.kind === 'flowSetup' && (
          <GitFlowSetupDialog
            branches={refs?.branches.map((b) => b.name) ?? []}
            remotes={refs?.remotes ?? []}
            current={status?.branch ?? null}
            found={dialog.found}
            onSubmit={(cfg) => {
              setDialog(null)
              void write(() => window.api.gitPanel.setupFlow(root, cfg), { noRetryAfterRefusal: true })
            }}
            onCancel={() => setDialog(null)}
          />
        )}
        {dialog?.kind === 'flowStart' && (
          <GitFlowStartDialog
            kind={dialog.start}
            config={dialog.config}
            onSubmit={(name) => {
              const kind = dialog.start
              setDialog(null)
              void startFlowNamed(kind, name)
            }}
            onCancel={() => setDialog(null)}
          />
        )}
        {dialog?.kind === 'flowFinish' && (
          <GitFlowFinishDialog
            finish={dialog.finish}
            config={dialog.config}
            agentLines={discardFooter(agents, t)}
            onSubmit={(req) => {
              setDialog(null)
              void runFinish(req)
            }}
            onCancel={() => setDialog(null)}
          />
        )}
        {dialog?.kind === 'reset' && (
          <GitResetDialog
            target={here}
            commit={{ hash: dialog.hash, subject: subjectOf(dialog.hash) }}
            agentLines={discardFooter(agents, t)}
            onSubmit={(mode) => {
              setDialog(null)
              void resetTo(dialog.hash, mode)
            }}
            onCancel={() => setDialog(null)}
          />
        )}
        {dialog?.kind === 'stash' && (
          <GitStashDialog
            onlyUntracked={status ? stashOnlyUntracked(status) : false}
            agents={agents}
            onSubmit={(req) => {
              setDialog(null)
              void write(() => window.api.gitPanel.stashSave(root, req), { noRetryAfterRefusal: true })
            }}
            onCancel={() => setDialog(null)}
          />
        )}
        {dialog?.kind === 'irebase' && (
          <GitRebaseDialog
            root={root}
            base={dialog.base}
            agents={agents}
            moved={dialog.moved}
            busy={writing}
            onSubmit={async (req) => {
              // The dialog stays while git runs: refused as moved, it reads the commits again and keeps the person's rows
              const answer = await write(() => window.api.gitPanel.interactiveRebase(root, req), { quiet: ['moved'] })
              setDialog((d) => (d?.kind !== 'irebase' ? d : !answer.ok && answer.reason === 'moved' ? { ...d, moved: d.moved + 1 } : null))
            }}
            onCancel={() => setDialog(null)}
          />
        )}
        {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
      </div>
    </>
  )
}
