import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

// App needs a DOM; the first-session mark and the guide's place are pinned by the text, as the other App.*.test.ts files do.
const here = path.dirname(fileURLToPath(import.meta.url))
const app = readFileSync(path.join(here, 'App.tsx'), 'utf8')

describe('first-session guide in App', () => {
  it('marks once, when the layout is non-empty and the flag is false, and never when it is true', () => {
    const at = app.indexOf('if (firstSessionMade !== false || !layout) return')
    expect(at).toBeGreaterThan(-1)
    const body = app.slice(at, app.indexOf('}, [firstSessionMade, layout])', at))
    expect(body.match(/markFirstSessionMade\(\)/g)).toHaveLength(1)
    expect(body).toContain('setFirstSessionMade(true)')
    expect(app.match(/markFirstSessionMade\(\)/g)).toHaveLength(1)
  })

  it('draws the guide above the start button only while the flag is false, the layout is empty and the list has arrived', () => {
    const g = app.indexOf('firstSessionMade === false && guideAgents !== null')
    const b = app.indexOf("t('session.placeholder.start')")
    expect(g).toBeGreaterThan(-1)
    expect(b).toBeGreaterThan(g)
    expect(app.slice(g - 200, g)).toContain('!layout')
    expect(app).toMatch(/\.getFirstSessionMade\(\)\s*\.then\(setFirstSessionMade\)/)
  })
})
