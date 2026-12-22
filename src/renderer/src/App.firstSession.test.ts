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

  it('draws the guide above the start button only while the flag is false, the layout is empty and the list has arrived', () => {
    const g = app.indexOf('firstSessionMade === false && guideAgents !== null')
    const b = app.indexOf("t('session.placeholder.start')")
    expect(g).toBeGreaterThan(-1)
    expect(b).toBeGreaterThan(g)
    expect(app.slice(g - 300, g)).toContain('!layout')
    expect(app).toMatch(/\.getFirstSessionMade\(\)\s*\.then\(setFirstSessionMade\)/)
  })

  // Final review: the empty screen of a new install is marked as soon as the flag reads false, before the guide's agents
  // arrive, so the start button stands where it will stay instead of jumping when the guide appears (styles.css)
  it('marks the empty screen of a new install before the guide arrives', () => {
    const g = app.indexOf('firstSessionMade === false && guideAgents !== null')
    const wrapper = app.slice(app.lastIndexOf('<div', g), g)
    expect(wrapper).toContain("className={firstSessionMade === false ? 'first-session-empty' : undefined}")
  })
})
