import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

// App needs a DOM; the first-session mark and the guide's place are pinned by the text, as the other App.*.test.ts files do.
const here = path.dirname(fileURLToPath(import.meta.url))
const app = readFileSync(path.join(here, 'App.tsx'), 'utf8')

describe('first-session guide in App', () => {
  // Final fix F3: a file, preview or git tab opened first does not end the guide; a session tab does (design 4.3)
  it('marks once, when the layout holds a session tab and the flag is false, and never when it is true', () => {
    const at = app.indexOf('if (firstSessionMade !== false || !hasSessionTab(layout)) return')
    expect(at).toBeGreaterThan(-1)
    const body = app.slice(at, app.indexOf('}, [firstSessionMade, layout])', at))
    expect(body.match(/markFirstSessionMade\(\)/g)).toHaveLength(1)
    expect(body).toContain('setFirstSessionMade(true)')
    // A failed write leaves no unhandled rejection; the next start reads the flag still false and shows the guide again
    expect(body).toContain('void window.api.settings.markFirstSessionMade().catch(() => {})')
    expect(app.match(/markFirstSessionMade\(\)/g)).toHaveLength(1)
  })

  // Final fix F1: on a new install's first start the Host is still starting, and main's start-up search has not yet written
  // agent-search.json or registered Antigravity. The read waits for the Host, runs again each time it connects (so a read
  // that failed is retried there), and reads main's data before the Host's list (readGuideAgents, its own test).
  it('reads the guide’s agents only while the Host is connected, again when it connects, through readGuideAgents', () => {
    expect(app).toContain('const hostConnected = hostStatus?.connected === true')
    const at = app.indexOf('if (firstSessionMade !== false || layout || showSettings || !hostConnected) return')
    expect(at).toBeGreaterThan(-1)
    const end = app.indexOf('}, [firstSessionMade, layout, showSettings, hostConnected])', at)
    expect(end).toBeGreaterThan(at)
    const body = app.slice(at, end)
    expect(body).toContain('readGuideAgents(window.api)')
    expect(body).not.toContain('agentList.read()')
    expect(body).toContain('if (alive && agents !== null) setGuideAgents(agents)')
  })

  // Final review of the tidy: the guide drawn only once its agents arrived pushed the centred start button down and widened
  // it seconds after start. Its frame is drawn as soon as the flag reads false; only the agent lines arrive later
  it('draws the guide above the start button while the flag is false and the layout is empty, before its agents arrive', () => {
    const g = app.indexOf('{firstSessionMade === false && (')
    expect(app).toMatch(/\{firstSessionMade === false && \(\s*<FirstSessionGuide\s*agents=\{guideAgents \?\? \[\]\}/)
    expect(app).not.toContain('guideAgents !== null')
    const b = app.indexOf("t('session.placeholder.start')")
    expect(g).toBeGreaterThan(-1)
    expect(b).toBeGreaterThan(g)
    expect(app.slice(g - 300, g)).toContain('!layout')
    expect(app).toMatch(/\.getFirstSessionMade\(\)\s*\.then\(setFirstSessionMade\)/)
  })

  // Every empty screen is marked, with or without the guide, so styles.css stands it in the middle (not at the bottom edge)
  it('marks every empty screen, with or without the guide', () => {
    const g = app.indexOf('{firstSessionMade === false && (')
    const wrapper = app.slice(app.lastIndexOf('<div', g), g)
    expect(wrapper.trim()).toBe('<div className="session-empty">')
  })
})
