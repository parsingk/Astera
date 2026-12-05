// Database Explorer's page (PE-05 under ADR-008's CSP): classic scripts of its own, loaded in order, no inline script or
// handler, no address in its own code, no HTML from text, no network or secret call of the broker's (its Host code
// connects; files only for a CA and Save for agent), and the password sent once and never kept in the page.
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadUi } from './loadUi'

const ui = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'ui')
const read = (file: string): string => readFileSync(path.join(ui, file), 'utf8')
const LIBS = ['lib/text.js', 'lib/profiles.js', 'lib/grid.js', 'lib/context.js']
const scripts = (): string[] => ['panel.js', ...readdirSync(path.join(ui, 'lib')).map((f) => `lib/${f}`)]

describe('Database Explorer’s page', () => {
  it('loads the modules, then the panel, in order and deferred', () => {
    const tags = [...read('index.html').matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)]
    expect(tags.map((t) => /\bsrc="([^"]+)"/.exec(t[1])?.[1])).toEqual([...LIBS, 'panel.js'])
    for (const t of tags) {
      expect(t[1]).toMatch(/\bdefer\b/)
      expect(t[1]).not.toMatch(/\btype=/)
      expect(t[2].trim()).toBe('')
    }
  })

  it('names only files it carries', () => {
    const named = [...read('index.html').matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1])
    expect(named).toContain('panel.css')
    for (const file of named) expect(existsSync(path.join(ui, file)), file).toBe(true)
  })

  it('keeps to what a plugin page may do', () => {
    expect(read('index.html')).not.toMatch(/\son[a-z]+=/i)
    for (const file of ['index.html', 'panel.css', ...scripts()]) expect(read(file), file).not.toMatch(/https?:\/\//)
    for (const file of scripts()) expect(read(file), file).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/)
  })

  it('talks to its Host code, and to the broker only for files', () => {
    expect(read('panel.js')).toContain('window.astera.host.send(')
    expect(read('panel.js')).toContain('bridge.host.onMessage(')
    for (const file of scripts()) {
      expect(read(file), file).not.toMatch(/(?:window\.astera|bridge)\.(?:net|secrets)\./)
      expect(read(file), file).not.toMatch(/\bfetch\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon/)
    }
    expect(read('panel.js')).toContain('bridge.files.create(')
    expect(read('panel.js')).toContain('bridge.files.pick(')
  })

  it('sends the password only to secret.set and empties the field', () => {
    const js = read('panel.js')
    expect(js).toMatch(/type: 'secret\.set', profileId: [^,]+, password: \$\('password'\)\.value \}\)/)
    expect(js).toMatch(/\$\('password'\)\.value = ''/)
    // Anywhere else the field is only emptied or checked for being empty: its value goes nowhere but secret.set
    const rest = js
      .replace(/password: \$\('password'\)\.value \}\)/, '')
      .replace(/\$\('password'\)\.value = ''/g, '')
      .replace(/\$\('password'\)\.value === ''/g, '')
    expect(rest).not.toContain("$('password').value")
    expect(read('index.html')).toMatch(/<input id="password" type="password" autocomplete="off"/)
  })

  it('renews its jobs saying whether it is hidden, and at once when that changes', () => {
    expect(read('panel.js')).toMatch(/type: 'renew', view: viewId, jobIds: sent, hidden: document\.visibilityState === 'hidden'/)
    expect(read('panel.js')).toMatch(/addEventListener\('visibilitychange', \(\) => \{(?:\s*\/\/[^\n]*)?\s*renew\(\)/)
  })

  it('puts the write approval’s focus on Cancel', () => {
    expect(read('panel.js')).toMatch(/\$\('ask-cancel'\)\.focus\(\)/)
    expect(read('panel.js')).not.toMatch(/\$\('ask-run'\)\.focus\(\)/)
  })

  it('offers no write mode on a production profile', () => {
    expect(read('panel.js')).toMatch(/\$\('mode-write-wrap'\)\.hidden = current\.production/)
  })

  it('draws dark, on a background of its own', () => {
    expect(read('panel.css')).toMatch(/color-scheme: dark;/)
    expect(read('panel.css')).toMatch(/body \{[^}]*background: Canvas;/)
  })

  // The real run: a wide result widened the whole page (a grid's implicit column grows to its content), so the page
  // scrolled sideways, text was cut and a click at the left missed
  it('keeps a wide result scrolling inside its box', () => {
    expect(read('panel.css')).toMatch(/\.side,\s*\.main\s*\{[^}]*grid-template-columns: minmax\(0, 1fr\);/)
    expect(read('panel.css')).toMatch(/\.work\s*\{[^}]*grid-template-columns: minmax\(0, 1fr\);/)
  })

  // The real run: the databases and the tables read as one list, the picked database not marked
  it('marks the picked database and table, and names whose tables are listed', () => {
    expect(read('index.html')).toMatch(/<h3 id="schema-dbs-title"[^>]*hidden><\/h3>\s*<ul id="schema-dbs"/)
    // PostgreSQL's first level is the connected database's schemas (Task 5's ruling)
    expect(read('panel.js')).toMatch(/\$\('schema-dbs-title'\)\.textContent = t\(current\.kind === 'postgres' \? 'schemas' : 'databases'\)/)
    expect(read('index.html')).toMatch(/<h3 id="schema-tables-title"[^>]*hidden><\/h3>\s*<ul id="schema-tables"/)
    expect(read('panel.js')).toMatch(/\$\('schema-tables-title'\)\.textContent = t\('tablesIn', \{ database \}\)/)
    expect(read('panel.js')).toMatch(/markPicked\(\$\('schema-dbs'\), database\)/)
    expect(read('panel.js')).toMatch(/markPicked\(\$\('schema-tables'\), table\)/)
  })

  // Final review I3: a second write while a transaction was open took over its Commit and Roll back, and a failing one
  // hid them
  it('runs no second write while a transaction is open, and lets each write end only its own transaction', () => {
    expect(read('panel.js')).toMatch(/if \(mode === 'write' && explain === undefined && tx !== null\) \{\s*showAlert\(t\('txFirst'\)\)/)
    expect(read('panel.js')).toMatch(/if \(tx !== null && tx\.id === a\.jobId\) closeTx\(\)/)
  })

  // Final review M9 and M11: a view writes the list kept now with its one change, and says when the store refused it
  it('saves a profile into the list kept now, and says when that failed', () => {
    expect(read('panel.js')).toMatch(/list = profiles\.upsert\(profiles\.readProfiles\(await bridge\.storage\.get\(K\.profiles\)\), draft\)/)
    expect(read('panel.js')).toMatch(/list = profiles\.without\(profiles\.readProfiles\(await bridge\.storage\.get\(K\.profiles\)\), p\.id\)/)
    expect(read('panel.js')).toMatch(/await saveProfiles\(\)\s*\} catch \(err\) \{\s*showAlert\(bridgeError\(err\)\)/)
  })

  // Final review I8, I5, I7: a schema list cut, a scan step resumed inside itself, and a partial rollback, all said
  it('says a cut schema list, resumes a scan step, and says a partial rollback', () => {
    expect(read('panel.js')).toContain("t('schemaCut')")
    expect(read('panel.js')).toMatch(/scanKeys\(redisCursor, redisSkip\)/)
    expect(read('panel.js')).toContain("t('rolledBackPartial')")
  })

  // The real run: Copy page could never work, Astera refusing every permission a panel asks; Mermaid has no Copy either
  it('offers no copy of its own', () => {
    expect(read('index.html')).not.toMatch(/id="copy"/)
    for (const file of scripts()) expect(read(file), file).not.toMatch(/navigator\.clipboard/)
  })

  it('its modules load together and each names itself', () => {
    expect(Object.keys(loadUi(LIBS)).sort()).toEqual(['context', 'grid', 'profiles', 'text'])
  })

  it('asks Astera for the language and the project', () => {
    expect(read('panel.js')).toContain('window.astera.context()')
  })
})
