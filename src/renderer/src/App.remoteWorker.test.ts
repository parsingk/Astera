// R3 gap 1 (2026-12-22 design): App's wiring of a remote worker that waits on a person — the poll that keeps watching the
// chosen Runtime and notifies, and the buttons and notification that open the worker's tab. App cannot be rendered here,
// so its source is pinned.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

const src = readFileSync(new URL('./App.tsx', import.meta.url), 'utf8')
const between = (from: string, to: string): string => {
  const at = src.indexOf(from)
  expect(at, from).toBeGreaterThan(-1)
  return src.slice(at, src.indexOf(to, at))
}

describe('the remote Jobs poll', () => {
  const effect = between('// **The remote list**', '// 배경 재생성이 끝나면')
  it('runs while a remote Runtime is the choice, the view or sidebar open or not', () => {
    expect(effect).toContain('remotePollReady({ runtimeId: jobsRuntime,')
    expect(effect).not.toMatch(/jobsOpen|sidebarOpen/)
  })
  it('slows down while the window is hidden instead of stopping', () => {
    expect(effect).toContain('() => (document.hidden ? REMOTE_JOBS_HIDDEN_POLL_MS : REMOTE_JOBS_POLL_MS)')
    expect(effect).not.toContain('paused: () => document.hidden')
  })
  it('notifies each new wait, from a baseline the effect starts afresh for each Runtime and project', () => {
    expect(effect).toMatch(/let baseline: OrchSnapshot \| null = null/)
    expect(effect).toContain('newWaits(baseline, snapshot)')
    expect(effect).toContain('baseline = nextBaseline(baseline, snapshot)')
    expect(effect).toContain('const key = remoteSessionKey(jobsRuntime, w.sessionId)')
    expect(effect).toContain('window.api.notify.remoteWaiting({ key, title: w.title })')
  })
  // R3 final review I4: an open tab's own watch already notifies its wait; the poll does not say it a second time
  it('leaves a wait whose worker has an open tab to that tab', () => {
    expect(effect).toMatch(/if \(remoteSessionsRef\.current\.some\(\(s\) => s\.key === key\)\) continue/)
    expect(src).toMatch(/const remoteSessionsRef = useRef\(remoteSessions\)\s*\n\s*remoteSessionsRef\.current = remoteSessions/)
  })
})

describe("opening a remote worker's tab", () => {
  it('the remote Jobs list opens it', () => {
    const el = between('snapshot={remoteSnapshot}', '/>')
    expect(el).not.toContain('canOpenSession={() => false}')
    expect(el).toContain('onOpenSession={(sessionId) => void openRemoteWorker(jobsRuntime, sessionId)}')
  })
  it('a remote Run detail opens it, a local one its local tab', () => {
    const el = between('runtimeId={openRun.runtimeId}', 'onShowOlderJournal=')
    expect(el).toContain('openRun.runtimeId ? true :')
    expect(el).toContain('void openRemoteWorker(openRun.runtimeId, sessionId)')
  })
  it('finds the session in the Runtime list, says when it ended, and says a list that did not come as what it is', () => {
    const fn = between('const openRemoteWorker = async', '\n  }\n')
    expect(fn).toContain("remoteCall(runtimeId, 'sessions-list', {})")
    expect(fn).toContain('workerRowOf(')
    expect(fn).toContain('openRemoteSession(refOf(runtimeId, found))')
    expect(fn).toContain("t('jobs.remoteWorker.ended')")
    // R3 final review I3: a Runtime that did not answer is not a session that ended
    expect(fn).toContain("t('remote.session.failed', { message: found.failed })")
    expect(fn).toContain('callErrorText(err)')
  })
  it('a notification click opens it when its tab is not open', () => {
    const handler = between("window.api.on('notify:activate'", 'selectWorkbenchTabRef.current?.(sessionTab(sessionId))')
    expect(handler).toContain('parseRemoteSessionKey(sessionId)')
    expect(handler).toContain('openRemoteWorkerRef.current(')
  })
})

// R3 gap 2: the banner's "켜기" turns the server's Astera on and says what came of it
describe("turning a server's Astera on", () => {
  it('the banner turns it on over remote.startServer and holds the button while it runs', () => {
    const banner = between('<ServerLinkBanner', '/>')
    expect(banner).toContain('turningOn={turningOnServer === workspaceServerRoot.runtimeId}')
    expect(banner).toContain('onTurnOn={() => void turnOnServer(workspaceServerRoot.runtimeId)}')
    const turnOn = between('const turnOnServer = ', '\n  }\n')
    expect(turnOn).toContain('window.api.remote.startServer(runtimeId)')
    expect(turnOn).toContain('if (r.ok) noteServerPing(runtimeId, r.ping)')
    expect(turnOn).toContain('toast.error(startFailure(r, ')
    expect(turnOn).toMatch(/finally \{\s*setTurningOnServer\(null\)/)
  })
})
