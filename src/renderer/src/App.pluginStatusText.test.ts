// Batch C design §1a and §1b, final review I2 and m2: the App's own wiring, read from its source as App.pluginAttention.test
// reads it (App.tsx is too large to render in a node test).
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const src = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'App.tsx'), 'utf8')

describe('plugin status texts in the App', () => {
  it("starts the live texts over on every new plugin list, which carries the Host's current ones", () => {
    expect(src).toMatch(/useEffect\(\(\) => \{\s*(?:\/\/[^\n]*\n\s*)*setLiveStatusText\(new Map\(\)\)\s*\}, \[pluginRows\]\)/)
  })
})

describe("a plugin panel's request for the source window", () => {
  it('is turned away while that window is already open, saying so', () => {
    const start = src.indexOf("window.api.on('plugins:source-job'")
    expect(start).toBeGreaterThan(-1)
    const body = src.slice(start, start + 600)
    expect(body).toContain('sourceJobOpenRef.current !== null')
    expect(body).toContain("t('jobs.source.alreadyOpen')")
  })
})
