import { useEffect, useRef, useState } from 'react'
import type { Account, HistoryEntry, ProjectSummary, ScheduleConfig, SessionKind, TranscriptPreview } from '../../../core/types'
import type { ExternalReviewer } from '../../../core/settings/externalReviewers'
import { ResumeDialog } from './ResumeDialog'
import { AccountSelect } from './AccountSelect'
import { AgentBadge, ProviderBadge } from './ProviderBadge'
import { agentStoreColorOf } from '../lib/agentAccounts'
import { assistantLabel } from '../lib/agentHistory'
import type { AgentTerminalTab } from '../lib/agentTerminals'
import type { AcpTabRef } from '../lib/acpSessions'
import { ResumeGlyph } from './ResumeGlyph'
import { isGhostAccountId } from '../../../core/accounts/ghostId'
import { confirmModal } from '../lib/confirm'
import { useI18n } from '../i18n/I18nProvider'
import { ContextMenu, type MenuItem } from './ContextMenu'
import * as hiddenProjects from '../lib/hiddenProjects'
import { ChevronDown, ChevronRight, RefreshCw } from 'lucide-react'
import { backdropProps } from '../lib/backdrop'

const PAGE = 50
const SEEN_KEY = 'cm.historySeen'
const SEEN_PRUNE_LIMIT = 500

function loadSeenMap(): Record<string, string> {
  try {
    const raw = JSON.parse(localStorage.getItem(SEEN_KEY) ?? '{}')
    return raw && typeof raw === 'object' ? raw : {}
  } catch {
    return {}
  }
}

/** "Still loading" for this panel — three dots bouncing in turn. Local to the history browser: the
 *  shared .loading-spinner stays what the rest of the app uses (a terminal overlay, a dialog's
 *  submit button, a row action), and those are not lists. Both lists here are, and they show it in
 *  the same place a row would be, so they say it the same way. */
function LoadingDots(): React.JSX.Element {
  return (
    <span className="loading-dots" aria-hidden="true">
      <i />
      <i />
      <i />
    </span>
  )
}

type ScanState = { active: boolean; done: number; total: number }

/** "Scanning Codex history… N/M" — shown while the codex rollout index reads the heads it does not
 *  know yet (a first start, or many new rollouts). The project list and an expansion both wait on it,
 *  so it sits at the top of the list rather than in one row. Exported for HistoryBrowser.test.ts. */
export function ScanStatus({ scan }: { scan: ScanState | null }): React.JSX.Element | null {
  const { t } = useI18n()
  if (!scan?.active) return null
  return (
    <li className="history-sentinel" role="status">
      {t('history.scan.codex', { done: scan.done, total: scan.total })}
    </li>
  )
}

/** One session row. An Antigravity or OpenCode conversation is drawn as a Claude/Codex row, its registration's colour and
 *  its agent's logo in the place of the account's colour dot and badge (it has no account). Exported for HistoryBrowser.test.ts. */
export function SessionRow({
  entry: e,
  account,
  agentColor,
  unread,
  onOpenPreview,
  onResume
}: {
  entry: HistoryEntry
  account: Account | undefined
  /** The colour of an agent's conversation: its registration's. Absent when it has none, and for a Claude/Codex row. */
  agentColor?: string
  unread: boolean
  onOpenPreview: () => void
  onResume: () => void
}): React.JSX.Element {
  const { t } = useI18n()
  return (
    <li
      className="session-row"
      title={`${e.title} · ${new Date(e.updatedAt).toLocaleString()}`}
      onClick={onOpenPreview}
    >
      {e.agent ? (
        <>
          <span className="color-dot" style={{ background: agentColor ?? '#888' }} />
          <AgentBadge kind={e.agent.kind} />
        </>
      ) : (
        <>
          {/* A ghost gets a hollow dot: its colour is a single grey, so colour alone would not separate
              it from a registered account that happens to be grey */}
          <span className={isGhostAccountId(e.accountId) ? 'color-dot ghost' : 'color-dot'} style={{ background: account?.color ?? '#888' }} />
          <ProviderBadge provider={account?.provider} />
        </>
      )}
      {unread && <span className="unread-dot" />}
      <span className="entry-title">{e.title}</span>
      <span className="entry-sub">
        {new Date(e.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
      </span>
      {/* Same ghost button as the worktree row actions — .icon-btn (28×28) is for panel header
          toolbars and is far too big inside a row */}
      <button
        className="ghost"
        title={t('history.entry.resume')}
        aria-label={t('history.entry.resume')}
        onClick={(ev) => {
          ev.stopPropagation() // the button is resume — stops propagation to the row click (preview)
          onResume()
        }}
      >
        <ResumeGlyph />
      </button>
    </li>
  )
}

/** A row's transcript, the window a row click opens: the same for every row, Claude, Codex or an agent's. Only the name the
 *  answers are said under is the row's own (`speaker`: Codex for a Codex row, the agent's for an agent row). Exported for
 *  HistoryBrowser.test.ts. */
export function TranscriptPreviewModal({
  preview,
  speaker,
  onClose
}: {
  preview: TranscriptPreview
  speaker: string
  onClose: () => void
}): React.JSX.Element {
  const { t } = useI18n()
  return (
    <div className="modal-backdrop" {...backdropProps(onClose)}>
      <div className="modal preview" onClick={(e) => e.stopPropagation()}>
        <h2>
          {t('history.entry.preview')} {preview.truncated && t('history.preview.truncated')}
        </h2>
        <div className="preview-scroll">
          {preview.messages.map((m, i) => (
            <p key={i} className={`msg ${m.role}`}>
              <b>{m.role === 'user' ? t('history.preview.me') : speaker}</b> {m.text}
            </p>
          ))}
        </div>
        <div className="row right">
          <button onClick={onClose}>{t('common.close')}</button>
        </div>
      </div>
    </div>
  )
}

/** One project row plus, when expanded, that project's session list (infinite scroll). Each row owns its own session paging state.
 *  Exported for HistoryBrowser.test.ts only — the row's first render is the whole of what that test
 *  pins, and it cannot be reached through HistoryBrowser (its own project list is empty until an
 *  effect fills it, and effects do not run under renderToStaticMarkup). */
export function ProjectRow({
  project,
  expanded,
  onToggle,
  accountId,
  refreshNonce,
  scrollRootRef,
  accountOf,
  agentColorOfEntry,
  isSeen,
  markSeen,
  onOpenPreview,
  onResume,
  onContextMenu
}: {
  project: ProjectSummary
  expanded: boolean
  onToggle: (projectPath: string) => void
  accountId: string
  refreshNonce: number
  scrollRootRef: React.RefObject<HTMLUListElement | null>
  accountOf: (id: string) => Account | undefined
  agentColorOfEntry: (e: HistoryEntry) => string | undefined
  isSeen: (e: HistoryEntry) => boolean
  markSeen: (e: HistoryEntry) => void
  onOpenPreview: (e: HistoryEntry) => void
  onResume: (e: HistoryEntry) => void
  onContextMenu: (x: number, y: number, projectPath: string) => void
}): React.JSX.Element {
  const { t } = useI18n()
  const [sessions, setSessions] = useState<HistoryEntry[]>([])
  const [total, setTotal] = useState(0)
  // Whether this project's first session page has ever arrived — the same two-meanings-of-empty
  // problem the project list solves one level up with its own `loaded`, and it was still here: an
  // empty `sessions` meant both "the page is in flight" and "this project has none", so expanding a
  // project showed "세션 없음" for the whole request and then swapped it for the list.
  // It never goes back to false, for the reason given up there: on a refresh or an account-filter
  // change the sessions already on screen stay until the new page replaces them, so there is no
  // empty state to cover.
  const [loaded, setLoaded] = useState(false)
  const reqToken = useRef(0)
  const fetchingRef = useRef(false)
  const sentinelRef = useRef<HTMLLIElement>(null)
  const sessionsLenRef = useRef(0)
  sessionsLenRef.current = sessions.length

  const loadMore = (): void => {
    if (fetchingRef.current || sessions.length >= total) return
    fetchingRef.current = true
    const token = reqToken.current
    void window.api.history
      .page({
        accountId: accountId || undefined,
        projectPath: project.projectPath,
        offset: sessions.length,
        limit: PAGE
      })
      .then((p) => {
        fetchingRef.current = false
        if (reqToken.current !== token) return // the window was swapped out in the meantime — ignore
        setSessions((prev) => {
          const seen = new Set(prev.map((e) => e.id))
          return [...prev, ...p.entries.filter((e) => !seen.has(e.id))]
        })
        setTotal(p.total)
      })
  }

  // On expand (and when the refresh nonce changes) re-query the first page at the current window size
  useEffect(() => {
    if (!expanded) return
    const token = ++reqToken.current
    void window.api.history
      .page({
        accountId: accountId || undefined,
        projectPath: project.projectPath,
        offset: 0,
        limit: Math.max(sessionsLenRef.current, PAGE)
      })
      .then((p) => {
        if (reqToken.current !== token) return
        setSessions(p.entries)
        setTotal(p.total)
        setLoaded(true)
      })
  }, [expanded, refreshNonce, accountId, project.projectPath])

  // Inner infinite scroll — the scroll root is the outer project list (.history-list)
  useEffect(() => {
    if (!expanded) return
    const sentinel = sentinelRef.current
    if (!sentinel) return
    const io = new IntersectionObserver(
      (ents) => {
        if (ents.some((en) => en.isIntersecting)) loadMore()
      },
      { root: scrollRootRef.current, rootMargin: '120px' }
    )
    io.observe(sentinel)
    return () => io.disconnect()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expanded, sessions.length, total])

  return (
    <li className="project-group">
      <div
        className="project-row"
        title={`${project.projectPath} · ${new Date(project.updatedAt).toLocaleString()}`}
        onClick={() => onToggle(project.projectPath)}
        onContextMenu={(ev) => {
          ev.preventDefault() // Electron의 기본 메뉴를 막고 앱 메뉴를 띄운다
          onContextMenu(ev.clientX, ev.clientY, project.projectPath)
        }}
      >
        <span className="project-chevron">{expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}</span>
        <span className="project-name">{project.name}</span>
        <span className="project-meta">
          {new Date(project.updatedAt).toLocaleString([], {
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit'
          })}
        </span>
      </div>
      {expanded && (
        <ul
          className="session-sublist"
          // Rail color = the account (or agent) color of that project's most recent session (while loading, or unknown, the CSS default line color)
          style={{ borderLeftColor: sessions[0] && (accountOf(sessions[0].accountId)?.color ?? agentColorOfEntry(sessions[0])) }}
        >
          {sessions.map((e) => (
            <SessionRow
              key={e.id}
              entry={e}
              account={accountOf(e.accountId)}
              agentColor={agentColorOfEntry(e)}
              unread={e.awaitingReply && !isSeen(e)}
              onOpenPreview={() => {
                markSeen(e)
                onOpenPreview(e)
              }} // clicking the row opens the preview — resuming is the button beside it
              onResume={() => onResume(e)} // markSeen happens inside resume
            />
          ))}
          {!loaded && (
            <li className="history-loading" role="status" aria-label={t('history.loading')}>
              <LoadingDots />
            </li>
          )}
          {loaded && sessions.length === 0 && (
            <li className="empty">{t('history.project.noSessions')}</li>
          )}
          {sessions.length < total && (
            <li ref={sentinelRef} className="history-sentinel">
              {t('history.loading')}
            </li>
          )}
        </ul>
      )}
    </li>
  )
}

export function HistoryBrowser({
  accounts,
  ghostAccounts,
  agentRegistrations,
  defaultSessionKind,
  tabProfileOf,
  onResume,
  onOpenAgentTerminal,
  agentSessions,
  onOpenAgentSession
}: {
  accounts: Account[]
  /** Unregistered sources, for display only. Kept apart from `accounts` so nothing here can be picked as
   *  a spawn or rolling target; accountOf() looks through both so dots, badges and the filter keep working. */
  ghostAccounts: Account[]
  /** The registered agents, for the colour of an Antigravity or OpenCode conversation. */
  agentRegistrations: readonly ExternalReviewer[]
  /** Passed straight to ResumeDialog — the Settings default the kind picker opens on. */
  defaultSessionKind: SessionKind
  /** The agent profile of an open tab that holds a conversation, for ResumeDialog to decide the profile it carries. */
  tabProfileOf: (conversationId: string) => string | undefined
  onResume: (
    entry: HistoryEntry,
    cwd: string,
    opts: {
      accountIds: string[]
      roll: boolean
      rollPrompt?: string
      slackNotify: boolean
      bypassPermissions?: boolean
      schedule?: ScheduleConfig
      agentProfileId?: string
      /** Another kind's account picked in 세션 이어하기 (release step 7, Task 6): a new session briefed by the row's continue
       *  memo, in place of a resume. */
      continueFrom?: { entryId: string }
    }
  ) => void
  /** An Antigravity or OpenCode conversation resumed, or any conversation continued in one of them: the new terminal's tab,
   *  opened as New Session opens one. */
  onOpenAgentTerminal: (tab: AgentTerminalTab) => void
  /** Whether this computer's Host holds agent sessions: an agent conversation's 대화 is offered while it does (round 3, R10). */
  agentSessions: boolean
  /** An Antigravity or OpenCode conversation resumed under 대화, or any conversation continued in one's chat: the new chat
   *  session's tab, opened as New Session opens one. */
  onOpenAgentSession: (tab: AcpTabRef) => void
}): React.JSX.Element {
  const { t } = useI18n()
  const [projects, setProjects] = useState<ProjectSummary[]>([])
  const [total, setTotal] = useState(0)
  // Whether the first project page has ever arrived. Without it an empty `projects` means two different
  // things — still loading, or genuinely nothing — and the list showed "기록 없음" for the whole first
  // fetch, which enumerates every account's project directories and reads each newest file's meta.
  // It never goes back to false: on an account-filter change or history:updated the previous list stays
  // on screen until the new one lands, so there is no empty state to cover and replacing a populated
  // list with a spinner would be a step backwards.
  const [loaded, setLoaded] = useState(false)
  const [accountFilter, setAccountFilter] = useState<string>('')
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [preview, setPreview] = useState<TranscriptPreview | null>(null)
  // The entry the preview shows: whose words its answers are
  const [previewEntry, setPreviewEntry] = useState<HistoryEntry | null>(null)
  const [resumingId, setResumingId] = useState<string | null>(null)
  // Account picker modal for resuming — opens after a row click has resolved the cwd
  const [pendingResume, setPendingResume] = useState<{ entry: HistoryEntry; cwd: string } | null>(null)
  const [seenMap, setSeenMap] = useState<Record<string, string>>(loadSeenMap)
  // Signal that makes the expanded projects re-pull their sessions on history:updated
  const [refreshNonce, setRefreshNonce] = useState(0)
  // 우클릭 메뉴는 한 번에 하나만 열려야 하므로 행이 아니라 여기에 둔다 (FileExplorer와 같은 구조)
  const [menu, setMenu] = useState<{ x: number; y: number; projectPath: string } | null>(null)
  const [hidden, setHidden] = useState<string[]>(() => hiddenProjects.list())
  const [scan, setScan] = useState<ScanState | null>(null)
  const previewReq = useRef<string | null>(null)
  const sentinelRef = useRef<HTMLLIElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const reqToken = useRef(0)
  const fetchingRef = useRef(false)
  const projectsLenRef = useRef(0)
  projectsLenRef.current = projects.length
  const accountFilterRef = useRef('')
  accountFilterRef.current = accountFilter
  const hiddenRef = useRef<string[]>(hidden)
  hiddenRef.current = hidden

  const accountOf = (id: string): Account | undefined =>
    accounts.find((a) => a.id === id) ?? ghostAccounts.find((a) => a.id === id)
  const agentColorOfEntry = (e: HistoryEntry): string | undefined => (e.agent && agentStoreColorOf(agentRegistrations, e.agent.kind, e.agent.home)) ?? undefined
  const isSeen = (e: HistoryEntry): boolean => seenMap[e.id] === e.updatedAt

  const markSeen = (e: HistoryEntry): void => {
    setSeenMap((prev) => {
      const next: Record<string, string> = { ...prev, [e.id]: e.updatedAt }
      const keys = Object.keys(next)
      if (keys.length > SEEN_PRUNE_LIMIT) {
        // Only trim the excess — drop the keys added longest ago first (by insertion order)
        for (const k of keys.slice(0, keys.length - SEEN_PRUNE_LIMIT)) delete next[k]
      }
      localStorage.setItem(SEEN_KEY, JSON.stringify(next))
      return next
    })
  }

  const loadFirstProjects = (acc: string, limit: number = PAGE): void => {
    const token = ++reqToken.current
    void window.api.history
      .projectsPage({ accountId: acc || undefined, offset: 0, limit, hiddenPaths: hiddenRef.current })
      .then((p) => {
        if (reqToken.current !== token) return // ignore a late response
        setProjects(p.projects)
        setTotal(p.total)
        setLoaded(true)
      })
  }

  const loadMoreProjects = (): void => {
    if (fetchingRef.current || projects.length >= total) return
    fetchingRef.current = true
    const token = reqToken.current
    void window.api.history
      .projectsPage({
        accountId: accountFilterRef.current || undefined,
        offset: projects.length,
        limit: PAGE,
        hiddenPaths: hiddenRef.current
      })
      .then((p) => {
        fetchingRef.current = false
        if (reqToken.current !== token) return
        setProjects((prev) => {
          const seen = new Set(prev.map((x) => x.projectPath))
          return [...prev, ...p.projects.filter((x) => !seen.has(x.projectPath))]
        })
        setTotal(p.total)
      })
  }

  useEffect(() => {
    loadFirstProjects('')
    return window.api.on('history:updated', () => {
      // Re-query the project window at its current size, and bump the nonce so the expanded projects re-pull their sessions
      const token = ++reqToken.current
      void window.api.history
        .projectsPage({
          accountId: accountFilterRef.current || undefined,
          offset: 0,
          limit: Math.max(projectsLenRef.current, PAGE),
          hiddenPaths: hiddenRef.current
        })
        .then((p) => {
          if (reqToken.current !== token) return
          setProjects(p.projects)
          setTotal(p.total)
          // Also settles the first load, not just a refresh of it: a transcript written while the mount
          // fetch is still in flight bumps reqToken here, which makes that fetch's own .then bail out.
          // Without this line the spinner would then never come down.
          setLoaded(true)
        })
      setRefreshNonce((n) => n + 1)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => window.api.on('history:scan', (e) => setScan(e.active ? e : null)), [])

  // 숨기기(이 화면)와 해제(설정 모달) 양쪽에서 들어온다. offset을 유지한 부분 갱신이 아니라 첫
  // 페이지부터 다시 받는다 — 목록에서 항목이 빠지면 그 뒤 offset이 전부 밀려 중복이나 누락이 생긴다
  useEffect(
    () =>
      hiddenProjects.subscribe(() => {
        const next = hiddenProjects.list()
        setHidden(next)
        hiddenRef.current = next // setState는 아직 커밋되지 않았고 아래 호출이 ref를 읽는다
        // Unhiding a row should not resurrect it already expanded — that would fire ProjectRow's
        // fetch-on-expand effect for a project the user only asked to make visible again
        setExpanded((prev) => {
          const nextSet = new Set([...prev].filter((p) => !next.includes(p)))
          return nextSet.size === prev.size ? prev : nextSet
        })
        // PAGE가 아니라 현재 로드된 창 크기를 요청한다 — 마운트·계정 필터 변경과 달리 이 경로는
        // 이미 여러 페이지를 스크롤해서 본 목록 중간 한 줄만 빠지는 경우라, PAGE로 자르면
        // 방금 보고 있던 나머지 행들이 통째로 사라진다 (history:updated 핸들러와 같은 이유)
        loadFirstProjects(accountFilterRef.current, Math.max(projectsLenRef.current, PAGE))
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  )

  useEffect(() => {
    const sentinel = sentinelRef.current
    if (!sentinel) return
    const io = new IntersectionObserver(
      (ents) => {
        if (ents.some((en) => en.isIntersecting)) loadMoreProjects()
      },
      { root: listRef.current, rootMargin: '120px' }
    )
    io.observe(sentinel)
    return () => io.disconnect()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projects.length, total])

  const toggle = (projectPath: string): void => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(projectPath)) next.delete(projectPath)
      else next.add(projectPath)
      return next
    })
  }

  const closePreview = (): void => {
    previewReq.current = null
    setPreview(null)
    setPreviewEntry(null)
  }

  const openPreview = (e: HistoryEntry): void => {
    previewReq.current = e.id
    void window.api.history.preview(e.id).then((p) => {
      if (previewReq.current === e.id) {
        setPreview(p)
        setPreviewEntry(e)
      }
    })
  }

  const resume = async (entry: HistoryEntry): Promise<void> => {
    if (entry.agent) {
      // An agent conversation continues only in its own folder: never the folder check and picker below. The resume
      // window says when the folder is gone, and nothing starts.
      markSeen(entry)
      setPendingResume({ entry, cwd: entry.projectPath })
      return
    }
    if (resumingId) return
    setResumingId(entry.id)
    markSeen(entry)
    try {
      let cwd = entry.projectPath
      if (!(await window.api.system.pathExists(cwd))) {
        // The cwd is gone → pick a new path. A confirmation modal breaks it up so the folder picker opens only after the explanation has been read
        const ok = await confirmModal({
          title: t('history.resume.folderMissingTitle'),
          body: t('history.resume.folderMissingBody', { cwd }),
          confirmLabel: t('history.resume.pickFolder')
        })
        if (!ok) return
        const picked = await window.api.system.pickFolder()
        if (!picked) return
        cwd = picked
      }
      setPendingResume({ entry, cwd }) // opens the account picker modal — onResume is called once it is confirmed
    } finally {
      setResumingId(null)
    }
  }

  const menuItemsFor = (projectPath: string): MenuItem[] => [
    { label: t('history.menu.hide'), onSelect: () => hiddenProjects.hide(projectPath) }
  ]

  return (
    <section className="history-panel">
      <header className="panel-header">
        <h2>{t('history.panel.title')}</h2>
        <div className="panel-actions">
          <AccountSelect
            className="history-account-filter"
            // Ghosts are filterable too — their sessions are in the list, so the filter has to be able to
            // reach them. suffixOf marks them instead of rewriting the label.
            accounts={[...accounts, ...ghostAccounts]}
            suffixOf={(a) => (isGhostAccountId(a.id) ? t('history.filter.deletedSuffix') : '')}
            value={accountFilter}
            allLabel={t('history.filter.allAccounts')}
            onChange={(v) => {
              setAccountFilter(v)
              setExpanded(new Set()) // reset the expansion when the filter changes
              loadFirstProjects(v)
            }}
          />
          <button title={t('history.refresh.tooltip')} onClick={() => void window.api.history.refresh()}>
            <RefreshCw size={14} />
          </button>
        </div>
      </header>
      <ul className="history-list" ref={listRef}>
        <ScanStatus scan={scan} />
        {projects.map((p) => (
          <ProjectRow
            key={p.projectPath}
            project={p}
            expanded={expanded.has(p.projectPath)}
            onToggle={toggle}
            accountId={accountFilter}
            refreshNonce={refreshNonce}
            scrollRootRef={listRef}
            accountOf={accountOf}
            agentColorOfEntry={agentColorOfEntry}
            isSeen={isSeen}
            markSeen={markSeen}
            onOpenPreview={openPreview}
            onResume={(e) => void resume(e)}
            onContextMenu={(x, y, projectPath) => setMenu({ x, y, projectPath })}
          />
        ))}
        {/* 첫 페이지가 오기 전에는 점 셋, 도착한 뒤에 비어 있으면 '기록 없음'. 두 상태를 가르지 않으면
            프로젝트 디렉터리를 훑는 동안 계속 '기록 없음'이 보인다. 글자는 없고 표시만 두므로 읽히는
            이름은 aria-label이 맡는다 (기존 history.loading 문구를 그대로 쓴다) */}
        {!loaded && (
          <li className="history-loading" role="status" aria-label={t('history.loading')}>
            <LoadingDots />
          </li>
        )}
        {loaded && projects.length === 0 && (
          <li className="empty">{t('history.panel.empty')}</li>
        )}
        {projects.length < total && (
          <li ref={sentinelRef} className="history-sentinel">
            {t('history.loading')}
          </li>
        )}
      </ul>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={menuItemsFor(menu.projectPath)}
          onClose={() => setMenu(null)}
        />
      )}
      {preview && (
        <TranscriptPreviewModal
          preview={preview}
          speaker={previewEntry ? assistantLabel(previewEntry, accountOf(previewEntry.accountId)?.provider) : 'Claude'}
          onClose={closePreview}
        />
      )}
      {pendingResume && (
        <ResumeDialog
          entry={pendingResume.entry}
          cwd={pendingResume.cwd}
          accounts={accounts}
          defaultSessionKind={defaultSessionKind}
          ghostAccounts={ghostAccounts}
          tabProfileId={tabProfileOf(pendingResume.entry.sessionId)}
          onConfirm={(opts) => {
            onResume(pendingResume.entry, pendingResume.cwd, opts)
            setPendingResume(null)
          }}
          onCancel={() => setPendingResume(null)}
          onOpenAgentTerminal={(tab) => {
            setPendingResume(null)
            onOpenAgentTerminal(tab)
          }}
          agentSessions={agentSessions}
          onOpenAgentSession={(tab) => {
            setPendingResume(null)
            onOpenAgentSession(tab)
          }}
        />
      )}
    </section>
  )
}
