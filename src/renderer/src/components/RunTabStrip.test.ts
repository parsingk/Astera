// The Run tab's strip scrolls sideways with its scrollbar hidden. Real check (server runs): the console moved to a run
// whose tab sat past the right edge, and nothing on screen said which run it was, nor could a mouse wheel reach it.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const src = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'RunTabStrip.tsx'), 'utf8')

describe('RunTabStrip', () => {
  it("brings the shown run's tab into sight whenever the shown run changes", () => {
    expect(src).toMatch(
      /useEffect\(\(\) => \{\s*tabsRef\.current\?\.querySelector\(':scope > \.run-tab\.on'\)\?\.scrollIntoView\(\{ block: 'nearest', inline: 'nearest' \}\)\s*\}, \[selectedId, runs\.length\]\)/
    )
    expect(src).toMatch(/<div ref=\{tabsRef\} className="run-tabs"/)
  })

  it('turns a mouse wheel over the strip into a sideways scroll, as the editor tabs do', () => {
    expect(src).toMatch(/const shift = wheelShift\(e\.deltaX, e\.deltaY, strip\.scrollWidth > strip\.clientWidth\)/)
    expect(src).toMatch(/strip\.addEventListener\('wheel', onWheel, \{ passive: false \}\)/)
  })

  it('sets its hooks before the empty strip returns, so the hook order never changes', () => {
    expect(src.indexOf('const tabsRef = useRef')).toBeGreaterThan(0)
    expect(src.indexOf('const tabsRef = useRef')).toBeLessThan(src.indexOf('if (runs.length === 0) return'))
  })
})
