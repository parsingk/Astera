import {
  app,
  BrowserWindow,
  Tray,
  Menu,
  nativeImage,
  session,
  shell,
  webContents,
  Notification,
  protocol,
  // Squirrel.Mac itself, not electron-updater's wrapper around it. Only listened to — see the
  // staging block below for why its verdict has to be read separately from electron-updater's.
  autoUpdater as squirrel,
  clipboard,
  dialog
} from 'electron'
import { clearUpdateHold, UPDATE_HOLD_MS, writeUpdateHold } from '../core/remote/updateHold'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { existsSync, readFileSync, promises as fsp } from 'node:fs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { UPDATER_CACHE_DIR } from '../core/sandbox/locations'
import type { AppUpdater } from 'electron-updater'
import iconAsset from '../../resources/icon.png?asset'
import trayAsset from '../../resources/tray.png?asset'
import { createCore, type Core } from './core'
import { clearAppRunning, markAppRunning } from '../core/host/pidFile'
import { flushAllLogsSync, lineLog } from '../core/log/logWriter'
import { createHeldNotifications } from './heldNotifications'
import { createInstallNotice } from './installNotice'
import { watchLeaving } from './leaving'
import { quitGuard } from './quitGuard'
import { cancelAllServerDownloads } from './remote/serverDownloads'
import { applyLoginPath } from './loginPath'
import { startUp, startingPageUrl, loadInto, storedTheme } from './startup'
import type { Theme } from '../core/theme/themes'
import { pickInitialLang } from '../core/i18n/locale'
import { shouldForceWaylandOzone } from './ozone'
import { registerIpc, parseAllowedExternalUrl, type OrchHandle } from './ipc'
import { handleMediaRequest, routeMediaRequest } from './media/protocol'
import { remoteMediaHandler } from './media/remoteProtocol'
import { mediaAllowlist } from './media/allowlist'
import { MEDIA_SCHEME } from '../core/files/media'
import { PLUGIN_SCHEME } from '../core/plugins/panelGuest'
import { createPanelGuests } from './plugins/panelGuests'
import { createRemoteGuests } from './preview/remoteGuests'
import { panelFontsDir } from './plugins/panelFonts'
import { pageKeys } from './pageKeys'
import { AUDIT_APP_FILE, createPluginAudit } from '../core/plugins/pluginAudit'
import { pluginsRoot } from '../host/plugins/registry'
import { isOwnDocument } from './navigationGuard'
import { ipcMain, trustPluginGuest, trustWebContents, untrustPluginGuest } from './ipcGuard'
import { randomBytes } from 'node:crypto'
import { installPreviewGuards } from './preview/guest'
import { AgentGuestRegistry } from './agentBrowser/registry'
import { registerPreviewDevTools } from './preview/devtools'
import { registerPreviewEmulation } from './preview/emulation'
import { registerPreviewCapture } from './preview/capture'
import { RollingCoordinator } from '../core/rolling/claudeCoordinator'
import { SchedulerCoordinator } from './scheduler'
import { hostAgentDriver, isAgentSessionId, ptyWriteOrThrow } from './agentSend'
import { agentReplyDeps } from './slackAgentFeed'
import { agentRoutedDriver, chatDriver, ptyDriver, routedDriver, type Asks } from '../core/sessions/sessionDriver'
import { CodexRollingCoordinator } from '../core/rolling/codexCoordinator'
import { rolloutOwnerReader } from '../core/rolling/rolloutOwner'
import { BlockRegistry } from '../core/rolling/blockRegistry'
import type { RollSnapshot } from '../core/rolling/snapshot'
import { chatSpawnOptsOf } from '../core/chat/respawn'
import { writeRollSnapshotTo } from './rollSnapshotSink'
import { memoiseLoginStatus } from '../core/accounts/loginStatusCache'
import { SlackNotifier } from '../core/slack/notifier'
import { SlackConfigStore } from './slackConfigStore'
import { SlackInboxController } from '../core/slack/inbox'
import { createSocketClient, createWebClient } from './slackSdk'
import { createSlackOwnership, type SlackOwnership } from './slackOwnership'
import { createSessionSignalForwarder } from './sessionSignals'
import { hearForwarded } from '../core/slack/forwarded'
import { HookEventWatcher } from '../core/hooks/eventWatcher'
import { fanOutHookEvent } from './hookFanOut'
import { extractStatusLineSession } from '../core/usage/statusline'
import { DesktopNotifier } from './desktopNotifier'
import { agentTerminalNameOf, type AgentTerminalStates } from './agentTerminals'
import type { Needs } from './needs'
import { createAttentionState } from '../core/sessions/attention'
import { createPendingPromptState } from '../core/sessions/pendingPrompt'
import { createDeclinedPrompts } from './declinedPrompts'
import { hookEventsFileIn } from '../core/hooks/sessionState'
import { CodexRolloutWatcher } from '../core/sessions/codexRolloutWatcher'
import { t, type Message } from '../core/i18n'
import { loadPolicy, nextCheckDelayMs, parsePolicyUrl, shouldApplyCampaign } from './updatePolicy'
import {
  NOTHING_STAGED,
  extractForManualInstall,
  installCopyToApplications,
  installRoute,
  manualInstallCopyOf,
  reduceStaging,
  type StagingEvent,
  type StagingState
} from './manualInstall'
import type {
  SessionInfo,
  RollStateEvent,
  UpdateCampaignInfo,
  InstallOutcome,
  UpdateStatus
} from '../core/types'
import {
  afterCheckTimeout,
  checkWithTimeout,
  createUpdateStateTracker,
  UPDATE_CHECK_TIMEOUT_MS
} from '../core/update/checkTimeout'
import { providerOf } from '../core/providers/meta'
import { USAGE_GATE_MAX_AGE_MS } from '../core/usage/rateLimitFetcher'
import { utf8CtypeFor } from '../core/terminal/utf8Locale'

// The dev (unpackaged) app uses a different userData folder than the installed one. The installer
// writes to %APPDATA%\Astera, and because Windows is case-insensitive the dev build (app name
// 'astera') would otherwise share that exact folder. When it does, the dev build collects the hook
// events and payloads of every session that is not its own (StatusLineManager.pruneExcept), the
// installed app's running ones included. Isolating the folder rules that out. This must run before
// requestSingleInstanceLock and createCore.
//
// The same rule applies on macOS: APFS is case-insensitive by default, so 'Astera' and 'astera'
// resolve to the same folder under ~/Library/Application Support.
if (!app.isPackaged) app.setPath('userData', app.getPath('userData') + '-dev')

// An app started from the Finder or the Dock has no LANG or LC_*, and the Host, its sessions and terminals inherit
// that: under the C locale pbcopy turns any non-ASCII text into an empty clipboard, so a Claude Code selection said
// "copied" and pasted nothing (core/terminal/utf8Locale.ts). Set before anything is spawned.
{
  const ctype = utf8CtypeFor(process.env, process.platform)
  if (ctype) process.env.LC_CTYPE = ctype
}

// Under WSLg, running on XWayland is what puts the window off the screen edge and makes clicks land
// away from what they are drawn on. ozone.ts carries the measurements, the dead ends, and why this is
// scoped to WSLg alone. A command-line switch has to be appended before the app starts, hence here.
if (shouldForceWaylandOzone(process.platform, process.env['WAYLAND_DISPLAY'], existsSync))
  app.commandLine.appendSwitch('ozone-platform', 'wayland')

// The carriage return the rolling coordinators write to submit a prompt on a pty. The `write` routing
// in their dep blocks below recognises it in order to drop it: a chat session is handed a whole
// message rather than keystrokes, so the Enter that follows the text on a pty has nothing to do there.
const ENTER = String.fromCharCode(13)

// The media viewer's scheme (main/media/protocol.ts). Privileges are fixed before the app is ready, so
// this sits at the top level. `stream` is what lets <video> read it in ranges and seek; `standard`
// gives the URL a host and an origin; `secure` keeps it from counting as mixed content under the dev
// server's http:// page. No bypassCSP: the renderer has no CSP today, and if one is added it should
// name this scheme in media-src/img-src rather than have it slip past. No supportFetchAPI either:
// only <video> and <img> load it and nothing fetch()es it, so the privilege would only widen access.
protocol.registerSchemesAsPrivileged([
  { scheme: MEDIA_SCHEME, privileges: { standard: true, secure: true, stream: true } },
  // A plugin's pages (ADR-008): standard for a host per plugin, secure for an origin of its own; handled on each plugin's
  // session only, never on the app's
  { scheme: PLUGIN_SCHEME, privileges: { standard: true, secure: true } }
])

let core: Core | null = null
let codexRollingRef: CodexRollingCoordinator | null = null
let schedulerRef: SchedulerCoordinator | null = null
let codexRolloutRef: CodexRolloutWatcher | null = null
let slackInboxControllerRef: SlackInboxController | null = null // Slack inbound socket rebuilder — cut on quit
let slackOwnershipRef: SlackOwnership | null = null // who owns Slack — its hand-back timer is cut on quit
let orchRef: OrchHandle | null = null // orchestration shutdown cleanup + the rolling seam
let hostClientStopRef: (() => Promise<void>) | null = null // Astera Host client — closes the socket on quit
// Asks the Host to leave. Only the update path uses it: an installer cannot write over a running
// Host, and killing one this client is still watching only gets a fresh one started.
let hostClientRetireRef: (() => Promise<void>) | null = null
// Whether the Host keeps its sessions through an installer. Only the update path reads it: it decides
// whether the Host has to be retired first, or can simply be left running.
let hostSurvivesUpdateRef: (() => boolean) | null = null
// fix wave 최종, F1: the tab-briefing function, handed over unconditionally (OrchWiring.onTabResumeReady)
// — unlike orchRef above, this is set the moment registerIpc runs, whether or not orchestration ever
// boots. Read by the two rolling coordinators' resumeText dep when orchRef is null (the server did not
// come up), so a plain tab session's Smart Resume briefing does not depend on orchestration having
// started.
let tabResumeTextRef: ((sessionId: string, form: 'handover' | 'update') => Promise<string | null>) | null =
  null
// Work Unit 수집기의 "이 세션은 이어받은 것이다" 알림. `tabResumeTextRef` 와 같은 갈래다 —
// 값은 registerIpc 안에서 만들어지지만 부르는 자리 하나가 이 파일에만 있다(두 롤링 코디네이터의
// send 탭). 수집기가 꺼져 있으면 이 함수는 아무 일도 하지 않으므로 탭 쪽은 토글을 묻지 않는다.
// **`oldSessionId` (the third argument) is passed only by the rolling taps.** It carries the id of
// the session a usage-limit roll just killed, so the collector can re-key that session's open task
// onto the new one (Important 3) — history resume never passes it (collector.ts's `onSessionForked`
// doc explains why).
let workUnitForkRef:
  | ((newSessionId: string, transcriptPath?: string, oldSessionId?: string, hostRoll?: boolean) => void)
  | null = null

/** The `resumeText` dep both rolling coordinators receive (RollingDeps/CodexRollingDeps). fix wave
 *  최종, F1: tries the Job briefing through `orchRef` when orchestration is up; when it is not
 *  (`orchRef === null`), a Job Dispatch cannot exist at all, so there is nothing to look up there —
 *  this goes straight to `tabResumeTextRef`, guarded by the same `tabFallback` the caller already
 *  computed (F3: the ordinary-path 'handover' ask passes `false` so a tab session's `chain.prompt`
 *  is never replaced by a pointer the process has no use for). When orchestration *is* up, `orchRef
 *  .resumeText` already does the Job-then-maybe-tab fallback internally (ipc.ts), so this does not
 *  retry `tabResumeTextRef` itself — that would call `tabResumeTextFor` a second time for the same
 *  session and form, redoing its file write for nothing. */
const resumeTextDep = (
  sessionId: string,
  form: 'handover' | 'update',
  tabFallback: boolean
): Promise<string | null> =>
  orchRef
    ? orchRef.resumeText(sessionId, form, tabFallback)
    : tabFallback
      ? (tabResumeTextRef?.(sessionId, form) ?? Promise.resolve(null))
      : Promise.resolve(null)
let tray: Tray | null = null
// Asked first, before every other before-quit listener: a quit with files not saved is stopped while the person is asked
// (quitGuard.ts), the listeners below stand aside, and a yes quits again.
app.prependListener('before-quit', (e) => {
  if (!quitGuard.pass(() => app.quit())) e.preventDefault()
})
// On its way out: a quit, or an update's install, which on macOS closes the windows before before-quit (leaving.ts)
const isLeaving = watchLeaving(app, squirrel, quitGuard.held)
let mainWindow: BrowserWindow | null = null // focus target for the single-instance second-instance event
// Notifications currently on screen, held so a collected one does not lose its click (heldNotifications.ts).
const liveNotifications = createHeldNotifications()
let updateCampaign: UpdateCampaignInfo | null = null // update campaign verdict. null means no campaign

/**
 * Reads the campaign policy URL out of the packaged app-update.yml. electron-builder generates that
 * file from electron-builder.yml, making it the single source of truth for the release location.
 * Returns null in dev or when the file is missing, and the policy lookup is then skipped entirely.
 */
function readPolicyUrl(): string | null {
  try {
    return parsePolicyUrl(readFileSync(path.join(process.resourcesPath, 'app-update.yml'), 'utf8'))
  } catch {
    return null
  }
}

// App icons. electron-vite copies both into out (?asset) for dev and packaged builds alike.
// The tray gets its own asset rather than a downscale of the window icon: at 16-24px the full tile
// loses the mark, so tray.png is generated from a tighter crop (see scripts/gen-icon.ps1).
// **macOS uses this same color asset too.** The menu-bar convention is a template image (a solid
// color with only alpha), which the system tints for dark/light and accent state — but that needs a
// mark-only asset with a transparent background. The current brand asset has the mark sitting on an
// opaque dark tile (logo-source.png is hasAlpha:no), so setting setTemplateImage(true) as-is would
// show a solid rounded square in the menu bar. A color icon only deviates from convention rather than
// looking wrong, so this is the choice until mark-only artwork exists.
const APP_ICON = nativeImage.createFromPath(iconAsset)
const TRAY_ICON = nativeImage.createFromPath(trayAsset)

/**
 * A minimal macOS-only menu. Keeping the item count down is the whole point — everything here is a
 * role that 'kills a keyboard shortcut if absent', and app functionality is handled by the custom
 * titlebar and tray instead.
 * Quit goes through app.quit and rides straight through before-quit's session cleanup.
 */
function buildMacMenu(): Menu {
  return Menu.buildFromTemplate([
    { role: 'appMenu' },
    { role: 'editMenu' },
    // Not the built-in 'windowMenu' role: its Close Window item carries the Cmd+W key equivalent, and
    // NSMenu resolves key equivalents in performKeyEquivalent: before the key ever reaches the web
    // view — so Cmd+W would always close the window instead of reaching explorer.closeFileTab, which
    // this app also binds to Cmd+W on macOS. Rebuilt by hand with the close item omitted; the window
    // is closed via the traffic-light button instead (which hides it to the tray, see win.on('close')).
    {
      label: 'Window',
      submenu: [{ role: 'minimize' }, { role: 'zoom' }, { type: 'separator' }, { role: 'front' }]
    }
  ])
}

/** Which guest is which session's agent browser. Built here rather than inside registerIpc because
 *  two places need the **same** instance and they run at different times: createWindow installs the
 *  navigation guard, which asks on every will-navigate, and registerIpc owns the register/unregister
 *  IPC that fills it. Two instances would mean the guard and the run manager disagree about which
 *  guest belongs to an agent — the guard would let an agent's tab walk off this machine. */
const agentGuests = new AgentGuestRegistry((id) => webContents.fromId(id))

/** The panel guests' own log: a wipe or an audit write that failed, which nobody asked about (Phase 2 gate final review M6). */
const pluginPanelsLog = lineLog(path.join(app.getPath('userData'), 'plugin-panels.log'))
/** The app's half of the plugin audit log (Workspace & Plugin Platform V2 spec E3), beside the Host's, which reads both.
 *  Drained at quit, as Electron waits on no promise there (final review I1). */
const pluginAudit = createPluginAudit({
  file: path.join(pluginsRoot(app.getPath('userData')), AUDIT_APP_FILE),
  onError: (m) => pluginPanelsLog(`plugins audit: ${m}`)
})

/** Remote preview guests (remote preview design §7.5), built here for the same reason as agentGuests: createWindow's
 *  navigation guard asks which Runtime a guest belongs to; ipc.ts fills it. */
const remoteGuests = createRemoteGuests()
/** Plugin panel guests (ADR-008), built here for the same reason as agentGuests: createWindow's attach guard asks it, and
 *  registerIpc gives it the Host's plugin list and answers its bridge. */
const panelGuests = createPanelGuests({
  fromPartition: (partition) => session.fromPartition(partition) as never,
  bridgePreload: path.join(__dirname, '../preload/pluginBridge.js'),
  fontsDir: panelFontsDir(process.env['ELECTRON_RENDERER_URL'], __dirname),
  clipboard,
  trustGuest: trustPluginGuest,
  untrustGuest: untrustPluginGuest,
  now: Date.now,
  token: () => randomBytes(16).toString('hex'),
  audit: pluginAudit,
  log: pluginPanelsLog,
  watchKeys: (guest) => pageKeys.watch(guest)
})

/** Loads the app's own page into the window. Split from createWindow because on macOS/Linux the
 *  window opens before core exists (startup.ts) and shows a start-up page until this runs — which it
 *  does right where the window used to be created, ahead of registerIpc with no await in between. */
function loadApp(win: BrowserWindow): void {
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  loadInto(
    win,
    devUrl ? { url: devUrl } : { file: path.join(__dirname, '../renderer/index.html') },
    (m) => console.log(m)
  )
}

/** `startingText` null loads the app at once (win32, exactly as before); otherwise the window shows
 *  that text on a start-up page, and the caller loads the app with loadApp once core is ready. */
function createWindow(startingText: string | null = null, theme?: Theme): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    title: 'Astera',
    // The theme's background from the first frame, before any page paints: the default is white, and
    // every theme the app has is dark (startup.ts startingPageUrl says what that looked like).
    ...(theme ? { backgroundColor: theme.colors.bg } : {}),
    icon: APP_ICON, // window/taskbar icon (electron-builder win.icon only changes the installed exe icon)
    titleBarStyle: 'hidden',
    // macOS: titleBarStyle:'hidden' leaves the traffic-light buttons floating in the top-left. The
    // default y coordinate sits below our 32px titlebar and gets half-clipped, so this centers them
    // vertically. (button height 12px → (32-12)/2 = 10)
    ...(process.platform === 'darwin' ? { trafficLightPosition: { x: 12, y: 10 } } : {}),
    // Linux: the window options are not where the old WSLg geometry problem lived. The window hanging
    // off the right edge and clicks landing away from what they are drawn on were the same bug, and its
    // cause was the Ozone platform, not anything set here — see ozone.ts, which now switches WSLg onto
    // Wayland and records the measurements. Three window configs were tried against those symptoms
    // before the cause was known and none of them changed anything; do not retry them: frame:false
    // (96a9f0a, reverted by 340c2da) — it did remove the duplicate title bar Linux draws under
    // titleBarStyle (a macOS/Windows-only option the WM ignores), but made maximize overshoot the
    // screen so the window controls became unreachable, which is worse than a cosmetic duplicate bar;
    // leaving titleBarStyle unset on Linux (0e45857, reverted by 926a75a) — no change; and
    // --force-device-scale-factor=1 — no change either, and forcing 1.5 instead (tried later, on
    // Wayland) breaks the window geometry outright.
    // The duplicate title bar itself is separate and still open — most likely fixed by
    // hiding this app's own window controls on Linux and letting the native bar be the only chrome.
    // That half cannot ship on its own: this app's own close button is the only thing that runs the
    // Linux quit confirmation (App.tsx's closeWindow raises confirmModal while sessions are
    // running), while the WM's X goes straight to win.on('close') below, which returns immediately
    // on Linux. Hiding the controls without first moving that confirmation into the main process —
    // into win.on('close'), where the WM's close path actually lands — silently kills every running
    // session, which is exactly the regression a217ac1 was written to prevent.
    // webviewTag: the browser tab's <webview> (renderer/components/BrowserPane.tsx). Off by default
    // in Electron; installPreviewGuards below is what makes turning it on safe.
    // contextIsolation and nodeIntegration are Electron 41's defaults, named so a default that moves
    // cannot loosen them; sandbox keeps the preload to the few modules a sandboxed renderer gets (the
    // clipboard is answered by main for that reason). Spec E3, the Phase 2 entry gate.
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true
    }
  })
  if (startingText === null) loadApp(win)
  else loadInto(win, { url: startingPageUrl(startingText, theme) }, (m) => console.log(m))
  win.maximize()

  // DevTools in development. Its usual accelerators (Ctrl/Cmd+Shift+I, F12) come from Electron's
  // default application menu, and this app replaces that menu with null on win32 (see
  // Menu.setApplicationMenu below) — so without this there is no way to open it at all, which has
  // cost real debugging time. Bound on the window rather than through globalShortcut so it does not
  // reach other applications, and only when unpackaged so a release build keeps them closed.
  if (!app.isPackaged) {
    win.webContents.on('before-input-event', (_e, input) => {
      if (input.type !== 'keyDown') return
      const devToolsKey =
        input.key === 'F12' ||
        ((input.control || input.meta) && input.shift && input.key.toLowerCase() === 'i')
      if (devToolsKey) win.webContents.toggleDevTools()
    })
  }

  // Arbitrary user-controlled <a href> now reaches the renderer (the markdown preview renders a link
  // whose text and target come from a file the user merely opened, possibly written by someone else).
  // This is defence in depth, not a live hole — every rendered link's click is already intercepted and
  // its target attribute stripped — but a missed interception path must not be able to navigate this
  // window or pop an uncontrolled one.
  win.webContents.setWindowOpenHandler(({ url }) => {
    const parsed = parseAllowedExternalUrl(url)
    if (parsed) void shell.openExternal(parsed.toString())
    return { action: 'deny' }
  })
  const indexFileUrl = pathToFileURL(path.join(__dirname, '../renderer/index.html')).toString()
  // A renderer that died took its unsaved files with it: the quit guard has nothing left to ask about
  win.webContents.on('render-process-gone', () => {
    quitGuard.setUnsaved(0)
    quitGuard.setEditing(false)
  })
  win.webContents.on('will-navigate', (e, url) => {
    // a reload of the app's own document (dev server or the production file://) — let it through
    if (isOwnDocument(url, process.env['ELECTRON_RENDERER_URL'], indexFileUrl)) return
    e.preventDefault()
    const parsed = parseAllowedExternalUrl(url)
    if (parsed) void shell.openExternal(parsed.toString())
  })
  // The handlers answer this window, and only while its top frame shows the app's own document (ipcGuard.ts): the same
  // test as the reload above, so the start-up page and anything the window is moved to get refused.
  trustWebContents(win.webContents, (url) => isOwnDocument(url, process.env['ELECTRON_RENDERER_URL'], indexFileUrl))
  // The guest id the guard is handed is the webContents id of the <webview>, which is the same number
  // BrowserPane reports through preview.registerAgentGuest — so the agent's tab, and only it, is held
  // to the loopback rule.
  // A page in any of the window's <webview>s gives the app its keys (main/pageKeys.ts)
  installPreviewGuards(win, (id) => agentGuests.isAgentGuest(id), panelGuests, pageKeys, remoteGuests)
  // Hosts the preview's DevTools in a window this app creates, so it carries the app icon and a
  // title naming the page — Electron's own DevTools window carries neither.
  registerPreviewDevTools(APP_ICON)
  // Viewport presets. DevTools does not offer its device toolbar for a <webview>, so the pane's picker
  // goes through this instead — and it uses Electron's own API rather than the debugger, which keeps
  // the debugger free for DevTools.
  registerPreviewEmulation()
  // Element screenshots for Design Mode, saved under userData/preview/shots — the path is what the
  // prompt carries.
  registerPreviewCapture(app.getPath('userData'))

  // Closing the window (X) minimizes to the tray on Windows and macOS — whether or not sessions
  // exist. There the only real quit paths are the tray 'Quit' menu (app.quit) and the update's install
  // (autoUpdater.quitAndInstall); isLeaving says either has begun, which is what lets a close through this guard.
  //
  // **Linux closes for real.** A tray icon cannot be relied on there — GNOME shows none without an
  // AppIndicator extension — so hiding the window would leave the app running with nothing to click
  // and no way out but killing the process. Letting the close through reaches the existing
  // window-all-closed handler, which already calls app.quit() on every platform but macOS: this adds
  // no new quit path, it stops blocking the one that was always there, and will-quit's session
  // cleanup still runs. The cost is deliberate — rolling and the scheduler stop when the window
  // closes on Linux, so minimizing is what keeps them alive.
  win.on('close', (e) => {
    // Linux's close is the quit itself, so its question is asked here, before the window is gone
    if (process.platform === 'linux') {
      if (
        !quitGuard.pass(() => {
          if (!win.isDestroyed()) win.close()
        })
      )
        e.preventDefault()
      return
    }
    if (!isLeaving()) {
      e.preventDefault()
      win.hide()
    }
  })
  return win
}

/** The tray context menu template — pulled out so it can be rebuilt after a language change
 *  (refreshTrayMenu) rather than only once at createTray time. */
function trayMenuTemplate(win: BrowserWindow): Electron.MenuItemConstructorOptions[] {
  return [
    { label: t(core!.lang, 'common.trayOpen'), click: () => win.show() },
    // Quit keeps the Host's sessions running; that is the Host's purpose, and the quit confirmation
    // says so. This is the other intention — end everything — given a place where a person on win32
    // or macOS actually quits from, since there is no dialog there (design §6). Retire first: the
    // will-quit cleanup skips every pty the Host owns, so this is the one path that reaches them.
    { label: t(core!.lang, 'common.trayQuit'), click: () => app.quit() },
    {
      label: t(core!.lang, 'common.trayQuitEnding'),
      click: () => {
        void (async () => {
          // Asked before the Host's sessions end: a quit refused afterwards would have ended them for nothing
          if (!(await quitGuard.confirm())) return
          try {
            await hostClientRetireRef?.()
          } catch {
            /* nothing to end */
          }
          app.quit()
        })()
      }
    }
  ]
}

function createTray(win: BrowserWindow): void {
  tray = new Tray(TRAY_ICON)
  tray.setToolTip('Astera')
  tray.setContextMenu(Menu.buildFromTemplate(trayMenuTemplate(win)))
  // win32's convention is double-click; the macOS menu bar's is a single click. On mac, with
  // setContextMenu set, a click opens the menu, so 'click' isn't attached here — window restore is
  // handled by the Dock icon and the menu's 'Open' instead.
  if (process.platform !== 'darwin') tray.on('double-click', () => win.show())
}

/** Rebuilds the tray menu with the current language — called after settings.setLang so Open/Quit
 *  do not stay in the old language until restart. */
function refreshTrayMenu(win: BrowserWindow): void {
  tray?.setContextMenu(Menu.buildFromTemplate(trayMenuTemplate(win)))
}

// Single-instance lock — if one is already running, the second instance quits without initializing
// and focuses the existing window. Hiding to the tray and then clicking the icon again can launch
// the installed app twice, and the second process would collect the hook events and payloads of every
// session it does not know, the first instance's among them (StatusLineManager.pruneExcept). This lock
// rules that out at the source. An instance that loses the lock returns/quits before createCore, so the
// will-quit guard (core === null) means it kills no sessions either.
const gotSingleInstanceLock = app.requestSingleInstanceLock()
if (!gotSingleInstanceLock) app.quit()

// Brings the main window to the front: restores it if minimized, shows and focuses it. Shared by the
// second-instance handler, the macOS activate handler, and a desktop notification click.
function focusMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

// How the quit guard asks: the window comes forward (a tray quit finds it hidden) and a native box asks without holding
// the main process (quitGuard.ts). Cancel is the default: Enter or Esc keeps the files.
quitGuard.setAsk(async (count) => {
  focusMainWindow()
  const lang = core?.lang ?? 'en'
  const options: Electron.MessageBoxOptions = {
    type: 'warning',
    title: t(lang, 'files.unsaved.title'),
    buttons: [t(lang, 'common.quitUnsaved.quit'), t(lang, 'common.cancel')],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
    message: t(lang, 'common.quitUnsaved.message', { count }),
    detail: t(lang, 'common.quitUnsaved.detail')
  }
  const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null
  const { response } = await (win ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options))
  return response === 0
})

app.on('second-instance', () => {
  focusMainWindow()
})

// macOS: closing the window leaves the app alive (win.on('close') redirects to hide) and the Dock
// icon stays. Clicking that icon fires activate, but the default behavior alone won't bring the
// hidden window back.
app.on('activate', () => {
  focusMainWindow()
})

app.whenReady().then(async () => {
  if (!gotSingleInstanceLock) return // second instance — waits for quit without initializing
  // Tells a Host this app is not attached to that an app is alive and may be running sessions the
  // Host cannot see, so it refuses to remove a worktree folder under them (core/host/pidFile.ts).
  markAppRunning(app.getPath('userData'), process.pid)
  // The update that wrote a hold is over once an app boots (remote runtime design §2.9).
  try {
    clearUpdateHold(app.getPath('userData'))
  } catch {
    /* nothing to clear */
  }
  // Serves only media files the renderer resolved through files.resolveLink or run.resolveLink — a
  // defence-in-depth allowlist, not a boundary against the renderer (main/media/allowlist.ts says
  // what it does and does not bind). On the default session, which is the main
  // window's; the preview webviews run in their own partitions and never see this scheme.
  // One handler, on the default session only: a file of this computer is read from disk behind the allowlist, a file of
  // a paired Runtime over its link (remote render and outputs design §7.3). No guest session gets either.
  protocol.handle(MEDIA_SCHEME, (req) =>
    routeMediaRequest(req, {
      local: (r) => handleMediaRequest(r, { allowed: (p) => mediaAllowlist.has(p) }),
      remote: remoteMediaHandler()
    })
  )
  // The app's own session asks for permissions as before, except openExternal: main opens links itself (shell.openExternal
  // after its own checks), so a page or frame never hands a scheme to the operating system (plugin panels review M1)
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => callback(permission !== 'openExternal'))
  // Windows delivers a toast against the process's AppUserModelID and silently drops it when that
  // does not match a shortcut's — indistinguishable from the OS-refusal case DesktopNotifierDeps's
  // `show` already expects to swallow (design doc §9). Called unconditionally rather than guarded to
  // win32: Electron makes it a no-op on macOS/Linux. The id matches electron-builder.yml's appId.
  app.setAppUserModelId('io.github.parsingk.astera')
  // win32 doesn't use a menu bar (the custom titlebar takes that spot). macOS is different — edit
  // commands like Cmd+C/V/X/A/Z are provided by Electron's menu roles, so removing the menu would
  // kill those keys in every input field in the renderer. Hence a minimal, role-only menu on mac.
  Menu.setApplicationMenu(process.platform === 'darwin' ? buildMacMenu() : null)
  // macOS takes the Dock icon from the running bundle's Info.plist, not from BrowserWindow's `icon`
  // option (which is win32/linux only). In dev the bundle is node_modules/electron's own Electron.app,
  // so the Dock shows the Electron logo — win32 has no such gap, because there the window icon is
  // what the taskbar draws. Setting it explicitly closes that asymmetry.
  //
  // Only in dev: a packaged build already carries build/icon.icns as its bundle icon, and that file
  // holds resolutions up to 1024 while APP_ICON is the 256px PNG. Overriding there would replace a
  // sharp icon with an upscaled one.
  if (process.platform === 'darwin' && !app.isPackaged) app.dock?.setIcon(APP_ICON)
  // Launched from Finder on macOS or from a .desktop entry on Linux, there's no login shell PATH.
  // claude/codex/git/node are all looked up via PATH, so this must be restored before createCore
  // (= StatusLineManager.init, account detection) — and so before any session spawns, which all come
  // after core. The window no longer waits for it: on macOS/Linux it opens first with a start-up page
  // saying what is being waited on, and the wait is bounded (startup.ts). Windows is unchanged.
  // The theme the person picked, so the window and the start-up page wear it from the first frame.
  // One small local file; anything wrong with it reads as the default (storedTheme).
  const theme = await storedTheme(() => fsp.readFile(path.join(app.getPath('userData'), 'app-settings.json'), 'utf8'))
  const started = await startUp({
    platform: process.platform,
    probeLoginPath: () => applyLoginPath((m) => console.log(m)),
    openWindow: () => {
      const w =
        process.platform === 'win32'
          ? createWindow(null, theme)
          : createWindow(t(pickInitialLang(app.getLocale()), 'startup.readingShellEnv'), theme)
      mainWindow = w
      return w
    },
    createCore: () => createCore(app.getPath('userData'), app.getLocale(), { sandboxCheck: path.join(__dirname, 'sandbox-check.js'), piAcp: path.join(__dirname, 'pi-acp.js') }),
    log: (m) => console.log(m)
  })
  core = started.core
  const win = started.win
  // On Linux a close is a real close (see createWindow): closed during the probe, the window is gone
  // and the app is already quitting — there is nothing to load and nothing to wire up.
  if (win.isDestroyed()) return
  if (process.platform !== 'win32') loadApp(win)
  mainWindow = win
  // Slack progress notifications: hook events, roll state, limits and exits go out over an Incoming
  // Webhook or a Slack bot (chat.postMessage) — SlackNotifier abstracts both behind a transport, so
  // the wiring here does not know which path is in play. Logs go to userData/slack.log (same pattern
  // as rolling.log) — the webhook URL and bot token are never recorded.
  const slackLog = lineLog(path.join(app.getPath('userData'), 'slack.log'))
  const slackStore = new SlackConfigStore(path.join(app.getPath('userData'), 'slack.json'))
  const slack = new SlackNotifier({
    getAccount: (id) => {
      try {
        return core!.accounts.get(id)
      } catch {
        return null
      }
    },
    readStatusPayload: (id) => core!.statusLinePayload(id),
    lang: () => core!.lang,
    log: slackLog,
    // core has no default SDK constructor (P1) — the app supplies it explicitly, where it always did
    // before this was the default.
    createPoster: createWebClient,
    // The session's thread keys go into its note (spec S5, P9), so an app restart resumes the root
    // instead of opening a second one. A chat session's note is the chat manager's, a terminal
    // session's the session manager's.
    remember: (sid, patch) => {
      try {
        if (core!.chat.has(sid)) core!.chat.remember(sid, patch)
        else core!.sessions.remember(sid, patch)
      } catch {
        /* a note must not cost a notice */
      }
    }
  })
  // The one attention verdict (core/sessions/attention.ts): is a session working, or waiting for a person,
  // decided from the same hook stream Slack and the desktop sink already read. Constructed here,
  // beside them, and handed to both — the desktop sink below reads it instead of classifying a
  // Notification payload itself, and ipc.ts's session-exit path forgets a session's entry here too
  // (its own comment there explains the lost-sight exception).
  const attention = createAttentionState()
  // The waiting tool call per session (core/sessions/pendingPrompt.ts): what the conversation view draws a
  // question card from. Built here, beside attention, for the same two readers — the fan-out and ipc.
  const pendingPrompt = createPendingPromptState()
  // A question closed with Esc, which no hook tells of (main/declinedPrompts.ts): both let go of it.
  const declined = createDeclinedPrompts({ attention, pendingPrompt, hookFile: (id) => hookEventsFileIn(core!.hookEventsDir, id) })
  // The second outlet on the same pipe (design doc §6). Electron's Notification was unused in this
  // app until now — only Tray was.
  // One line per desktop notification, shown or refused: "I got no notification" is answered from here.
  const notifyLog = lineLog(path.join(app.getPath('userData'), 'notifications.log'))
  // The Host's agent terminal states as main last heard them, handed over by registerIpc, which builds them (release step 7)
  let agentTerminalStatesRef: Pick<AgentTerminalStates, 'stateOf'> | null = null
  let needsRef: Pick<Needs, 'rollState'> | null = null
  const desktop = new DesktopNotifier({
    settings: core!.appSettings,
    isFocused: () => !win.isDestroyed() && win.isFocused(),
    getSession: (id) => core!.sessions.list().find((s) => s.id === id) ?? null,
    // An agent terminal session the Host started (S5b Task 8) has no SessionInfo: it is told by its tab's name
    titleOf: (id) =>
      agentTerminalNameOf(id, {
        agentOf: (x) => core!.terminal.agentOf(x),
        customTitleOf: (x) => agentTerminalStatesRef?.stateOf(x)?.customTitle
      }),
    lang: () => core!.lang,
    attention,
    show: (req) => {
      // If the OS refuses to show it — permission denied, notifications disabled at the system level
      // — it is dropped silently (§9). A notification saying that notifications do not work cannot be
      // delivered by the thing that is broken, and a toast for it would fire in the window the person
      // is not looking at, which is the entire situation this feature exists for.
      if (!Notification.isSupported()) {
        notifyLog(`not shown ${req.event} ${req.sessionId}: notifications are not supported here`)
        return
      }
      try {
        const n = new Notification({ title: req.title, body: req.body })
        // Held from before show() until it is clicked, closed or failed, the newest few only
        // (heldNotifications.ts).
        liveNotifications.hold(n)
        n.on('click', () => {
          // An exception here must not escape into an Electron event handler, the same isolation the
          // taps elsewhere in this file give each other.
          try {
            focusMainWindow()
            // The renderer does the activating, through the path the tab bar already uses — panes and
            // tabs are its structure (§7).
            if (!win.isDestroyed())
              win.webContents.send('notify:activate', { sessionId: req.sessionId, ...(req.open ? { open: req.open } : {}) })
          } catch {
            /* raising the window must not crash the notification's click handler */
          }
        })
        n.show()
        notifyLog(`shown ${req.event} ${req.sessionId}`)
      } catch (err) {
        /* the OS refused it — see above */
        notifyLog(`not shown ${req.event} ${req.sessionId}: ${String(err)}`)
      }
    }
  })
  // Whether a terminal session asks a person something, by the Host's word (host/sessionAsks.ts): what this file types into
  // one is held then. The route is built by registerIpc and handed back (onAsksReady); nothing is typed before it.
  let asksRoute: Asks | null = null
  const asks: Asks = async (id) => (asksRoute ? asksRoute(id) : false)
  // Slack thread reply intake. Connects only when an app token is present and bot mode is on — on
  // the webhook path there are no threads, so there is nothing to reply into. SlackInboxController
  // safely rebuilds the socket whenever settings change (slackOwnership.configChanged, from registerIpc) —
  // that fixed a bug where turning bot mode off left the socket attached to the old channel until
  // the next restart.
  const isCodexSession = (id: string): boolean => {
    const s = core!.sessions.list().find((x) => x.id === id)
    const account = s && core!.accounts.list().find((a) => a.id === s.accountId)
    return account !== undefined && providerOf(account) === 'codex'
  }
  const slackInboxController = new SlackInboxController({
    makeDeps: (channelId, memberId) => ({
      channelId,
      // Passed straight through as the getter the controller handed over — only the allowed member's
      // thread replies are injected, and a settings save takes effect without a reconnect.
      memberId,
      lang: () => core!.lang,
      resolveSession: (ts) => slack.resolveSessionByThread(ts),
      // Write only after confirming the session is alive, and hand that result straight back — this
      // used to report a failed injection as a success. SessionManager.write returns silently for an
      // already-exited session (its exited guard), so "did not throw" cannot tell success from
      // failure. Rather than add a new API, this reuses the status core.sessions.list() already
      // returns.
      write: (sessionId, data) => {
        const alive = core!.sessions.list().some((s) => s.id === sessionId && s.status === 'running')
        if (!alive) return false
        // A person's reply: the Host reads its Enter as a person's prompt (observe deferred fix round 2, Important a)
        core!.sessions.write(sessionId, data, { person: true })
        return true
      },
      // The reply's Enter waits for the session to have drawn it and gone quiet (openai/codex#56982)
      lastOutputAt: (sid) => core!.sessions.lastOutput(sid),
      asks: async (sid) => isCodexSession(sid) && asks(sid),
      postNote: (ts, text) => slack.postThreadNote(ts, text),
      isOwnMessage: (ts) => slack.isOwnMessage(ts),
      // On a choice prompt, turn the reply into a key sequence and carry it through Submit
      pendingChoiceShape: (sid) => slack.pendingChoiceShape(sid),
      // A chat session has no pty to type into: its reply is read against the card it holds and goes
      // out through the session driver or as the card's answer (slice 4 design §7.3).
      isChat: (sid) => core!.chat.has(sid),
      pendingRequest: (sid) => core!.chat.state(sid)?.request ?? null,
      // A person's reply, written marked as a person's (observe deferred fix round 2, Important a)
      deliverChat: (sid, text) => sessionDriver.deliver(sid, text, { person: true }),
      answerChat: (sid, requestId, answer) => core!.chat.answer(sid, requestId, answer),
      // An Antigravity or OpenCode session's thread: its reply goes only to the Host's `agent-send`, never to the pty above
      ...agentReplyDeps({ notifier: slack, driver: hostAgents }),
      log: slackLog
    }),
    createClient: (appToken) => createSocketClient(appToken),
    // Guards the race where the config load promise resolves after before-quit — while quitting,
    // do not open a new socket.
    isQuitting: isLeaving
  })
  slackInboxControllerRef = slackInboxController
  // Who owns Slack (Slack in the Host, P4, P5): this app, or a Host that announced `slack-owner`. Nothing
  // is applied at start any more: slack.json is read and the socket opened only once the startup chain
  // settles with no Slack-owning Host (registerIpc calls `settled`), or after the hand-back grace when one
  // goes away. Before that, the notifier hears its inputs with no transport and posts nothing.
  const slackOwnership = createSlackOwnership({
    load: () => slackStore.load(),
    apply: (c) => {
      slack.applyConfig(c)
      void slackInboxController.apply(c)
    },
    yieldAll: () => {
      slack.setTransport(null)
      void slackInboxController.stop()
    },
    // Final review M2: what was held while a Slack-owning Host was away, told here once this app takes Slack.
    hear: (ev) => hearForwarded(slack, ev),
    after: (ms, fn) => {
      const t = setTimeout(fn, ms)
      return () => clearTimeout(t)
    },
    log: slackLog
  })
  slackOwnershipRef = slackOwnership
  // Plugin Phase 3 (events and notifications design N3): what only this app sees of its sessions, told to a Host that
  // records session events, whoever owns Slack. Its log runs only once registerIpc has handed it the Host client,
  // after hostLog below exists.
  const sessionSignals = createSessionSignalForwarder({ log: (m) => hostLog(m) })
  // codex rollout watcher: codex has neither hooks nor a statusLine mechanism, so this one tail of
  // the rollout jsonl answers both questions — task_complete for turn completion, and the token_count
  // records the usage chips draw. Independent of rolling. Every codex session is watched (the caller
  // registers them all, because the chips follow the active session) and the watcher reports turn
  // completion only for those that asked for Slack. Its logs share slack.log: turn-completion
  // notifications end up on Slack anyway, and the usage side is quiet in normal operation.
  const codexRollout = new CodexRolloutWatcher({
    getAccount: (id) => {
      try {
        return core!.accounts.get(id)
      } catch {
        return null
      }
    },
    // The watcher stays for the usage chips; its turn end reaches the notifier only while this app owns
    // Slack (P12): a Slack-owning Host watches its codex terminal sessions itself.
    onTurnComplete: (sessionId, rolloutPath) => {
      if (slackOwnership.local()) slack.onCodexTurnComplete(sessionId, rolloutPath)
    },
    // The mapping goes into the note the Host keeps for that session's pty, which is the only place it
    // can be read back from after a restart — the scan that made it cannot be run again for a session
    // whose spawn is in the past. With no Host the pty has no note and this does nothing.
    remember: (sessionId, note) => {
      try {
        core!.sessions.remember(sessionId, note)
      } catch {
        /* writing the mapping down must not disturb the poll that produced it */
      }
      // The thread is the conversation a history resume names: the profile the session runs as is written down by it
      void core!.profileConversations.learned(sessionId, note.codexSessionId)
    },
    log: slackLog,
    // A rollout the scan finds is mapped only when this session's own codex holds it (rolloutOwner.ts)
    rolloutOwner: {
      pidOf: (sessionId) => core?.sessions.pidOf(sessionId) ?? null,
      read: rolloutOwnerReader(process.platform)
    }
  })
  codexRolloutRef = codexRollout
  const hookWatcher = new HookEventWatcher(
    core.hookEventsDir,
    // The fan-out itself lives in hookFanOut.ts, not here — see that file's own comment for why
    // (in short: this callback used to be an untested closure, and Task 5's review deleted its attention
    // tap and moved it last without a single test noticing, in production or in this suite). `desktop`
    // is not one of these taps: it no longer reads a hook payload directly, it subscribes to `attention`
    // instead (desktopNotifier.ts's constructor) — see hookFanOut.ts's own comment on why `attention`
    // still runs first regardless.
    // Slack hears the hooks only while this app owns it: a Slack-owning Host reads the same hook files.
    // Every hook payload names the Claude conversation (`session_id`, as the statusLine payload does), which a history
    // resume names too: the profile the session runs as is written down by it, after the taps, never waited on.
    (sessionId, payload) => {
      declined.onHookEvent(sessionId, payload)
      fanOutHookEvent(
        {
          attention,
          pendingPrompt,
          slack: {
            onHookEvent: (sid, p) => {
              if (slackOwnership.local()) slack.onHookEvent(sid, p)
            }
          }
        },
        sessionId,
        payload
      )
      void core!.profileConversations.learned(sessionId, extractStatusLineSession(payload).sessionId)
    },
    slackLog,
    undefined,
    // What was written while no app was there is not news (StatusLineManager.startupCleanup)
    { startAtEnd: true }
  )
  hookWatcher.start()

  // Account rolling: progress logs go to userData/rolling.log (same pattern as updater.log)
  // Both coordinators' `log` dep, and the one their chat routing below writes its own refusals to — a
  // named function rather than the two inline copies it replaces, because that routing is in the dep
  // literal and cannot reach the `log` it is declaring. The schedule writes the same file, `[sched]`
  // marked, through the same writer, so the two keep one order.
  const rollingLog = lineLog(path.join(app.getPath('userData'), 'rolling.log'))
  const schedLog = (m: string): void => rollingLog(`[sched] ${m}`)
  // Reports the per-entry validation result for scheduler.json — createCore has no logger, so it is
  // logged here instead. The normal path (recovered=false, dropped=0, pruned=0) stays quiet.
  {
    const { recovered, dropped, pruned } = core.schedulerConfigLoad
    // recovered=true covers not only a parse failure (corrupt JSON and the like) but also a failure
    // to read at all (EACCES etc.) — on a read failure the copyFile that follows fails too, so no
    // .bak may exist, which is why this does not claim ".bak kept"
    if (recovered) schedLog('scheduler.json read/parse failed — starting from an empty map')
    else if (dropped > 0 || pruned > 0)
      schedLog(`scheduler.json cleaned up (${dropped} invalid, ${pruned} expired) — .bak kept`)
  }
  // One driver per session kind and a router that asks core which kind an id is, on every call — an id
  // rolling has re-keyed is judged again (chat-sessions slice 4 design §5.4). Shared by the scheduler
  // now; Slack (4b) and rolling (4c) send through it too.
  const sessionDriver = routedDriver(
    (id) => core!.chat.has(id),
    ptyDriver({
      // An id this process does not hold throws (NOT_FOUND): SessionManager.write would return silently, and the
      // driver would read that as delivered.
      write: ptyWriteOrThrow({
        isRunning: (id) => core!.sessions.list().some((s) => s.id === id && s.status !== 'exited'),
        write: (id, d, by) => core!.sessions.write(id, d, by) // a throw is the rejection the caller sees
      }),
      // Enter waits for the session to have drawn the text and gone quiet: Codex swallows an Enter that comes right
      // after a long text (openai/codex#56982)
      lastOutputAt: (id) => core!.sessions.lastOutput(id),
      asks
    }),
    // The manager's `send` resolves for an id it does not know, and a silent resolve reads as "delivered"
    // to everything on the other side of this seam — the scheduler zeroes its refusal count on it, and
    // 4b's Slack notice and 4c's rolling prompt are both written against "a rejection means not sent".
    // The driver's own contract says it rejects when the CLI refused the message **or the session is
    // gone**, so the second half is kept here, at the seam, rather than left to the router's `isChat`
    // check a microsecond earlier.
    chatDriver({
      send: (id, text, by) =>
        core!.chat.has(id) ? core!.chat.send(id, text, by) : Promise.reject(new Error(`no chat session: ${id}`))
    })
  )
  // An Antigravity or OpenCode session is the Host's alone: its text goes through the Host's `agent-send`, which types
  // only when the agent is free. The route is built by registerIpc and handed back (onAgentSendReady); until then a send
  // is refused, and no schedule is armed before it (they come from the Host's pushes).
  let agentSendRoute: Parameters<typeof hostAgentDriver>[0] | null = null
  const hostAgents = hostAgentDriver((cmd, args) =>
    agentSendRoute ? agentSendRoute(cmd, args) : Promise.reject(new Error('the Host route is not ready'))
  )
  const schedulerDriver = agentRoutedDriver(isAgentSessionId, hostAgents, sessionDriver)
  // Session scheduler: runs periodic commands automatically. Logs share rolling.log ([sched] prefix)
  const scheduler = new SchedulerCoordinator({
    deliver: (id, text) => schedulerDriver.deliver(id, text),
    readStatusPayload: (id) => core!.statusLinePayload(id),
    send: (channel, payload) => {
      try {
        if (!win.isDestroyed()) win.webContents.send(channel, payload)
      } catch {
        /* renderer send failures are ignored */
      }
    },
    log: schedLog,
    persistConfig: (sid, cfg) => {
      // fire-and-forget — a persist failure must not block the schedule
      void core!.schedulerConfig.set(sid, cfg).catch(() => {})
    },
    deleteConfig: (sid) => {
      void core!.schedulerConfig.delete(sid).catch(() => {})
    },
    // codex 세션의 scheduler.json 키. claude 가 statusLine 페이로드에서 얻는 것을 codex 는 여기서
    // 얻는다 — rollout 감시자는 모든 codex 세션에 붙고, 그 탐색이 경로와 세션 id 를 함께 낸다.
    // 이 배선이 없던 동안 codex 스케줄은 세션이 사는 동안만 돌고 아무 키로도 저장되지 않았다.
    codexSessionId: (id) => codexRollout.codexSessionIdFor(id),
    // A chat session's scheduler.json key: the protocol thread id the adapter reported (Codex at ready,
    // Claude after the first turn); null until then, and the coordinator asks again next tick.
    chatThreadId: (id) => core!.chat.info(id)?.threadId ?? null
  })
  schedulerRef = scheduler
  // Direct account-usage lookups. It carries its own call coalescing, backoff and 10-second timeout, so
  // a limit phrase re-matching on every chunk still produces very few real requests. The token never
  // leaves this process.
  // Owned by core so the account panel's service and the limit verdict share one cache — see
  // Core.usageFetcher for why that sharing is load-bearing.
  const usageFetcher = core.usageFetcher
  // One registry for both coordinators — the sharing is the feature (SPEC §11.2/6). Two instances
  // would compile and pass every test while sharing nothing.
  const blocks = new BlockRegistry()
  // One memo for both coordinators, for the same reason (ruling 4e-5). Every chain asks this for every
  // account in its roll chain on every 15-second tick, and chains overlap: four chains over three
  // accounts asked twelve times for three answers. On win32 that is a file read each; on darwin
  // claudeLoginProbe can fall through to the Keychain, which spawns a `security` process per ask. The
  // TTL sits under the tick, so a login change is still picked up within a tick or two.
  //
  // `ipcMain.handle('accounts.loginStatus')` is deliberately NOT memoised: the renderer re-queries on
  // window focus exactly because the person just went and logged in somewhere else, and a cached
  // verdict would show them a stale marker. Two paths, two trades — the coordinators run a filter, the
  // panel shows a fact.
  const cachedLoginStatus = memoiseLoginStatus((id) => core!.accounts.loginStatus(id), {
    ttlMs: 10_000
  })
  /** What a roll event costs the app, for both coordinators' `send` and for the Host's rolls (S6 Task
   *  14, design §3.4): the renderer, the Work Unit collector, the scheduler, orchestration, Slack and the
   *  desktop sink, each isolated in its own try so one tap's throw does not block the rest or the roll.
   *  `orchestration` is false for a roll the Host made and pushed: the Host already rekeyed the Dispatch
   *  and the coordinator slot, so the app's tap must not do it a second time over the mirror. `codex`
   *  adds the codex rollout watcher's re-register, which only a codex roll needs. */
  const fanOutRollEvent = (
    channel: 'session:rolled' | 'session:rollState',
    payload: unknown,
    opts: { orchestration: boolean; codex: boolean; renderer?: boolean }
  ): void => {
    // `renderer: false` (S6-17): a Host roll whose new session the app did not adopt. The app's own
    // taps below still run; the renderer hears of the new session from the next sweep's adopter.
    try {
      if (opts.renderer !== false && !win.isDestroyed()) win.webContents.send(channel, payload)
    } catch {
      /* renderer send failures are ignored */
    }
    // Work Unit 수집기도 롤을 탭한다. 굴린 세션은 새 세션 id 를 받고, `--resume` 이 그
    // 세션의 트랜스크립트에 이전 대화를 통째로 다시 적는다 — 알리지 않으면 수집기가 처음 보는
    // 세션으로 여겨 그 파일을 0 부터 읽고, 그것이 곧 켜기 전의 대화다(스펙 §16.1).
    // **claude 에서는 경로를 건네지 않는다.** 이 게시의 payload 에는 없고, 굴려서 띄운 프로세스가
    // 어느 파일을 쓸지는 그 세션의 statusLine 이 도착해야 정해진다(claudeCoordinator.ts 의 applyMeta 가 그것을
    // 기다린다). 추측 대신 세션 id 만 알리고, 파일 끝을 잡는 일은 수집기가 그 세션을 처음 보는
    // 회차로 미룬다. **codex 에서는 건네줄 수 있다**: 재개된 codex 는 새 파일을 만들지 않고 바로 이
    // dest 에 이어 쓰므로(아래 주석) 그 순간의 파일 끝이 곧 되쓰기가 끝난 자리다. 빈 대화로 굴릴 때는
    // `undefined` 이고, 그때는 claude 쪽처럼 수집기가 다음 회차에 끝을 잡는다.
    // **`oldSessionId` goes along too (Important 3).** The killed session's open task has to be
    // re-keyed onto the new one, or that session's exit event — which follows this — would
    // interrupt it for no reason: a usage limit is not a completion. claudeCoordinator.ts's roll() goes
    // kill → spawn → this publish with no await in between, so the killed session's real
    // (asynchronous) exit event is guaranteed to arrive after this notification. (A Host roll's exit
    // is held until this has run — hostRollView.) codex sessions create units too (a codex `/goal`, or
    // the task stub), so a codex roll re-keys its open unit the same way. **Whose roll it is goes along**
    // (`!opts.orchestration` is a Host roll): a work-units Host re-keyed its own roll already, and the
    // app sends it no second fork (appWorkUnits.fork).
    try {
      if (channel === 'session:rolled') {
        const p = payload as { oldSessionId: string; info: SessionInfo; dest?: string }
        workUnitForkRef?.(p.info.id, p.dest, p.oldSessionId, !opts.orchestration)
      }
    } catch {
      /* a Work Unit tap failure must not block rolling */
    }
    // The fork above is made once per roll (preflight C10), and the new pty's note records it: the note
    // keeps `rolledFrom` for the pty's life, so the adopter of a later app instance would otherwise fork
    // again and skip the transcript lines written while the app was closed. remember() does nothing for
    // a chat session (no pty note) or a fallback session (no Host).
    try {
      if (channel === 'session:rolled') {
        const p = payload as { oldSessionId: string; info: SessionInfo }
        core!.sessions.remember(p.info.id, { forkSeen: p.oldSessionId })
      }
    } catch {
      /* a note failure must not block rolling */
    }
    // The scheduler taps rolling events too — isolated in its own try, separate from the Slack
    // tap, so a throw out of rekey does not silently swallow the Slack notification (rolled) below.
    try {
      if (channel === 'session:rolled') {
        const p = payload as { oldSessionId: string; info: SessionInfo; dest?: string }
        scheduler.rekey(p.oldSessionId, p.info.id) // the schedule follows the roll chain
        if (opts.codex) {
          // dest: the rollout path copied into the target account just before an ordinary roll
          // (codexRolling.roll() carries it along). The respawn resumes, so codex appends to that very
          // file instead of creating a new one — it is what the watcher has to tail, and searching for a
          // newly created file would find nothing at all. It is handed over directly; the watcher starts
          // at the end of it so the turns from before the roll are not reported again. **`undefined` on
          // a blank-slate roll (Smart Resume)** — that respawn is a fresh `codex` with no rollout to
          // copy or hand over yet, so `register` below falls back to its own search, the same path a
          // brand-new session already takes (codexCoordinator.ts's `roll()` documents the same fallback at
          // its own `send('session:rolled', ...)` call).
          //
          // When rolling switches accounts the session respawns under a new sessionId and a new
          // rollout file appears — without re-registering, both turn-completion notifications and the
          // usage chips stop for good after the switch. `opts.codex` says this is a codex roll (the
          // codex coordinator's own send, or a Host roll of a codex session — ipc.ts asks the account),
          // so re-checking the provider is unnecessary. Unconditional for a pty session, matching
          // the spawn path: the chips are needed whether or not this session asked for Slack, and the
          // watcher gates the turn callback on info.slackNotify itself.
          //
          // **A chat session is registered here too, not just by its own `ready`.** A rolled chat
          // session's `ready` only fires ~1–3s later, once the respawned CLI completes its handshake,
          // and until then nothing in the watcher knows this session at all. What that costs is not
          // notifications — they are off for a chat session (`{ notifyTurns: false }`, below: it
          // announces its own turn ends from the protocol, so a watcher callback would make it two) —
          // nor the usage chips, which `register` resets along with `limits`/`context` anyway. It is
          // that `codexSessionIdFor` and `rolloutPathFor` have no answer for the new id during that
          // window, and everything that asks them (the history-resume guard, the rollout lookups) is
          // told this session does not exist. Registering here closes exactly that gap. `register`
          // replaces the entry wholesale (codexRolloutWatcher.ts), so `ready`'s later re-register does
          // not drift the flag back to its default; that is why the old Ruling 4c-6 skip is no longer
          // needed here.
          //
          // The old registration's native id is read before it is dropped — `unregister` erases it —
          // **and only when `p.dest` is there**, i.e. when this roll resumed the same thread onto a
          // copied rollout. A blank-slate roll (Smart Resume) starts a *different* thread and
          // codexRolling nulls `chain.codexSessionId` for it, so handing the old id over would have the
          // watcher's own `findRollout` narrow its search to the dead thread and hide the new rollout
          // for the whole handshake window.
          const rolledChatId = core!.chat.has(p.info.id)
            ? p.dest
              ? codexRollout.codexSessionIdFor(p.oldSessionId) ?? undefined
              : undefined
            : null
          codexRollout.unregister(p.oldSessionId)
          if (rolledChatId !== null) codexRollout.register(p.info, p.dest, rolledChatId, { notifyTurns: false })
          else if (!core!.chat.has(p.info.id)) codexRollout.register(p.info, p.dest)
        }
      } else if (channel === 'session:rollState') {
        // Suppress schedule firing during the roll-resume window (switching/trust/waiting/nudged).
        // codex rolling sends session:rollState too (switching/waiting/adopted/none). 'adopted' is not
        // one of the states that suppresses: it says a chain taken back from the Host cannot judge its
        // own limit, which is not a resume window, and the switch in handleRollState leaves it to the
        // default on purpose.
        scheduler.handleRollState(payload as RollStateEvent)
      }
    } catch {
      /* a schedule tap failure must not block rolling or the Slack notification */
    }
    // 오케스트레이션도 롤링 이벤트를 탭한다. 워커 세션이 롤되면 그 Dispatch 의 sessionId 를 새
    // 세션으로 옮겨야 한다 — 그 값이 worker_done 을 되돌려 묶는 유일한 키다. 다른 탭들과 같은
    // 이유로 자기 try 안에 격리한다. Host 가 굴린 롤은 건너뛴다(`opts.orchestration`): Host 가
    // 이미 옮겼다.
    try {
      if (opts.orchestration) {
        if (channel === 'session:rolled') {
          const p = payload as { oldSessionId: string; info: SessionInfo }
          orchRef?.onRolled(p.oldSessionId, p.info)
        } else if (channel === 'session:rollState') {
          // 정지 시점 스냅샷 — 이벤트를 통째로 넘긴다. 어떤 게시가 정지 에피소드의 시작인지
          // 가르는 일과 세션별 기억은 OrchRollTap 이 갖는다(core/orchestration/exec/rollTap.ts).
          orchRef?.onRollState(payload as RollStateEvent)
        }
      }
    } catch {
      /* an orchestration tap failure must not block rolling */
    }
    // Plugin Phase 3 (N3): the roll states of this app's own chains, for the Host's session events. A Host roll
    // (orchestration false) is the Host's own, which it records itself.
    try {
      if (opts.orchestration && channel === 'session:rollState') {
        const ev = payload as RollStateEvent
        const chat = core!.chat.has(ev.sessionId)
        const info = chat ? core!.chat.info(ev.sessionId) : core!.sessions.list().find((s) => s.id === ev.sessionId)
        sessionSignals.rollState(
          { id: ev.sessionId, kind: chat ? 'chat' : 'terminal', ...(info?.title ? { title: info.title } : {}), ...(info?.cwd ? { cwd: info.cwd } : {}) },
          ev
        )
      }
    } catch {
      /* a session signal failure must not block rolling */
    }
    // Slack notifications tap rolling events too, for both providers. Isolated so a tap exception does
    // not block rolling. Without this the SlackNotifier record stays on the old id, so turn
    // notifications stop after the switch, onRolled cannot cancel the scheduled exit timer so a false
    // session-exit goes out, and limit-reached, account-switch and reset notifications never arrive.
    //
    // While a Host owns Slack (Slack in the Host, spec §3.3), this app's own chains are forwarded to it: it
    // cannot see them. The forward is synchronous, so for a roll it goes out in the same turn as the
    // respawn's pty-spawn (the coordinators spawn and then send with no await between), behind it on the one
    // socket. The Host holds the new entry back while the old record stands (P7), so the `rolled` moves the
    // old thread onto the new id in either order and no second root is opened (Task 8 carry 2).
    try {
      if (slackOwnership.local()) {
        if (channel === 'session:rolled') {
          const p = payload as { oldSessionId: string; info: SessionInfo }
          slack.onRolled(p.oldSessionId, p.info)
        } else if (channel === 'session:rollState') {
          slack.onRollState(payload as RollStateEvent)
        }
      } else if (opts.orchestration) {
        // The Host owns Slack and cannot see this app's own chains (spec §3.3). A Host roll
        // (orchestration false) is the Host's own, and forwarding it back would announce it twice.
        if (channel === 'session:rolled') {
          const p = payload as { oldSessionId: string; info: SessionInfo; dest?: string }
          slackOwnership.forward({ kind: 'rolled', oldSessionId: p.oldSessionId, info: p.info, ...(p.dest ? { dest: p.dest } : {}) })
        } else if (channel === 'session:rollState') {
          slackOwnership.forward({ kind: 'roll-state', event: payload as RollStateEvent })
        }
      }
    } catch {
      /* a Slack tap failure must not block rolling */
    }
    // The desktop sink taps rolling events too, mirroring the Slack tap above. Isolated so an
    // exception here does not block rolling.
    try {
      if (channel === 'session:rollState') desktop.onRollState(payload as RollStateEvent)
    } catch {
      /* a desktop notification failure must not block rolling */
    }
    try {
      if (channel === 'session:rollState') needsRef?.rollState(payload as RollStateEvent)
    } catch {
      /* a failure of the list must not block rolling */
    }
  }
  /** Where a chain's snapshot goes (S6 R4, chat takeover spec §3.3): written into the note of the
   *  session's process, the pty's or the chat proc's, for the Host to carry on if this app goes away. A
   *  fallback session has no Host at all: remember() does nothing there. Shared by both coordinators. */
  const writeRollSnapshot = (id: string, snap: RollSnapshot): void =>
    writeRollSnapshotTo(id, snap, {
      isChat: (x) => core!.chat.has(x),
      rememberChat: (x, p) => core!.chat.remember(x, p),
      rememberPty: (x, p) => core!.sessions.remember(x, p)
    })
  /** Why a roll waits, when its respawn would start without the sandbox the chain runs in, for both coordinators: one line
   *  in the terminal tab, as output, in the app's language (the Host's twin writes its pty's ring, host/rolling.ts); for a
   *  chat, the chat's notice, which its pane words. */
  const tellRollRefusal = (id: string, reason: Message): void => {
    if (core!.chat.has(id)) core!.chat.notice(id, { key: 'rollRefused', reason })
    else core!.sessions.say(id, `\r\n[Astera] ${t(core!.lang, reason.key, reason.params)}\r\n`)
  }
  const rolling = new RollingCoordinator({
    // A chain's session may be a pty or a chat session (slice 4c); the coordinator says which through
    // `kind` and the rest is routed here, so neither coordinator imports a manager. A chat respawn
    // resumes by thread id — the same value a pty chain resumes by, under the chat manager's name for
    // it — and carries the chain's carry-on prompt as its first turn. The options are built by
    // chatSpawnOptsOf, the mapping the Host's roll uses too (chat takeover Task 2): it carries the
    // chain's restoreExtra into the new chat proc's note, the person's model, and the old session's
    // unattended policy.
    spawn: (opts) =>
      opts.kind === 'chat'
        ? core!.chat.spawn(
            chatSpawnOptsOf(opts, {
              unattendedOf: (x) => core!.chat.unattendedOf(x),
              // design F5 fix round 1 (Important 2/3): computed here, the same way ipc.ts's own
              // spawnSession does — synchronously, off the cache core.ts warms once at startup — rather
              // than threaded through RollingDeps.spawn's opts: this is a fact about the *target*
              // account's CLI on this machine's PATH, not about the chain claudeCoordinator.ts is tracking.
              bypassSignal: core!.bypassSignalFor(providerOf(opts.account))
            })
          )
        : core!.sessions.spawn(opts),
    // What the synchronous respawn above would otherwise look for on disk (the folder, Git Bash on win32,
    // and for a chain in the sandbox its git layout), looked for before the kill and without blocking this
    // thread: an offline drive fails the roll here, where it is rescheduled, instead of freezing every
    // window at the spawn.
    prepareSpawn: (account, cwd, agentProfileId, sandbox) =>
      core!.sessions.prepare({ account, cwd, ...(agentProfileId ? { agentProfileId } : {}), ...(sandbox ? { sandbox: true } : {}), ...(sandbox === 'required' ? { sandboxRequired: true } : {}) }),
    // Why a roll waits when the sandbox refused its respawn (Task 7 fix round 1), as the codex coordinator's
    tell: tellRollRefusal,
    // What the roll above carries: the model the person picked, read off the session being rolled
    // before it is killed. Terminal chains never reach this — the manager only knows chat sessions.
    chosenModelOf: (id) => core!.chat.chosenModelOf(id),
    chosenEffortOf: (id) => core!.chat.chosenEffortOf(id),
    // design F5 fix round 1 (Important 3): same "read before the kill" shape as chosenModelOf, for
    // the toolchain bypass a person already consented to for this chain.
    bypassedOf: (id) => core!.chat.bypassedOf(id),
    // A chat session takes a turn, not keys: the text goes through the session driver and the Enter
    // that follows it on a pty is a no-op here — the driver already sent the message. A refusal is
    // logged rather than thrown, because every caller of this dep is a timer with nobody to tell.
    write: (id, d) => {
      if (!core!.chat.has(id)) {
        core!.sessions.write(id, d)
        return
      }
      if (d === ENTER) return
      void sessionDriver
        .deliver(id, d)
        .catch((err) => rollingLog(`chat write refused session=${id}: ${String(err)}`))
    },
    kill: (id) => (core!.chat.has(id) ? core!.chat.kill(id) : core!.sessions.kill(id)),
    getAccount: (id) => {
      try {
        return core!.accounts.get(id)
      } catch {
        return null
      }
    },
    // The same verdict the account panel and the resume dialog show. A chain asks it on its tick and
    // skips an account that cannot authenticate (spec §15.2) — before this, a roll onto a logged-out
    // account copied the transcript and respawned into a CLI that immediately failed. Memoised: see
    // cachedLoginStatus above for why this path is and the IPC one is not.
    loginStatus: cachedLoginStatus,
    // A chat session writes no statusLine — it never calls the hook at all — so this would poll a file
    // that is never written. ipc pushes the same two facts in through onChatMeta instead.
    readStatusPayload: (id) => (core!.chat.has(id) ? Promise.resolve(null) : core!.statusLinePayload(id)),
    // What the limit evidence gate decides on. The screen phrase is only the trigger; whether to start a
    // roll or a wait is settled by asking the account for its usage — the statusLine snapshot freezes at
    // a stale value once a session halts on a limit, whereas this lookup is independent of session state.
    //
    // maxPercent rather than the max of the two windows: LIMIT_RE also matches the Opus, Sonnet, Fable
    // and credit limits, and those sit in buckets that never appear in five_hour/seven_day — judging on
    // the two windows alone would reject a genuine Opus limit as a false positive. USAGE_GATE_MAX_AGE_MS
    // pierces the default 5-minute cache so a near-threshold reading cannot reject the real limit later.
    //
    // The target is always the account that is running right now, so its accessToken is fresh (Claude
    // Code refreshes it at session start). Querying an account with no session would need the app to
    // refresh the token itself — a separate piece of work.
    readUsage: async (configDir) => {
      const u = await usageFetcher.get(configDir, USAGE_GATE_MAX_AGE_MS)
      // The peak carries maxPercent's own figure plus the reset time of the bucket it came from. That
      // time is what a block record needs when the session is halted — the phrase may never have been
      // printed and the statusLine snapshot is frozen by then (see RateLimitPeak).
      return u.status === 'ok' ? u.peak : null
    },
    send: (channel, payload) => fanOutRollEvent(channel, payload, { orchestration: true, codex: false }),
    // S6 R4, chat takeover §3.3: the chain written into its process's note (the pty's or the chat
    // proc's), for the Host to carry on if this app goes away. A fallback session has no Host at all:
    // remember() does nothing there (writeRollSnapshot).
    snapshot: writeRollSnapshot,
    log: rollingLog,
    lang: () => core!.lang,
    blocks,
    persistConfig: (sid, cfg) => {
      // fire-and-forget — a persist failure must not block rolling
      void core!.rollConfig.set(sid, cfg).catch(() => {})
    },
    orchEnv: () => orchRef?.orchEnv(),
    // Job Continuity: binds the native session id to the open Dispatch as soon as the coordinator learns it.
    onNativeSession: (sid, native) => orchRef?.onNativeSession(sid, native),
    // Job 워커의 재개 packet(Task 4b/4c), 없으면(탭 세션이거나 서버가 서지 못했으면) 탭
    // 브리핑으로 저하한다 — resumeTextDep 의 JSDoc(fix wave 최종, F1/F3).
    resumeText: resumeTextDep,
    // 한도에 걸린 세션을 어떻게 이어갈지(Task 1 의 설정) — orchEnv 와 같은 이유로 getter 다: 값이
    // 설정 화면에서 앱 수명 중간에 바뀌고, 이 코디네이터는 그보다 먼저 만들어진다. codexRolling 의
    // 같은 배선과 같은 자리, 같은 값이다.
    resumeStrategy: () => core!.appSettings.getResumeStrategy()
  })

  // Codex account rolling. Uses the same log file and event channels as the Claude coordinator, but
  // does not depend on statusLine or Slack.
  const codexRolling = new CodexRollingCoordinator({
    // Routed by kind exactly as the claude coordinator's is, and for the same reason — see its own
    // comment. `resumePrompt` has no counterpart here: it is the argument behind `codex resume <id>`,
    // and a chat session is not started from a command line, so a chat roll carries its prompt as
    // `initialPrompt` (codexCoordinator.ts's roll() sends only that one for a chat chain).
    spawn: (opts) =>
      opts.kind === 'chat'
        ? core!.chat.spawn(
            chatSpawnOptsOf(opts, {
              unattendedOf: (x) => core!.chat.unattendedOf(x),
              // design F5 fix round 1 (Important 2/3) — same as the claude coordinator's own callback.
              bypassSignal: core!.bypassSignalFor(providerOf(opts.account))
            })
          )
        : core!.sessions.spawn(opts),
    // What the synchronous respawn above would otherwise look for on disk (the folder, Git Bash on win32,
    // and for a chain in the sandbox its git layout), looked for before the kill and without blocking this
    // thread: an offline drive fails the roll here, where it is rescheduled, instead of freezing every
    // window at the spawn. A chat chain's respawn is an app-server, whose sandbox needs no --no-daemon (`chat`).
    prepareSpawn: (account, cwd, agentProfileId, sandbox, kind) =>
      core!.sessions.prepare({ account, cwd, ...(agentProfileId ? { agentProfileId } : {}), ...(sandbox ? { sandbox: true } : {}), ...(kind === 'chat' ? { chat: true } : {}) }),
    // design F5 fix round 1 (Important 3): claudeCoordinator.ts's own dep, same contract.
    bypassedOf: (id) => core!.chat.bypassedOf(id),
    // As the claude side's: a roll that starts a new thread has no other word of the model.
    chosenModelOf: (id) => core!.chat.chosenModelOf(id),
    chosenEffortOf: (id) => core!.chat.chosenEffortOf(id),
    kill: (id) => (core!.chat.has(id) ? core!.chat.kill(id) : core!.sessions.kill(id)),
    write: (id, d) => {
      if (core!.chat.has(id)) {
        // A chat session takes a turn, not keys — the claude coordinator's write dep carries the whole
        // argument. A chat chain reaches here from one place: `resumeInPlace`, the single-account path
        // where a wait ends on the account the session is already on. Its carry-on text goes through the
        // driver and the Enter that follows it on a pty is a no-op, because the driver has already sent
        // the message. (The coordinator's other write is the answer to the model-switch prompt, which is
        // a pty screen a chat session does not have.)
        if (d === ENTER) return
        void sessionDriver
          .deliver(id, d)
          .catch((err) => rollingLog(`[codex] chat write refused session=${id}: ${String(err)}`))
        return
      }
      try {
        core!.sessions.write(id, d)
      } catch {
        /* a write failure must not break the chain — the prompt just stays up */
      }
    },
    asks,
    tell: tellRollRefusal,
    getAccount: (id) => {
      try {
        return core!.accounts.get(id)
      } catch {
        return null
      }
    },
    // The same verdict the account panel and the resume dialog show. A chain asks it on its tick and
    // skips an account that cannot authenticate (spec §15.2) — before this, a roll onto a logged-out
    // account copied the transcript and respawned into a CLI that immediately failed. Memoised: see
    // cachedLoginStatus above for why this path is and the IPC one is not.
    loginStatus: cachedLoginStatus,
    send: (channel, payload) => fanOutRollEvent(channel, payload, { orchestration: true, codex: true }),
    // S6 R4, chat takeover §3.3: the chain written into its process's note (the pty's or the chat
    // proc's), for the Host to carry on if this app goes away. A fallback session has no Host at all:
    // remember() does nothing there (writeRollSnapshot).
    snapshot: writeRollSnapshot,
    log: (m) => rollingLog(`[codex] ${m}`),
    lang: () => core!.lang,
    blocks,
    persistConfig: (sid, cfg) => {
      void core!.rollConfig.set(sid, cfg).catch(() => {}) // fire-and-forget
    },
    orchEnv: () => orchRef?.orchEnv(),
    // Job Continuity: binds the native session id to the open Dispatch as soon as the coordinator learns it.
    onNativeSession: (sid, native) => orchRef?.onNativeSession(sid, native),
    // Job 워커의 재개 packet(Task 4b/4c) — claudeCoordinator.ts 의 같은 필드, 같은 resumeTextDep 이다.
    resumeText: resumeTextDep,
    // 한도에 걸린 세션을 어떻게 이어갈지(Task 1 의 설정) — orchEnv 와 같은 이유로 getter 다: 값이
    // 설정 화면에서 앱 수명 중간에 바뀌고, 이 코디네이터는 그보다 먼저 만들어진다.
    resumeStrategy: () => core!.appSettings.getResumeStrategy(),
    // A rollout the locate finds is mapped only when this session's own codex holds it (rolloutOwner.ts), with the
    // rollout watcher's reader (one per platform, so one PowerShell helper for both on Windows)
    rolloutOwner: {
      pidOf: (sid) => core?.sessions.pidOf(sid) ?? null,
      read: rolloutOwnerReader(process.platform)
    }
  })
  codexRollingRef = codexRolling
  // Agent orchestration: an HTTP server embedded in the app plus the astera CLI let an agent spawn
  // worker sessions on another vendor. registerIpc does the startup (spawnSession and busyState,
  // which the coordinator requires, are owned by ipc.ts) — here it gets the same share as every
  // other subsystem: a log file (userData/orchestration.log, same pattern as rolling.log and
  // slack.log) and shutdown cleanup.
  const orchLogFile = path.join(app.getPath('userData'), 'orchestration.log')
  const orchLog = lineLog(orchLogFile)
  // The app's side of the Astera Host channel. Its own file, beside rolling.log, slack.log and
  // orchestration.log — one per subsystem. The Host writes host/host.log from its end; this is the
  // other end of the same conversation, and somebody asking why Settings says Not connected has to
  // find it under a name that says Host rather than buried in an unrelated subsystem's log.
  const hostLog = lineLog(path.join(app.getPath('userData'), 'host-client.log'))
  registerIpc(
    core,
    win,
    attention, // required (ipc.ts's own comment says why it moved ahead of the optional parameters)
    pendingPrompt,
    rolling,
    {
      notifier: slack,
      store: slackStore,
      // A settings save is applied by whichever process owns Slack (ownership.configChanged): here, which
      // rebuilds the socket too, or in the Host through slack-reload.
      ownership: slackOwnership
    },
    codexRolling,
    scheduler,
    codexRollout,
    {
      log: orchLog,
      logPath: orchLogFile,
      onStarted: (h) => {
        orchRef = h
      },
      // fix wave 최종, F1: called unconditionally, regardless of whether orchestration ever starts —
      // see OrchWiring.onTabResumeReady's JSDoc (ipc.ts) and resumeTextDep above.
      onTabResumeReady: (fn) => {
        tabResumeTextRef = fn
      },
      deliverChat: (sid, text, by) => sessionDriver.deliver(sid, text, by),
      onAgentSendReady: (call) => {
        agentSendRoute = call
      },
      onAsksReady: (route) => {
        asksRoute = route
      }
    },
    () => refreshTrayMenu(win), // rebuild Open/Quit in the new language after settings.setLang
    // 위 두 send 탭이 부를 자리를 받아 둔다. registerIpc 가 돌아오면서 바로 채워지고,
    // 탭은 그보다 훨씬 뒤인 첫 롤에서야 돌므로 순서 문제는 없다(orchRef 와 같은 모양).
    (notify) => {
      workUnitForkRef = notify
    },
    desktop,
    agentGuests,
    {
      log: hostLog,
      // S6 D4: the same registry both coordinators share, exchanged with a Host that speaks `blocks`.
      blocks,
      // A roll the Host made and pushed (S6 §3.4) costs the app what its own rolls cost, except the
      // orchestration tap: the Host already rekeyed the Dispatch, and hostRollView (ipc.ts) passes
      // `orchestration: false` — pinned by its tests rather than here.
      fanOutRollEvent,
      // Plugin Phase 3 (N3): handed the Host client in registerIpc, which also feeds it the chat events.
      sessionSignals,
      // Release step 7: the desktop notifier above titles an agent terminal by the name a person gave it
      onAgentTerminalStates: (states) => {
        agentTerminalStatesRef = states
      },
      // IDE-04: what needs a person lists the sessions at a usage limit
      onNeeds: (needs) => {
        needsRef = needs
      },
      declined,
      // Handed over as soon as the client exists, whether or not a Host is ever reached — the same
      // shape as onTabResumeReady above. Read from will-quit.
      onHostClientReady: ({ stop, retire, survivesUpdate }) => {
        hostClientStopRef = stop
        hostClientRetireRef = retire
        hostSurvivesUpdateRef = survivesUpdate
      }
    },
    panelGuests,
    remoteGuests
  )
  // No tray on Linux. With close quitting for real there is nothing to hide, so the menu's
  // Open/Quit would only repeat what the window and its close button already do — while tying the
  // app to AppIndicator support the desktop may not have. refreshTrayMenu guards on `tray?.`, so the
  // language-change callback wired just above stays correct with no tray to rebuild.
  if (process.platform !== 'linux') createTray(win)

  // Start the history file watcher in the background once the window is shown (live updates). Not
  // awaited, so it does not block window creation.
  // The unregistered-dir scan comes first, and the watcher is started after it rather than alongside:
  // both of these used to run in parallel, and reload() then closed the watcher startBackground() was
  // still registering — so the watcher was built twice and startBackground()'s promise never settled
  // (nothing awaited it, so the leak was invisible). The scan reads only the home directory, so the
  // sidebar shows registered accounts first and gains the ghosts a moment later; refresh() is what
  // makes the renderer re-query with them included.
  void core
    .refreshGhostAccounts()
    .then(() => core!.history.refresh())
    .then(() => core!.history.startBackground())

  // Registered outside the isPackaged block below, unlike the rest of the update channels, because
  // the renderer asks this on every mount and a dev build has a real answer for it: `updateCampaign`
  // starts as null, and null is "no campaign". Left inside, the handler simply did not exist in dev,
  // and Electron logged "No handler registered for 'update:campaignState'" from the main process on
  // every boot — twice, since StrictMode mounts the effect twice. The renderer's own `.catch()`
  // cannot suppress that: Electron writes it before the rejection is handed back.
  //
  // Its sibling `update:dismissCampaign` stays inside on purpose. Dismissing needs a campaign to
  // have been shown, which cannot happen without the updater, so nothing ever calls it in dev.
  ipcMain.handle('update:campaignState', () => updateCampaign)

  // The manual-install copy this app runs from, when it does (manualInstallCopyOf says how a person ends up there): the
  // renderer says so and offers to install it into /Applications. Outside the isPackaged block for the reason above —
  // the renderer asks on every mount, and a dev build's answer is simply null.
  const runningCopy =
    process.platform === 'darwin' && app.isPackaged ? manualInstallCopyOf(app.getPath('exe'), UPDATER_CACHE_DIR) : null
  ipcMain.handle('update:copyLocation', () => runningCopy)
  // Installs the copy and arranges the relaunch from /Applications; the renderer then quits, as on the manual install
  // path, and the relaunch happens when this process has exited (so the single-instance lock is free by then).
  ipcMain.handle('update:installCopy', async (): Promise<{ ok: true } | { ok: false; message: string } | { ok: false; cancelled: true }> => {
    const ulog = lineLog(path.join(app.getPath('userData'), 'updater.log'))
    if (runningCopy === null) return { ok: false, message: 'not running from a manual-install copy' }
    try {
      const installed = await installCopyToApplications({
        bundle: runningCopy,
        io: {
          exists: (p) => fsp.access(p).then(() => true, () => false),
          trash: (p) => shell.trashItem(p),
          run: async (file, args) => void (await promisify(execFile)(file, args))
        }
      })
      // The renderer quits next: asked here, before the relaunch is arranged (it starts its helper at once), and the
      // agreement then covers that quit. Kept, the copy stays installed and this app goes on running.
      if (!(await quitGuard.confirm())) return { ok: false, cancelled: true }
      app.relaunch({ execPath: path.join(installed, 'Contents', 'MacOS', path.basename(app.getPath('exe'))) })
      ulog(`manual-install copy installed: ${runningCopy} -> ${installed}`)
      return { ok: true }
    } catch (e) {
      const message = (e as Error)?.message ?? String(e)
      ulog(`ERROR installing the manual-install copy failed: ${message}`)
      return { ok: false, message }
    }
  })

  // Auto-update: pulled from public GitHub Releases with no credentials. Progress is surfaced both
  // to a file log (userData/updater.log) and to the renderer (shown in the title bar).
  if (app.isPackaged) {
    const flog = lineLog(path.join(app.getPath('userData'), 'updater.log'))
    // The last state pushed, so a check that runs out of time knows what the screen is showing
    // (afterCheckTimeout).
    const updateStates = createUpdateStateTracker()
    const push = (s: UpdateStatus): void => {
      updateStates.record(s)
      flog(JSON.stringify(s))
      try {
        if (!win.isDestroyed()) win.webContents.send('update:status', s)
      } catch {
        /* renderer send failures are ignored */
      }
    }
    push({ state: 'init', version: app.getVersion() })
    const installNotice = createInstallNotice({ platform: process.platform, push, last: () => updateStates.last() })
    import('electron-updater')
      .then((mod) => {
        // electron-updater is CommonJS, so depending on the dynamic import's interop autoUpdater can
        // sit under default (0.1.6-0.1.8 destructured it off the top level, got undefined, and failed
        // silently). Try both shapes.
        const autoUpdater: AppUpdater | undefined =
          (mod as { autoUpdater?: AppUpdater }).autoUpdater ??
          (mod as { default?: { autoUpdater?: AppUpdater } }).default?.autoUpdater
        if (!autoUpdater) {
          push({ state: 'error', message: t(core!.lang, 'update.tb.autoUpdaterMissing') })
          return
        }
        // Auto-download is on: a found version starts downloading immediately, so the user only has
        // to press "Install now" once it has arrived. The Download buttons stay in place as the
        // fallback for the window before the download starts and for one that failed.
        autoUpdater.autoDownload = true
        autoUpdater.logger = {
          info: (m) => flog(`INFO ${m}`),
          warn: (m) => flog(`WARN ${m}`),
          error: (m) => flog(`ERROR ${m}`),
          debug: () => {}
        }
        // Failures from the automatic (periodic) check are not surfaced to the user — the backoff is
        // what handles errors that showed up over and over outside the internal network. Only a check
        // the user pressed themselves pushes an error state.
        let userInitiatedCheck = false
        const settleCheck = (): void => {
          userInitiatedCheck = false
        }

        // **Downloaded is not the same as installable on macOS.** electron-updater announces
        // 'update-downloaded' before Squirrel.Mac has looked at the build at all, and on an
        // ad-hoc-signed release Squirrel then refuses it every time — permanently, for the reason
        // manualInstall.ts sets out. Left at that, the app offers "restart and install" for a build
        // that cannot be installed, and pressing it does nothing whatsoever.
        //
        // So the native updater is watched directly for the verdict electron-updater does not pass
        // on. It is the same object electron-updater drives internally, so this only listens; it
        // never drives it. Guarded to darwin because Squirrel.Mac is the only updater with this
        // split, and electron's autoUpdater has no meaning on Linux.
        let staging: StagingState = NOTHING_STAGED
        let downloaded: { version: string; file: string } | null = null
        const advanceStaging = (e: StagingEvent): void => {
          const before = staging
          staging = reduceStaging(staging, e)
          // Announced once, on the edge. The refusal arrives about a second after the download, so
          // without this the person is looking at an install button that already cannot work.
          if (staging.refused && !before.refused)
            push({ state: 'manual', version: downloaded?.version, message: staging.refused })
        }
        if (process.platform === 'darwin') {
          squirrel.on('update-downloaded', () => advanceStaging({ type: 'staged' }))
          squirrel.on('error', (e) => advanceStaging({ type: 'error', message: e?.message ?? String(e) }))
        }

        autoUpdater.on('checking-for-update', () => {
          advanceStaging({ type: 'check' }) // a newer version would replace whatever was judged before
          push({ state: 'checking' })
        })
        autoUpdater.on('update-available', (i) => {
          push({ state: 'available', version: i.version })
          settleCheck()
        })
        autoUpdater.on('update-not-available', (i) => {
          push({ state: 'uptodate', version: i.version })
          settleCheck()
        })
        autoUpdater.on('download-progress', (p) =>
          push({ state: 'downloading', percent: Math.round(p.percent) })
        )
        autoUpdater.on('update-downloaded', (i) => {
          // The file itself, straight from the event, rather than a guess at electron-updater's
          // cache layout — it is what the manual path unpacks, and it has already been checked
          // against the sha512 in the feed by the time this fires.
          downloaded = { version: i.version, file: i.downloadedFile }
          advanceStaging({ type: 'downloaded' })
          push({ state: 'downloaded', version: i.version })
        })
        autoUpdater.on('error', (e) => {
          installNotice.failed()
          const message = e?.message ?? String(e)
          if (userInitiatedCheck) push({ state: 'error', message })
          else flog(`WARN automatic check failed (not surfaced to the user): ${message}`)
          settleCheck()
        })

        // Periodic check: 24 hours after a success; as failures pile up, 1h -> 2h -> 4h -> 6h cap.
        // A successful check rolls the failure counter back.
        let checkTimer: NodeJS.Timeout | null = null
        let consecutiveFailures = 0
        const scheduleNextCheck = (): void => {
          if (checkTimer) clearTimeout(checkTimer)
          const delay = nextCheckDelayMs(consecutiveFailures)
          flog(`next auto check: ${Math.round(delay / 60_000)}min (consecutive failures ${consecutiveFailures})`)
          checkTimer = setTimeout(() => void runAutomaticCheck(), delay)
        }
        // checkForUpdates has no deadline of its own; a feed that never answers would leave
        // "checking" on screen for good (core/update/checkTimeout.ts). On the deadline the screen is
        // put back and the wait is logged; the check itself cannot be cancelled and may still land.
        const checkOnce = async (userInitiated: boolean): Promise<'done' | 'timedOut'> => {
          const r = await checkWithTimeout(
            () => autoUpdater.checkForUpdates(),
            UPDATE_CHECK_TIMEOUT_MS,
            () => flog(`WARN update check timed out after ${UPDATE_CHECK_TIMEOUT_MS / 1000}s (${userInitiated ? 'manual' : 'automatic'})`)
          )
          if (r !== 'timedOut') return 'done'
          const next = afterCheckTimeout(updateStates.last(), userInitiated, updateStates.beforeCheck())
          if (next && 'messageKey' in next)
            push({
              state: 'error',
              message: t(core!.lang, next.messageKey, { seconds: UPDATE_CHECK_TIMEOUT_MS / 1000 })
            })
          else if (next) push(next)
          if (userInitiated) settleCheck()
          return 'timedOut'
        }
        const runAutomaticCheck = async (): Promise<void> => {
          try {
            if ((await checkOnce(false)) === 'timedOut') throw new Error('timed out')
            consecutiveFailures = 0
          } catch (e) {
            consecutiveFailures += 1
            flog(`WARN automatic check failed ${consecutiveFailures}x: ${(e as Error)?.message ?? String(e)}`)
          }
          scheduleNextCheck()
        }

        ipcMain.handle('update:check', async () => {
          userInitiatedCheck = true
          try {
            if ((await checkOnce(true)) === 'done') consecutiveFailures = 0
          } catch {
            /* the state is delivered through the error event */
          }
          scheduleNextCheck() // a manual check resets the cycle too — 24 hours from now is right
        })
        ipcMain.handle('update:download', async () => {
          try {
            await autoUpdater.downloadUpdate()
          } catch {
            /* the state is delivered through the error event */
          }
        })
        ipcMain.handle('update:install', async (): Promise<InstallOutcome> => {
          // The macOS fallback, taken only once Squirrel has actually refused this build. Nothing is
          // downloaded here: autoDownload already fetched and checksummed the zip, so this unpacks
          // what is on disk, strips the quarantine attribute that would otherwise make Gatekeeper
          // block the new app, and shows it to the person in Finder to drag into /Applications.
          // The app does not quit itself on this path — the renderer asks first, then quits, so the
          // Finder window is not the only thing left explaining what just happened.
          if (installRoute(process.platform, staging) === 'manual') {
            if (!downloaded) {
              // Refused with nothing on disk to offer. Not reachable through the button (the button
              // only appears after a download) but a handler must not lie about what it did.
              flog('ERROR manual install requested with no downloaded file')
              return { mode: 'failed', message: t(core!.lang, 'update.manual.noFile') }
            }
            try {
              const appPath = await extractForManualInstall({
                downloadedFile: downloaded.file,
                version: downloaded.version
              })
              flog(`manual install prepared: ${appPath}`)
              shell.showItemInFolder(appPath)
              return { mode: 'manual', appPath }
            } catch (e) {
              const message = (e as Error)?.message ?? String(e)
              flog(`ERROR manual install failed: ${message}`)
              return { mode: 'failed', message }
            }
          }

          // The app quits from here on: files not saved are asked about first, and a refusal touches nothing
          if (!(await quitGuard.confirm())) return { mode: 'cancelled' }
          // Said while there is a window to say it in; asked again after, for what was typed in the meantime
          if (!(await installNotice.show(downloaded?.version, () => quitGuard.confirm()))) return { mode: 'cancelled' }

          // **The Host is left running wherever it can be.** That is the point of having one: its
          // sessions carry on through the install and the new version takes them back. macOS and
          // Linux replace a running binary without complaint, so this was always true there.
          //
          // On win32 it is true only once the Host runs from its own runtime outside the install
          // directory (docs/superpowers/specs/2026-09-14-host-runtime-design.md). Spawned from the
          // app's own executable — this version's fallback, and every version up to 1.3.19 — it pins
          // `Astera.exe` and the installer cannot write over it; worse, killing one while this app
          // still watches the address only gets a fresh one started a second later, which is what
          // made installing 1.3.18 give up and say the app could not be closed. So on that path the
          // Host still stands down first, and `survivesUpdate` is what tells the two apart.
          //
          // Awaited, and a failure is not one: the point is to be gone, and a Host that never
          // answered is already that. quitAndInstall follows either way — the installer's own
          // customCheckAppRunning (build/installer.nsh) is the net under this.
          // **And `astera runtime serve` starts no Host while the installer runs** (remote runtime design §2.9): the
          // hold names this process and lasts ten minutes, so an installer that dies does not keep the Runtime down.
          // The next app removes it at boot. Best effort, like the retire below.
          try {
            writeUpdateHold(app.getPath('userData'), { pid: process.pid, until: Date.now() + UPDATE_HOLD_MS })
          } catch {
            /* a hold that could not be written only means serve may race the installer, as before */
          }
          if (!(hostSurvivesUpdateRef?.() ?? process.platform !== 'win32')) {
            try {
              await hostClientRetireRef?.()
            } catch {
              /* already gone, or never there */
            }
          }
          autoUpdater.quitAndInstall()
          return { mode: 'auto' }
        })

        // Update campaign. The policy is fetched from the same address with the same token as the
        // feed. Any lookup or parse failure means no campaign — a policy or network problem must not
        // block or nag the user. The verdict can land either before or after the renderer mounts, so
        // both a push and a query are provided — and the query is registered above this block, since
        // it has an answer even where the updater does not run.
        ipcMain.handle('update:dismissCampaign', async (_e, id: unknown) => {
          if (typeof id !== 'string' || !id.trim()) return
          if (updateCampaign?.id === id) updateCampaign = null
          await core!.appSettings.setDismissedCampaignId(id)
          flog(`campaign dismissed: ${id}`)
        })
        void (async () => {
          const policyUrl = readPolicyUrl()
          if (!policyUrl) return
          const campaign = await loadPolicy(policyUrl, fetch)
          const appVersion = app.getVersion()
          const dismissedId = core!.appSettings.getDismissedCampaignId()
          if (!shouldApplyCampaign({ campaign, appVersion, dismissedId })) return
          updateCampaign = { id: campaign!.id, mode: campaign!.mode }
          flog(`campaign applied: id=${campaign!.id} mode=${campaign!.mode} version=${appVersion}`)
          try {
            if (!win.isDestroyed()) win.webContents.send('update:campaign', updateCampaign)
          } catch {
            /* send failures are ignored — the renderer also gets this via update:campaignState */
          }
        })()

        // Check once at startup, then arm the periodic check. With autoDownload=true a found version
        // starts downloading as soon as a check reports it.
        void runAutomaticCheck()
      })
      .catch((e) => push({ state: 'error', message: `updater load failed: ${e?.message ?? String(e)}` }))
  }
})

app.on('before-quit', () => {
  if (quitGuard.held()) return
  // Server file downloads stop and leave no part file (server file operations design): nothing of the person's is lost
  cancelAllServerDownloads()
  slackOwnershipRef?.dispose() // no hand-back may open a socket while quitting
  slackOwnershipRef = null
  void slackInboxControllerRef?.stop() // Slack inbound socket cleanup — a failure must not block quit
  slackInboxControllerRef = null
  // What the logs hold so far, written now (stage 3, task 3): a quit that never reaches will-quit (a
  // crash in a window's teardown) still leaves them on disk. Synchronous, once — acceptable at quit.
  flushAllLogsSync()
  // And the plugin audit's records and the counts still open in their windows, the same way
  pluginAudit.drainSync()
})
// win32 quits once every window is closed. macOS has the opposite convention, and it genuinely fits
// this app — sessions keep running in the background, and rolling and Slack notifications need to
// stay alive. The only real quit paths are the tray's 'Quit', the mac app menu's Cmd+Q, and — on
// Linux, where there's no tray to hide to — an ordinary window close (all three go through app.quit).
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
app.on('will-quit', () => {
  // Only removes a file naming this process, so the instance that lost the lock leaves the other's.
  clearAppRunning(app.getPath('userData'), process.pid)
  if (!core) return
  // **Whether quitting ends a pty is now a question, and it is asked per pty** (slice 2 design §1).
  // While they were all this process's own children, ending them here was the only honest thing to
  // do: an orphaned agent keeps spending tokens with nobody able to reach it. One the Host owns is
  // its child instead, `sessions.kill` reaches across the socket and ends the real process, and
  // running this cleanup on it would leave the terminals surviving a crash but not an ordinary quit
  // — the exact inverse of what the slice promises.
  //
  // Both kinds can be live at once: the Host takes a moment to start, and a session, Run or terminal
  // made before it answered went to node-pty. Asking "is a Host installed" would sweep those into
  // whichever branch the answer chose, so each manager is asked about its own ptys instead. The
  // router wrote the answer onto each handle at the moment it chose the factory — see
  // `PtyLike.outlivesApp`. With no Host every pty is the app's own and this runs exactly as it did
  // before a Host existed: same teardown, same order.
  for (const s of core.sessions.runningAppOwned()) {
    try {
      core.sessions.kill(s.id)
    } catch {
      /* so one failed kill does not block cleanup of the remaining sessions */
    }
  }
  // The chat sessions' line processes, on exactly the same terms. Their handles carry the same
  // `outlivesApp` the router wrote onto the ptys, so the Host's are left running and the app's own
  // children are ended — an orphaned `codex app-server` would otherwise sit there with nobody able to
  // reach it, which is the same harm the loop above exists to prevent.
  for (const s of core.chat.runningAppOwned()) {
    try {
      core.chat.kill(s.id)
    } catch {
      /* so one failed kill does not block cleanup of the remaining chat sessions */
    }
  }
  try {
    codexRollingRef?.stop()
  } catch {
    /* a coordinator cleanup failure must not block quit */
  }
  try {
    schedulerRef?.stop() // schedule timer cleanup
  } catch {
    /* shutdown cleanup failures are ignored */
  }
  try {
    codexRolloutRef?.stop() // codex rollout watcher polling cleanup
  } catch {
    /* shutdown cleanup failures are ignored */
  }
  // Both of these end ptys, so both skip the Host's for the same reason the session loop above does
  // — a Run's dev server and a project terminal survive a quit exactly as an agent session does.
  // A run the app owns still gets the tree kill it always got, which is the whole reason this is a
  // per-pty question: only that reaches the build's own children (`RunManager.stopAppOwned`).
  try {
    core.run.stopAppOwned()
  } catch {
    /* a run cleanup failure must not block quit */
  }
  try {
    core.terminal.closeAppOwned() // project terminal cleanup
  } catch {
    /* shutdown cleanup failures are ignored */
  }
  try {
    orchRef?.stop() // close the orchestration server + delete the token file
    orchRef = null
  } catch {
    /* shutdown cleanup failures are ignored */
  }
  try {
    // The Host client's socket and its retry timers. Nothing is awaited: `stop()` has done its work
    // by the time it returns, and asynchronous cleanup may not finish before the process ends
    // (OrchWiring.onStarted's JSDoc, ipc.ts, on why these are all synchronous).
    void hostClientStopRef?.()
    hostClientStopRef = null
  } catch {
    /* shutdown cleanup failures are ignored */
  }
})
// Registered after the cleanup above, so it runs after it: the lines that cleanup writes are on disk
// too before the process ends (stage 3, task 3). Separate so the cleanup's early return (no core yet)
// cannot skip it. The process's own `exit` hook (logWriter.ts) flushes once more for anything later.
// **A few milliseconds are left open here** (review I1): Electron does not wait on a promise from
// will-quit, so unlike the Host's `leave` this cannot `await flushAll()`. An async append that started
// within the last flush (at most one, LOG_FLUSH_MS apart) may land after these sync lines, or be lost
// if the process ends before the thread pool writes it. The writer skips rotation while one is in
// flight, so no line goes into a file that is being renamed.
app.on('will-quit', () => {
  flushAllLogsSync()
  pluginAudit.drainSync()
})
