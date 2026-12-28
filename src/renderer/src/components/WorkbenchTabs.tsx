import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { SandboxKind, SessionKind } from '../../../core/types'
import { resolveFileIcon } from '../../../core/files/icons'
import type { KubeFileKind } from '../../../core/kube/types'
import { displayContextName } from '../../../core/kube/contextName'
import { useI18n } from '../i18n/I18nProvider'
import { AgentBadge } from './ProviderBadge'
import { FileIcon } from './FileIcon'
import { FileDiff, Film, Globe, Image as ImageIcon, MessageSquare, Monitor, Repeat, ScrollText, Shield, Terminal } from 'lucide-react'
import { SidebarIcon } from './SidebarIcon'
import type { SidebarIconName } from '../../../core/plugins/sidebarIcons'
import { SandboxMarker } from './SandboxMarker'
import type { AgentBadgeKind } from '../lib/agentStatusBar'
import { endRenameOnce } from '../lib/renameOnce'
import { renamesOnDoubleClick, scrollThumb, tabFloor, wheelShift } from './tabStrip'

/** File viewer tab. Renderer-only — unlike sessions, main is not involved. id = `file:${path}`.
 *  (FileTabs.tsx가 이 탭 줄로 대체되면서 타입만 여기로 옮겨 왔다) */
export interface FileTab {
  id: string
  path: string
  title: string
  /** 이 파일이 열릴 때의 트리 루트. 활성 탭이 이 탭일 때 트리가 이 프로젝트를 보여준다.
   *  경로에서 유추하지 않는 이유는 프로젝트가 서로의 하위 디렉터리일 수 있기 때문이다 */
  projectRoot: string
}

/** How It Works record detail tab. Same shape as FileTab and carries projectRoot for the same
 *  reason — a `record:<id>` tab id cannot hold the project, so without this record, currentProject
 *  falls back to the wrong place (last remembered) while this tab is active, and the tab disappears
 *  from the bar the moment another project is picked. The title comes from here too: understanding
 *  only ever holds the currently open project's data, so looking up the name there alone would strip
 *  the title from any tab belonging to a different project. */
export interface RecordTab {
  id: string
  recordId: string
  title: string
  /** 이 탭이 열릴 때의 프로젝트 루트. 활성 탭이 이 탭일 때 앱이 이 프로젝트를 보여준다 */
  projectRoot: string
}

/** A forward a remote tab uses: what it leads to on the remote, and the port on this computer it listens on. */
export interface TabForward {
  forwardId: string
  target: string
  port: number
  local: number
  ipv6: boolean
}

/** What makes a preview tab a remote one (remote preview design §7.5): the Runtime whose loopback address it shows, and
 *  the ssh forward it shows it through. */
export interface RemoteTabPart {
  runtimeId: string
  runtimeName: string
  /** The remote project the address was opened from, when it was opened from one. */
  root?: { projectId: string; projectName: string; path: string }
  /** What the forward leads to on the remote: `localhost` or a literal `127.x.y.z`, and the port there. */
  target: string
  port: number
  /** null while a restored tab is held: nothing is forwarded yet. */
  forwardId: string | null
  /** The port on this computer the forward listens on; the tab's own addresses are the loopback ones on it. */
  local: number | null
  /** Whether the forward listens on `[::1]` here too. */
  ipv6: boolean
  /** The forwards its page was on before this one (a page's move to another open port stays in the tab): the tab uses
   *  them until it closes, so the way back in its history leads to a forward and never to this computer's port. Never
   *  saved. */
  held?: TabForward[]
}

/** Preview tab. Renderer-only, like FileTab; `id` is `browser:<uuid>` (core/panes/tabId's browserTab). */
export interface BrowserTab {
  id: string
  /** The current address — updated from the page's own navigation events, so the address bar and the
   *  reuse rule in App's openBrowserTab see where the tab actually is, not where it started. */
  url: string
  /** Page title. The chip and the toolbar fall back to `host:port` while it is empty. */
  title: string
  /** The project this tab belongs to. Same role, same reason as FileTab.projectRoot. */
  projectRoot: string
  /** Set by auto-open: the run whose server this tab is waiting for. While that run is live a
   *  connection-refused load means "not up yet" and is retried; cleared on the first finished load. */
  awaitRunId?: string
  /** Set when this tab is a session's agent browser. Absent on every tab the user opened. The tab is
   *  found by this, never by URL: an agent's second `open` moves this tab rather than making one. */
  agentSessionId?: string
  /** The partition this agent tab was opened in (main chooses it by the session's sandbox, core/preview/guards.ts). Absent: the
   *  person's preview partition. */
  partition?: string
  /** Set when the tab shows a remote computer's address. Its `url` is then the address on this computer the forward
   *  listens on; `projectRoot` is '' (it belongs to no folder here). Never together with `agentSessionId`. */
  remote?: RemoteTabPart
}

/** A plugin's panel tab (Phase 2 step 3). Renderer-only, like BrowserTab; `id` is `plugin:<pluginId>:<panelId>`
 *  (core/panes/tabId's pluginTab), which names the panel but not how to draw it while it is held, nor its project. One the
 *  panel opened for one thing (plugin results in tabs) has that thing's `key` in its id too. */
export interface PluginPanelTabInfo {
  id: string
  pluginId: string
  panelId: string
  /** The key its panel opened it under; absent for the panel's own tab. */
  key?: string
  /** The panel's title as the plugin's manifest wrote it, or the one its panel gave a keyed tab. */
  title: string
  /** Dimmed after a keyed tab's title; its plugin's name without one. */
  hint?: string
  /** What a keyed tab is for, JSON text its page reads, and the file it was opened for: told to main, kept for a restart. */
  data?: string
  file?: string
  /** What it was asked for again before its page loaded, which that page is then told; never saved. */
  asked?: string
  /** It wears the remote band now (lib/pluginRemote.ts): found as it is drawn, never saved. */
  remoteBand?: boolean
  /** The plugin's display name, or its id. */
  pluginName: string
  /** The project the panel was opened in, which its page may ask for; `''` for none. */
  projectRoot: string
  /** The icon its tab wears, from the plugin's sidebar views (plugin rail icons); found from the plugin list each time,
   *  never saved with the layout. */
  icon?: SidebarIconName
}

/** The tabs shown on one pane's tab bar. Draws file tabs, session tabs and record tabs in one row.
 *
 *  Each kind marks itself differently — a session tab carries the account color, a busy spinner and a
 *  rolling indicator; a file tab carries its extension icon, a dirty dot and a name disambiguator; a
 *  record tab carries a status glyph. Order is whatever was received: which kind sits where is decided
 *  by the tree (the pane's tabIds), not by this component. */
export type WorkbenchTab =
  | {
      tabId: string
      kind: 'file'
      path: string
      title: string
      /** 같은 이름의 파일이 다른 탭에도 열려 있을 때만 채워진다 (core/files/tabLabel.ts) */
      hint: string | null
      dirty: boolean
      /** What the Kubernetes classifier says about this YAML file; absent until answered or for other files */
      kubeKind?: KubeFileKind
      /** A server file's Runtime name, drawn as a chip (remote workspace screens design §2.5); absent for this computer's */
      server?: string
    }
  | {
      tabId: string
      kind: 'session'
      sessionId: string
      title: string
      color: string
      busy: boolean
      exited: boolean
      /** 계정 롤링 체인의 툴팁. 롤링이 걸려 있지 않으면 null — 계정 목록은 PaneGrid가 갖고 있으므로
       *  문구를 거기서 만들어 넘긴다 */
      rollTooltip: string | null
      /** The agent profile the session was started from, as a line for the tab's tooltip; null without one. */
      profileTooltip: string | null
      /** The session's protection (SessionInfo.sandboxKind, sandbox design §6), as its manager set it: the tab shows a
       *  marker, titled for what it is. Absent outside the sandbox. */
      sandboxKind?: SandboxKind
      /** A session on a paired Runtime (Phase 9b): its title is the Runtime's, so it is not renamed here. */
      remote?: boolean
      /** A double-click and the tab menu rename it: a local Claude or Codex session's tab, and an Antigravity or OpenCode
       *  session's, terminal or chat (release step 7). Absent or false: not renamed here (a Runtime's session). */
      renamable?: boolean
      /** Its agent's logo, drawn after the dot in `color`: an Antigravity, OpenCode or registered agent's session. Absent for
       *  a Claude or Codex one, null while the agent is not known. */
      logo?: AgentBadgeKind | null
      /** The declared agent a 'plugin' logo is of, by its key. Absent for any other logo. */
      logoAgentId?: string
      /** The session waits on the person for a permission or an answer (an agent terminal session, S5b Task 9): a mark
       *  in the dot's place, titled for what it waits on. Absent or null otherwise. */
      needsYou?: 'permission' | 'question' | null
    }
  | {
      tabId: string
      kind: 'browser'
      url: string
      title: string
      /** The page is loading — the chip spins, the way a busy session's does. */
      loading: boolean
      /** A script is running in this tab's session. Separate from `loading`, which is also true for
       *  an ordinary page load of an agent tab: keyed off the tab alone, the spinner's tooltip said
       *  the agent was driving a page the user had just reloaded themselves. */
      agentRunning: boolean
      /** Set when this tab is a session's agent browser — draws the "agent" tag. */
      agentSessionId?: string
      /** The tab is in a sandboxed session's own partition: draws the shield beside the agent tag. */
      agentSandboxed?: boolean
      /** A remote preview tab (remote preview design §7.5): the chip's label, its Runtime's name, and what the tab's
       *  tooltip says above the address ("build-box 의 localhost:5173"). */
      server?: string
      serverTitle?: string
    }
  | {
      tabId: string
      kind: 'app'
      sessionId: string
      /** The session's title: the mirror belongs to that session. */
      title: string
      /** A script is running in the workspace: the chip spins. */
      running: boolean
      /** The desktop still exists. */
      open: boolean
    }
  | {
      tabId: string
      kind: 'media'
      /** The file shown — the tab id carries it (core/panes/tabId's mediaTab), so there is no record */
      path: string
      title: string
      video: boolean
      /** A remote video or image (remote render and outputs design §7.2): its Runtime's name, drawn as a chip; `path`
       *  is then the file's path from its project's root. */
      server?: string
      /** What the tooltip says above the path, when it is more than the Runtime's name. */
      serverTitle?: string
    }
  | {
      tabId: string
      kind: 'kube'
      /** `<Kind> <name>` (kube cluster view spec 4.6, board B). */
      title: string
      /** The object's kubeconfig context, whole: the tab shows its short name dimmed after the title, the tooltip all of it. */
      context: string
    }
  | {
      tabId: string
      kind: 'git'
      /** The file name (git panel design §6). */
      title: string
      /** The side, dimmed after the title: a commit's short hash, 작업 중 or 스테이징됨. */
      side: string
      /** The file's path in its work tree, for the tooltip. */
      path: string
      /** A blame tab (design §10) rather than a diff: its own glyph. */
      blame?: true
      /** A server change's diff (remote workspace screens design §2.7): its Runtime's name, drawn as a chip */
      server?: string
    }
  | {
      tabId: string
      kind: 'plugin'
      /** The panel's title as its plugin wrote it. */
      title: string
      /** Its plugin's name: dimmed after the title, and in the tooltip. */
      pluginName: string
      /** Dimmed after the title in the name's place, for a tab its panel opened for one thing (a table's database). */
      hint?: string
      /** The icon its plugin's sidebar view names; the puzzle without one. */
      icon?: string
    }
  | {
      tabId: string
      kind: 'record'
      recordId: string
      title: string
      /** Status glyph. CSS is not what decides its colour — only the shape is passed here.
       *  **null means "the current status is unknown"** — true of a record tab from another project.
       *  The glyph slot is then left empty (better than drawing the wrong status). */
      glyph: string | null
      /** That glyph's colour (a theme token). PaneGrid pulls it from UnderstandingIcons'
       *  RECORD_GLYPH_COLOR. */
      glyphColor: string | null
      /** Spinning or not — decided by whether PaneGrid finds the record's status to be `generating`. */
      glyphSpins: boolean
    }

/** 페인 하나의 탭 줄.
 *
 *  드래그·`+` 버튼·컨텍스트 메뉴·포커스 밑줄은 SessionTabs가 갖고 있던 것을 그대로 옮겨 온 것이다.
 *  드래그가 실어 나르는 값은 종류와 무관한 탭 id다 — 파일 탭도 세션 탭과 똑같이 끌 수 있고, 받는 쪽은
 *  그 값을 그대로 트리 연산에 넘긴다. */
export function WorkbenchTabs({
  tabs,
  activeTabId,
  focused,
  newDisabled,
  onSelect,
  onClose,
  onNew,
  onContextMenu,
  onDragTabChange,
  draggingTabId,
  onDropTabInBar,
  renamingTabId,
  onRenameStart,
  onRenameEnd,
  activeSession
}: {
  tabs: WorkbenchTab[]
  activeTabId: string | null
  /** 이 페인이 포커스를 갖고 있는가. 계정 색 밑줄은 여기에만 붙는다 — 모든 페인의 활성 탭에 똑같이
   *  두면 탭 줄만 보고서는 어디에 타이핑되는지 알 수 없다 */
  focused: boolean
  newDisabled?: boolean
  onSelect: (tabId: string) => void
  onClose: (tabId: string) => void
  onNew: () => void
  /** 탭 우클릭 — 종류를 가리지 않고 탭 id와 화면 좌표를 넘긴다. 메뉴를 그리는 것은 App이다 */
  onContextMenu: (tabId: string, x: number, y: number) => void
  /** 드래그 중인 탭 id (끝나면 null). PaneGrid의 드롭 미리보기가 이 값을 본다 */
  onDragTabChange: (tabId: string | null) => void
  /** 드래그 중인 탭 id (App이 소유). 로컬 dragId만으로는 다른 페인에서 시작된 드래그를 받을 수 없다 */
  draggingTabId: string | null
  /** 이 탭 줄에 떨어뜨렸다. insertBefore는 이 페인 tabIds 기준 0..length (core/reorder 규약) */
  onDropTabInBar: (tabId: string, insertBefore: number) => void
  /** 지금 이름을 고치고 있는 탭 (없으면 null). App이 갖는다 — 우클릭 메뉴에서도 시작되므로 */
  renamingTabId: string | null
  /** 이름 고치기를 시작한다. 세션 탭에만 붙는다 — 파일 탭의 라벨은 파일 이름이다 */
  onRenameStart: (tabId: string) => void
  /** 끝났다. title이 null이면 취소, 아니면 그 값으로 확정한다 */
  onRenameEnd: (tabId: string, title: string | null) => void
  /** Which kind of session this pane's active tab is, or null for a file, browser or record tab —
   *  which is what keeps the badge off screen there. PaneGrid computes it (parseTab is its own);
   *  this component only draws what it is handed. */
  activeSession: { kind: SessionKind } | null
}): React.JSX.Element {
  const { t } = useI18n()
  // 드래그 중인 탭과 드롭 표시 위치(insertBefore ∈ [0, n]) — 드래그하는 동안만 쓰는 상태
  const [dragId, setDragId] = useState<string | null>(null)
  /** Which rename already ended (audit UI-2), cleared when a rename begins. */
  const renameEnd = useRef({ ended: null as string | null })
  const [dropAt, setDropAt] = useState<number | null>(null)
  const stripRef = useRef<HTMLDivElement>(null)
  /** 탭마다 줄어들 수 있는 최소 너비(px). 이름 말고는 그대로, 이름은 절반까지 (tabFloor) */
  const [floors, setFloors] = useState<Record<string, number>>({})

  // 렌더링마다 다시 잰다 — 이름이 바뀌거나 탭이 늘고 줄면 최소 너비도 바뀐다. 잰 값은 탭이 지금 얼마나
  // 눌려 있는지와 상관이 없어서(tabFloor), 저장한 뒤 다시 재도 같은 값이 나오고 거기서 멈춘다.
  // 탭의 너비 자체는 쓰지 않는다: 줄지 않는 부분보다 좁아진 탭은 내용이 밖으로 넘친 채라 실제보다 작게 잰다
  useLayoutEffect(() => {
    const strip = stripRef.current
    if (!strip) return
    const next: Record<string, number> = {}
    let changed = false
    for (const el of strip.querySelectorAll<HTMLElement>(':scope > .tab')) {
      const id = el.dataset.tabId as string
      // 이름을 고치는 동안은 입력칸이 이름 자리에 있어서 잴 이름이 없다 — 고치기 전의 값을 그대로 둔다
      let floor: number | undefined = floors[id]
      if (el.querySelector('.tab-title')) {
        const css = getComputedStyle(el)
        const parts = [...el.children]
        const name = parts.filter((part) => part.matches('.tab-title, .tab-hint'))
        let fixed =
          (parts.length - 1) * parseFloat(css.columnGap) +
          parseFloat(css.paddingLeft) + parseFloat(css.paddingRight) +
          parseFloat(css.borderLeftWidth) + parseFloat(css.borderRightWidth)
        for (const part of parts) if (!name.includes(part)) fixed += part.getBoundingClientRect().width
        floor = tabFloor(fixed, name.map((part) => part.scrollWidth))
      }
      if (floor === undefined) continue
      next[id] = floor
      if (floors[id] !== floor) changed = true
    }
    // 닫힌 탭의 값은 next 에 없다 — 개수가 다르면 그것을 지우러 한 번 더 저장한다
    if (changed || Object.keys(next).length !== Object.keys(floors).length) setFloors(next)
  })

  // 탭이 많으면 탭 줄이 옆으로 스크롤된다. 새로 연 탭이나 고른 탭이 줄 밖에 있으면 보이는 자리로 데려온다
  useEffect(() => {
    stripRef.current?.querySelector(':scope > .tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [activeTabId])

  // React 의 onWheel 로 받지 않는다 — React 는 wheel 을 passive 로 달아서 preventDefault 가 듣지 않는다
  useEffect(() => {
    const strip = stripRef.current
    if (!strip) return
    const onWheel = (e: WheelEvent): void => {
      const shift = wheelShift(e.deltaX, e.deltaY, strip.scrollWidth > strip.clientWidth)
      if (shift === null) return
      e.preventDefault()
      strip.scrollLeft += shift
    }
    strip.addEventListener('wheel', onWheel, { passive: false })
    return () => strip.removeEventListener('wheel', onWheel)
  }, [])

  const endDrag = (): void => {
    setDragId(null)
    setDropAt(null)
    onDragTabChange(null)
  }

  // 지나가는 탭의 인덱스에서, 포인터의 x가 어느 쪽 절반인지가 insertBefore(k 또는 k+1)를 정한다
  const overTab = (e: React.DragEvent, index: number): void => {
    if (!draggingTabId) return
    e.preventDefault() // allows the drop
    const rect = e.currentTarget.getBoundingClientRect()
    const after = e.clientX > rect.left + rect.width / 2
    setDropAt(after ? index + 1 : index)
  }

  const commitDrop = (e: React.DragEvent): void => {
    e.preventDefault()
    const tabId = e.dataTransfer.getData('text/plain') || draggingTabId
    const at = dropAt
    endDrag()
    if (tabId && at !== null) onDropTabInBar(tabId, at)
  }

  return (
    <>
    <div
      ref={stripRef}
      className="tabs"
      onDragOver={(e) => {
        if (!draggingTabId) return
        e.preventDefault()
        // 탭에서 올라온 dragover는 무시한다 — overTab이 이미 정확한 위치를 정했다. 컨테이너 자신이
        // 대상일 때(탭 사이의 빈 공간)만 맨 끝으로 정한다
        if (e.target === e.currentTarget) setDropAt(tabs.length)
      }}
      onDrop={commitDrop}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
        setDropAt(null) // 탭 줄을 벗어났다 — 페인의 드롭 미리보기가 이어받는다
      }}
    >
      {tabs.map((tab, index) => (
        <div
          key={tab.tabId}
          data-tab-id={tab.tabId}
          className={
            `tab ${tab.kind === 'file' ? 'file-tab' : ''}` +
            `${tab.tabId === activeTabId ? ' active' : ''}` +
            `${tab.kind === 'session' && tab.exited ? ' exited' : ''}` +
            `${tab.tabId === dragId ? ' dragging' : ''}` +
            `${dropAt === index ? ' drop-before' : ''}` +
            `${dropAt === index + 1 ? ' drop-after' : ''}`
          }
          style={{
            minWidth: floors[tab.tabId],
            boxShadow:
              focused && tab.tabId === activeTabId
                ? // 파일 탭에는 계정 색이 없으므로 강조색을 쓴다
                  `inset 0 calc(-1 * var(--marker-w)) 0 ${tab.kind === 'session' ? tab.color : 'var(--accent)'}`
                : undefined
          }}
          title={
            tab.kind === 'file' && tab.server !== undefined
              ? `${tab.server}\n${tab.path}`
              : tab.kind === 'media' && tab.server !== undefined
              ? `${tab.serverTitle ?? tab.server}\n${tab.path}`
              : tab.kind === 'file' || tab.kind === 'media'
              ? tab.path
              : tab.kind === 'browser'
                ? tab.server !== undefined
                  ? `${tab.serverTitle ?? tab.server}\n${tab.url}`
                  : tab.url
                : tab.kind === 'kube'
                  ? `${tab.title}
${tab.context}`
                  : tab.kind === 'plugin'
                    ? [tab.title, tab.hint, tab.pluginName].filter(Boolean).join('\n')
                  : tab.kind === 'git'
                    ? `${tab.path}
${tab.side}`
                  : tab.kind === 'session' && tab.profileTooltip !== null
                    ? `${tab.title}
${tab.profileTooltip}`
                    : tab.title
          }
          // 이름을 고치는 동안은 끌 수 없다 — 입력칸 안에서 글자를 끄는 것이 탭 이동이 되어 버린다
          draggable={renamingTabId !== tab.tabId}
          onClick={() => onSelect(tab.tabId)}
          // 세션 탭에만. 파일 탭의 라벨은 파일 이름이라 여기서 바꿀 것이 아니다
          onDoubleClick={renamesOnDoubleClick(tab) ? () => onRenameStart(tab.tabId) : undefined}
          onContextMenu={(e) => {
            e.preventDefault()
            onContextMenu(tab.tabId, e.clientX, e.clientY)
          }}
          onDragStart={(e) => {
            setDragId(tab.tabId)
            setDropAt(null)
            e.dataTransfer.effectAllowed = 'move'
            // 어떤 환경은 dragstart에 데이터가 실려야 드래그를 시작한다
            e.dataTransfer.setData('text/plain', tab.tabId)
            onDragTabChange(tab.tabId) // 페인 드롭 미리보기용
          }}
          onDragOver={(e) => overTab(e, index)}
          onDrop={commitDrop}
          onDragEnd={endDrag}
        >
          {tab.kind === 'file' ? (
            <FileIcon {...resolveFileIcon(tab.title, tab.kubeKind)} />
          ) : tab.kind === 'browser' ? (
            tab.loading ? (
              <span className="tab-dot busy bp-tab-busy" title={tab.agentRunning ? t('preview.agent.running') : undefined} />
            ) : (
              <span className="tab-glyph" aria-hidden="true">
                <Globe size={11} />
              </span>
            )
          ) : tab.kind === 'app' ? (
            tab.running ? (
              <span className="tab-dot busy bp-tab-busy" title={t('workspace.tab.running')} />
            ) : (
              <span className="tab-glyph" aria-hidden="true">
                <Monitor size={11} />
              </span>
            )
          ) : tab.kind === 'media' ? (
            <span className="tab-glyph" aria-hidden="true">
              {tab.video ? <Film size={11} /> : <ImageIcon size={11} />}
            </span>
          ) : tab.kind === 'kube' ? (
            <FileIcon id="kubernetes" tone="blue" />
          ) : tab.kind === 'git' ? (
            <span className="tab-glyph" aria-hidden="true">
              {tab.blame ? <ScrollText size={11} /> : <FileDiff size={11} />}
            </span>
          ) : tab.kind === 'plugin' ? (
            <span className="tab-glyph" aria-hidden="true">
              <SidebarIcon name={tab.icon} size={11} />
            </span>
          ) : tab.kind === 'record' ? (
            // Same glyph as the sidebar row's .hiw-g — the same record must not wear two different
            // labels in two places. When the status is unknown, no span is left either — an empty
            // one would leave a gap that pushes the title over.
            tab.glyph !== null && (
              <span
                className="tab-glyph"
                style={{ color: tab.glyphColor ?? undefined }}
                aria-hidden="true"
              >
                {tab.glyphSpins ? <span className="hiw-spin">{tab.glyph}</span> : tab.glyph}
              </span>
            )
          ) : tab.needsYou && !tab.exited ? (
            // Waiting on the person: the warning colour, in the dot's place, so it reads at a glance among the tabs
            <span
              className="tab-dot needs-you"
              title={t(tab.needsYou === 'permission' ? 'agentTerminal.needs.permission' : 'agentTerminal.needs.question')}
              role="img"
              aria-label={t(tab.needsYou === 'permission' ? 'agentTerminal.needs.permission' : 'agentTerminal.needs.question')}
            />
          ) : tab.busy && !tab.exited ? (
            // 작업 중: 계정 색의 회전하는 링. .tab-dot.busy는 background가 투명이고 테두리로 그려지므로
            // 색을 borderColor로 줘야 한다
            <span
              className="tab-dot busy"
              style={{
                borderColor: `${tab.color}33`, // faint track
                borderTopColor: tab.color, // a bright arc (180°) makes the rotation obvious
                borderRightColor: tab.color
              }}
            />
          ) : (
            <span className="tab-dot" style={{ background: tab.color }} />
          )}
          {tab.kind === 'session' && tab.logo && <AgentBadge kind={tab.logo} agentId={tab.logoAgentId} />}
          {renamingTabId === tab.tabId ? (
            <input
              className="tab-title-edit"
              autoFocus
              defaultValue={tab.title}
              // 탭의 onClick(선택)과 드래그로 새어 올라가지 않게 막는다
              onClick={(ev) => ev.stopPropagation()}
              onMouseDown={(ev) => ev.stopPropagation()}
              onDoubleClick={(ev) => ev.stopPropagation()}
              onFocus={(ev) => {
                renameEnd.current.ended = null
                ev.currentTarget.select()
              }}
              onKeyDown={(ev) => {
                // 전역 단축키와 탭 순환에서 격리한다 — 파일 탐색기의 이름 고치기와 같은 규칙
                ev.stopPropagation()
                const value = ev.currentTarget.value
                // Once per rename (audit UI-2): the blur as the input unmounts would end it again with the typed text.
                if (ev.key === 'Enter') endRenameOnce(renameEnd.current, tab.tabId, () => onRenameEnd(tab.tabId, value))
                else if (ev.key === 'Escape') endRenameOnce(renameEnd.current, tab.tabId, () => onRenameEnd(tab.tabId, null))
              }}
              onBlur={(ev) => {
                const value = ev.currentTarget.value
                endRenameOnce(renameEnd.current, tab.tabId, () => onRenameEnd(tab.tabId, value))
              }}
            />
          ) : (
            <span className="tab-title">{tab.title}</span>
          )}
          {tab.kind === 'browser' && tab.agentSessionId !== undefined && (
            <span className="run-tag" title={t('preview.agent.tab')}>{t('preview.agent.tab')}</span>
          )}
          {tab.kind === 'browser' && tab.agentSandboxed === true && (
            <span className="tab-sandbox" title={t('preview.agent.sandboxed')}>
              <Shield size={11} />
            </span>
          )}
          {tab.kind === 'app' && <span className="run-tag" title={t('workspace.tab.tag')}>{t('workspace.tab.tag')}</span>}
          {tab.kind === 'file' && tab.hint && <span className="tab-hint">{tab.hint}</span>}
          {tab.kind === 'file' && tab.server !== undefined && <span className="tab-server">{tab.server}</span>}
          {tab.kind === 'browser' && tab.server !== undefined && <span className="tab-server">{tab.server}</span>}
          {tab.kind === 'media' && tab.server !== undefined && <span className="tab-server">{tab.server}</span>}
          {tab.kind === 'kube' && <span className="tab-hint">{displayContextName(tab.context).short}</span>}
          {tab.kind === 'plugin' && <span className="tab-hint">{tab.hint || tab.pluginName}</span>}
          {tab.kind === 'git' && <span className="tab-hint">{tab.side}</span>}
          {tab.kind === 'git' && tab.server !== undefined && <span className="tab-server">{tab.server}</span>}
          {tab.kind === 'file' && tab.dirty && (
            <span className="tab-dirty" title={t('explorer.tab.unsaved')} />
          )}
          {tab.kind === 'session' && <SandboxMarker kind={tab.sandboxKind} />}
          {tab.kind === 'session' && tab.rollTooltip && (
            <span className="tab-roll" title={tab.rollTooltip}>
              <Repeat size={11} />
            </span>
          )}
          <button
            className="ghost danger"
            aria-label={t('common.close')}
            title={t('common.close')}
            draggable={false}
            onClick={(e) => {
              e.stopPropagation()
              onClose(tab.tabId)
            }}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
              <line x1="4" y1="4" x2="12" y2="12" />
              <line x1="12" y1="4" x2="4" y2="12" />
            </svg>
          </button>
        </div>
      ))}
      <button
        className="new-tab"
        aria-label={t('session.new.title')}
        title={t('session.new.title')}
        onClick={onNew}
        disabled={newDisabled}
      >
        +
      </button>
    </div>
    <StripThumb strip={stripRef} />
    {/* What kind of session the active tab is. A sibling of .tabs, not a child of it: .tabs scrolls
        and clips (overflow-x: auto) once there are enough tabs to need it, and this has to stay
        readable regardless, the same reason .new-tab above is pinned with position: sticky rather
        than living past the scroll. Only for a pane whose active tab is a session (activeSession is
        null otherwise).
        This was a terminal/conversation toggle. A terminal session's conversation view could not
        show what a chat session's does — it had no protocol to read, so its questions, its choices
        and its model menu were all reconstructed by scraping the CLI's screen, and the two views of
        the same feature disagreed. The kind is now fixed when the session is made, and this says
        which one it is.
        Its own onDragOver/onDrop/onDragLeave mirror .tabs's (below), and outlive the toggle: .tabs
        was once this bar's sole child and its handlers covered the whole width, including the empty
        space past the last tab — dropAt(tabs.length) there means "insert after the last tab", the
        same target this strip sits over. Without its own copy, that drop would land on no element
        with a handler at all, and a session pane's bar would refuse a tab dropped on its right
        third. */}
    {activeSession && (
      <div
        className="session-view-toggle"
        onDragOver={(e) => {
          if (!draggingTabId) return
          e.preventDefault()
          setDropAt(tabs.length)
        }}
        onDrop={commitDrop}
        onDragLeave={(e) => {
          if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
          setDropAt(null)
        }}
      >
        {activeSession.kind === 'chat' ? (
          <span className="view-toggle-badge">
            <MessageSquare size={13} aria-hidden="true" />
            {t('session.kind.chat')}
          </span>
        ) : (
          <span className="view-toggle-badge">
            <Terminal size={13} aria-hidden="true" />
            {t('session.kind.terminal')}
          </span>
        )}
      </div>
    )}
    </>
  )
}

/** 탭 줄을 스크롤하는 동안만 보이는 얇은 막대. 멈추고 잠시 뒤 사라진다.
 *
 *  브라우저 스크롤바를 쓰지 않는 이유: 탭이 넘치는 순간 스크롤바 높이만큼 탭이 납작해지고, 활성 탭의
 *  밑줄이 탭 줄 아래 선에서 그만큼 떠 버린다. 이 막대는 탭 줄 아래 선 위에 겹쳐 그려서 둘 다 그대로다.
 *  자기 상태를 따로 갖는 것은 스크롤마다 탭 전체가 다시 그려지지 않게 하려는 것이다. */
function StripThumb({ strip }: { strip: React.RefObject<HTMLDivElement | null> }): React.JSX.Element | null {
  const [thumb, setThumb] = useState<{ left: number; width: number } | null>(null)
  const [shown, setShown] = useState(false)

  useEffect(() => {
    const el = strip.current
    if (!el) return
    let hide: ReturnType<typeof setTimeout> | undefined
    const onScroll = (): void => {
      setThumb(scrollThumb(el.scrollLeft, el.scrollWidth, el.clientWidth))
      setShown(true)
      clearTimeout(hide)
      hide = setTimeout(() => setShown(false), 800)
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      el.removeEventListener('scroll', onScroll)
      clearTimeout(hide)
    }
  }, [strip])

  if (!thumb) return null
  return <div className={`tabs-thumb${shown ? ' shown' : ''}`} style={{ left: thumb.left, width: thumb.width }} />
}
