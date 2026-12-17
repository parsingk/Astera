// Database Explorer's page (PE-05 under ADR-008's CSP): classic scripts of its own, loaded in order, no inline script or
// handler, no address in its own code, no HTML from text, no network or secret call of the broker's (its Host code
// connects; files only for a CA and Save for agent, the clipboard only for a copy), and the password sent once and never
// kept in the page. Since the plugin panel theme design it draws from the theme Astera hands it, with no native select.
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadUi } from './loadUi'

const ui = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'ui')
const read = (file: string): string => readFileSync(path.join(ui, file), 'utf8')
const LIBS = ['lib/text.js', 'lib/profiles.js', 'lib/grid.js', 'lib/context.js', 'lib/listbox.js', 'lib/copy.js', 'lib/schemaFile.js', 'lib/tabs.js', 'lib/structure.js']
const scripts = (): string[] => ['panel.js', 'structure.js', ...readdirSync(path.join(ui, 'lib')).map((f) => `lib/${f}`)]

describe('Database Explorer’s page', () => {
  it('loads the modules, then the panel, in order and deferred', () => {
    const tags = [...read('index.html').matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)]
    expect(tags.map((t) => /\bsrc="([^"]+)"/.exec(t[1])?.[1])).toEqual([...LIBS, 'structure.js', 'panel.js'])
    for (const t of tags) {
      expect(t[1]).toMatch(/\bdefer\b/)
      expect(t[1]).not.toMatch(/\btype=/)
      expect(t[2].trim()).toBe('')
    }
  })

  it('names only files it carries', () => {
    // An icon's <use href="#…"> names a symbol of the page itself
    const named = [...read('index.html').matchAll(/(?:src|href)="([^"#][^"]*)"/g)].map((m) => m[1])
    expect(named).toContain('panel.css')
    for (const file of named) expect(existsSync(path.join(ui, file)), file).toBe(true)
  })

  it('keeps to what a plugin page may do', () => {
    expect(read('index.html')).not.toMatch(/\son[a-z]+=/i)
    for (const file of ['index.html', 'panel.css', 'structure.css', ...scripts()]) expect(read(file).replace(/xmlns="http:\/\/www\.w3\.org\/2000\/svg"|'http:\/\/www\.w3\.org\/2000\/svg'/g, ''), file).not.toMatch(/https?:\/\//)
    for (const file of scripts()) expect(read(file), file).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/)
  })

  it('talks to its Host code, and to the broker only for files and the clipboard', () => {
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
    expect(read('panel.js')).toMatch(/\$\('mode-write'\)\.hidden = current\.production/)
  })

  // The real run: a wide result widened the whole page (a grid's implicit column grows to its content), so the page
  // scrolled sideways, text was cut and a click at the left missed
  it('keeps a wide result scrolling inside its box', () => {
    expect(read('panel.css')).toMatch(/\.side,\s*\.main\s*\{[^}]*grid-template-columns: minmax\(0, 1fr\);/)
    expect(read('panel.css')).toMatch(/\.work\s*\{[^}]*grid-template-columns: minmax\(0, 1fr\);/)
  })

  // Final review I3: a second write while a transaction was open took over its Commit and Roll back, and a failing one
  // hid them
  it('runs no second write while a transaction is open, and lets each write end only its own transaction', () => {
    expect(read('panel.js')).toMatch(/if \(mode === 'write' && explain === undefined && !asRead && tx !== null\) \{\s*showAlert\(t\('txFirst'\)\)/)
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

  it('its modules load together and each names itself', () => {
    expect(Object.keys(loadUi(LIBS)).sort()).toEqual(['context', 'copy', 'grid', 'listbox', 'profiles', 'schemaFile', 'structure', 'tabs', 'text'])
  })

  // Schema export and import design: the title row's icons, the tree's menu, the dialog, the approval card and the end
  it('has export and import: their icons, the tree menu, the dialog and the cards', () => {
    const page = read('index.html')
    for (const id of ['schema-export', 'schema-import', 'tree-menu', 'export', 'export-tables-menu', 'import-card', 'import-target', 'import-run', 'import-cancel', 'import-end', 'rest-copy', 'rest-save'])
      expect(page, id).toContain(`id="${id}"`)
    expect(page).toContain('<symbol id="i-export"')
    expect(page).toContain('<symbol id="i-import"')
    const js = read('panel.js')
    // The approval starts on Cancel, an import is not cancelled when the page goes, and the card asks for the plan again
    expect(js).toContain("$('import-cancel').focus()")
    expect(js).toContain("type: 'import.plan'")
    expect(js).toContain("type: 'import.status'")
    expect(js).toContain("type: 'export.start'")
    expect(js.slice(js.indexOf("addEventListener('pagehide'"), js.indexOf("addEventListener('pagehide'") + 400)).not.toContain('import')
  })

  // Final review: an approval stayed open (Run with it) after the mode went back to read, Run ran the plan of the target
  // before while the new one was on its way, and the note said "the statement that failed" for a stopped import
  it('closes an import approval in read mode, holds Run while planning again, and names where the rest starts', () => {
    const js = read('panel.js')
    expect(js).toMatch(/if \(!offered && importState !== null\) closeImportCard\(\)/)
    expect(js).toMatch(/s\.plan = null\s*\$\('import-run'\)\.disabled = true\s*showStatus\(t\('importChecking'\)\)/)
    expect(js).toMatch(/const run = \$\('import-run'\)\s*run\.disabled = false/)
    expect(js).toContain("t('importRestFrom', { number: v.restFrom })")
  })

  // Screen check: the statement a failed import names showed as plain text, outside the cards' code style
  it('shows a failed import’s statement as code', () => {
    expect(read('panel.css')).toMatch(/#import-failed-text\s*\{[^}]*font:[^}]*var\(--astera-font-mono[^}]*background:\s*var\(--astera-term-bg/)
  })

  it('asks Astera for the language and the project', () => {
    expect(read('panel.js')).toContain('window.astera.context()')
  })
})

// The plugin panel theme design: the panel draws from the theme, its choices are the app's own lists, the connection sits
// atop the schema sidebar, and picked rows copy
describe('Database Explorer’s page in the app’s theme', () => {
  it('has no native select', () => {
    expect(read('index.html')).not.toMatch(/<select\b/)
    for (const file of scripts()) expect(read(file), file).not.toMatch(/createElement\('select'\)/)
  })

  it('the left sidebar holds the connection picker, its state line, then the schema', () => {
    const page = read('index.html')
    const side = page.slice(page.indexOf('<aside class="side">'), page.indexOf('</aside>'))
    const at = (id: string): number => side.indexOf(`id="${id}"`)
    const order = ['conn-title', 'conn-picker', 'conn-state', 'schema-title', 'schema-tree'].map(at)
    for (const i of order) expect(i).toBeGreaterThan(-1)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    // New, edit and delete sit on the title row; the picker's list offers New too
    for (const id of ['new-profile', 'edit-profile', 'delete-profile']) expect(side.indexOf(`id="${id}"`)).toBeLessThan(at('conn-picker'))
    expect(read('panel.js')).toMatch(/listbox\.attach\(\$\('conn-picker'\), \$\('conn-list'\)/)
  })

  it('the schema is one list: a database’s tables open under it, the picked ones marked', () => {
    // A disclosure list (buttons that say whether they are open), not a role="tree" without a tree's keyboard
    expect(read('index.html')).toMatch(/<ul id="schema-tree" class="tree"><\/ul>/)
    const js = read('panel.js')
    // PostgreSQL's first level is the connected database's schemas (Task 5's ruling)
    expect(js).toMatch(/\$\('schema-tree'\)\.setAttribute\('aria-label', t\(current\.kind === 'postgres' \? 'schemas' : 'databases'\)\)/)
    expect(js).not.toMatch(/role: 'tree(?:item)?'|role: 'group'/)
    expect(js).toContain("if (kind === 'db') b.setAttribute('aria-expanded', 'false')")
    expect(js).toMatch(/markPicked\(tree, database\)/)
    expect(js).toMatch(/markPicked\(tables, table\)/)
  })

  it('the mode switch is one Tab stop, and the arrows check the other mode', () => {
    expect(read('index.html')).toContain('<div id="mode-seg" class="seg" role="radiogroup" data-label="modeLabel">')
    const js = read('panel.js')
    expect(js).toContain("listbox.rove($('mode-seg'), '[role=radio]', { vertical: false, onMove: (b) => setMode(b.id === 'mode-write' ? 'write' : 'read') })")
    expect(js).toContain("$('mode-read').tabIndex = mode === 'read' ? 0 : -1")
    expect(js).toContain("$('mode-write').tabIndex = mode === 'write' ? 0 : -1")
  })

  it('a menu moves with the arrows and gives the focus back to its button', () => {
    const js = read('panel.js')
    expect(js).toContain("listbox.rove(menu, 'button', { vertical: true })")
    expect(js).toMatch(/const close = \(\) => \{\s*const inside = menu\.contains\(document\.activeElement\)\s*menu\.hidden = true\s*button\.setAttribute\('aria-expanded', 'false'\)\s*if \(inside\) button\.focus\(\)/)
    // A right-hand menu never runs past a narrow sidebar's edge
    expect(read('panel.css')).toMatch(/\.menu\.right \{[^}]*max-width: calc\(100vw - 24px\);/)
  })

  it('picking the connection already picked changes nothing', () => {
    expect(read('panel.js')).toContain('if (current === null || list[i].id !== current.id) void pick(list[i])')
  })

  // The real run's review: a cut cell's … button sat past the cell's hidden overflow, out of reach
  it('keeps a cut cell’s … button inside the cell, at its right edge', () => {
    const css = read('panel.css')
    expect(css).toMatch(/#grid td\.cut \{[^}]*position: relative;[^}]*padding-right: 28px;/)
    expect(css).toMatch(/#grid td \.more \{[^}]*position: absolute;[^}]*right: 4px;/)
  })

  it('says when the whole value it shows was kept cut', () => {
    expect(read('index.html')).toMatch(/<p id="cell-note" class="note warn small" hidden><\/p>/)
    const js = read('panel.js')
    expect(js).toContain('void openCell(result.offset + r, col, c.clipped === true)')
    expect(js).toContain("$('cell-note').textContent = clipped ? t('cellClipped') : ''")
    expect(js).toContain("$('cell-note').hidden = !clipped")
  })

  it('the form’s kind and TLS are listboxes', () => {
    expect(read('panel.js')).toMatch(/listbox\.attach\(\$\('f-kind'\), \$\('f-kind-list'\)/)
    expect(read('panel.js')).toMatch(/listbox\.attach\(\$\('f-tls'\), \$\('f-tls-list'\)/)
  })

  it('the grid has a pick column and a header checkbox', () => {
    const js = read('panel.js')
    expect(js).toContain("el('input', { type: 'checkbox', id: 'pick-all'")
    expect(js).toContain("el('td', { className: 'pick' }, [box])")
    expect(js).toContain('copy.pick(picked, r, { shift: e.shiftKey, ctrl: onBox || e.ctrlKey || e.metaKey }, lastPick)')
  })

  // The real run showed a Shift+click selecting the cells' text too, so Ctrl+C copied that text and not the picked rows
  it('picks rows with Shift+click without selecting their text, the focus still going to the grid', () => {
    expect(read('panel.js')).toMatch(/tr\.addEventListener\('mousedown', \(e\) => \{\s*if \(!e\.shiftKey\) return\s*e\.preventDefault\(\)\s*\$\('grid-wrap'\)\.focus\(\{ preventScroll: true \}\)\s*\}\)/)
  })

  // The real run showed the narrow view's leftover height spread between the sidebar and the work
  it('stacks the narrow view from the top and fills the height only side by side', () => {
    const css = read('panel.css')
    expect(css).toMatch(/\n\.layout \{[^}]*align-content: start;/)
    expect(css).toMatch(/@media \(min-width: 720px\) \{\s*\.layout \{[^}]*align-content: stretch;/)
  })

  it('the result line has the selection count, Copy and its format menu', () => {
    const page = read('index.html')
    const bar = page.slice(page.indexOf('<div class="result-bar">'), page.indexOf('id="grid-wrap"'))
    for (const id of ['sel-count', 'row-copy', 'row-copy-more', 'copy-menu', 'prev', 'next']) expect(bar, id).toContain(`id="${id}"`)
  })

  it('copies through clipboard.writeText only after a click or Ctrl+C, never navigator.clipboard', () => {
    const js = read('panel.js')
    for (const file of scripts()) expect(read(file), file).not.toMatch(/navigator\.clipboard/)
    // Three copies, each from a click: picked rows, an exported file, what an import did not run
    expect(js.split('bridge.clipboard.writeText(').length - 1).toBe(3)
    expect(js).toContain("$('row-copy').addEventListener('click', () => void copyRows())")
    expect(js).toContain("$('export-copy').addEventListener('click', () => void copyExport())")
    expect(js).toContain("$('rest-copy').addEventListener('click', () => void copyRest())")
    expect(js).toMatch(/key === 'c' && String\(window\.getSelection\(\) \?\? ''\) === '' && picked\.length > 0\) \{\s*e\.preventDefault\(\)\s*void copyRows\(\)/)
    // A value kept cut is never copied in part, and the call is measured as the bridge measures it
    expect(js).toContain("showAlert(t('copyClipped', { rows: clipped.join(', ') }))")
    expect(js).toContain('copy.callSize(body) > copy.CLIPBOARD_MAX')
    expect(js).toContain('copy.pressAgain(startedAt, Date.now())')
  })

  it('Ctrl+A and Ctrl+C work anywhere in the result but its whole-value card', () => {
    const js = read('panel.js')
    expect(js).toContain("$('result').addEventListener('keydown', (e) => {")
    expect(js).toContain("if (e.target instanceof Element && e.target.closest('#cell') !== null) return")
    expect(js).not.toContain("$('grid-wrap').addEventListener('keydown'")
  })

  it('copies from the page it started on: short bytes from the page, the rest paced, stopped if the result changes', () => {
    const js = read('panel.js')
    expect(js).toContain("c.hex !== undefined ? { kind: 'hex', hex: c.hex }")
    expect(js).toContain('const { id, offset, columns } = result')
    expect(js).toContain('still: () => result !== null && result.id === id && result.offset === offset')
    expect(js).toContain('gap: grid.PIECE_GAP_MS')
    expect(js).toContain("showAlert(t('copyChanged'))")
    // The cell call names the result the copy started from, not the one shown when the call goes out
    expect(js).toContain("call({ type: 'cell', resultId, row, col, offset })")
    // A copy waiting for one more press is for these rows, this format and this table only
    expect(js).toContain("const key = `${id}:${offset}:${picked.join(',')}:${copyFormat}:${copyTable() ?? ''}`")
    // The menu names the shortcut of the computer it runs on
    expect(js).toContain("const copyKeys = navigator.userAgent.includes('Mac') ? '⌘C' : 'Ctrl+C'")
  })

  it('draws dark, on the theme’s background', () => {
    expect(read('panel.css')).toMatch(/color-scheme: dark;/)
    expect(read('panel.css')).toMatch(/body \{[^}]*background: var\(--astera-bg, #0a0a0a\);/)
  })

  it('draws only from --astera variables', () => {
    // Take each variable out with its fallback; what is left names no colour of its own but white on a solid button
    const css = (read('panel.css') + read('structure.css')).replace(/var\(--astera-[a-z-]+(?:,(?:[^()]|\([^()]*\))*)?\)/g, 'VAR')
    expect(css).not.toMatch(/\b(?:Canvas|CanvasText|GrayText|ButtonFace|ButtonText|Field|FieldText|Highlight)\b/)
    expect(css).not.toMatch(/rgba?\(/)
    expect([...css.matchAll(/#[0-9a-fA-F]{3,8}\b/g)].map((m) => m[0]).filter((c) => c !== '#fff')).toEqual([])
    expect(css).not.toMatch(/var\(--(?!astera-)/)
  })
})

// Structure editor design: a table's structure, a new table and a MySQL database's settings in tabs of their own
describe('Database Explorer’s structure editor', () => {
  it('draws the rows again when some come or go, and never brings up to date what is no longer in the draft', () => {
    const js = read('structure.js')
    expect(js).not.toMatch(/edited\(\)\s+draw\(\)/)
    // The detail too: its fields may be of a setting the row no longer has
    expect(js).not.toMatch(/edited\(\)\s+drawDetail\(\)/)
    const body = js.slice(js.indexOf('function edited('), js.indexOf('function revert('))
    expect(body).toMatch(/if \(rows\) draw\(\)\s+else \{\s+drawLow\(\)\s+sync\(\)/)
    for (const name of ['revert', 'addRow', 'removal']) expect(js.slice(js.indexOf(`function ${name}(`)).split('\n    }\n')[0]).toContain('edited(true)')
  })
  it('keeps the box a click turned when that click also picks its row', () => {
    // The box is turned before the click is heard and told of after it: writing the draft's value in between takes it back
    const js = read('structure.js')
    const pick = js.slice(js.indexOf('const pick = () => {'), js.indexOf("tr.addEventListener('focusin'"))
    expect(pick).toContain('drawDetail()')
    expect(pick).not.toMatch(/sync/)
  })
  it('opens from a table’s row, the box under the tree, an open database’s row and their menus', () => {
    const js = read('panel.js')
    expect(read('index.html')).toContain('id="schema-structure"')
    for (const icon of ['sliders', 'undo', 'up']) expect(read('index.html'), icon).toContain(`<symbol id="i-${icon}"`)
    for (const key of ['menuStructure', 'menuStructureView', 'menuDropTable', 'menuNewTable', 'menuSettings']) expect(js, key).toContain(`'${key}'`)
    expect(js).toMatch(/kind: 'structure', profileId: current\.id, database: at\.database, table: at\.table/)
    expect(js).toMatch(/kind: 'newtable', profileId: current\.id, database, id: profiles\.newId\(random\)/)
    expect(js).toMatch(/kind: 'database', profileId: current\.id, database/)
    // Each way to it is there only where Astera opens tabs (1.5.12)
    expect(js).toMatch(/const canOpen = \(\) => typeof bridge\.panels\?\.open === 'function'/)
  })

  it('changes nothing on production or in the server’s own databases', () => {
    const js = read('panel.js')
    expect(js).toMatch(/const changeable = \(database\) => !current\.production && !structure\.isSystem\(current\.kind, database\)/)
    expect(read('structure.js')).toMatch(/if \(profile\.production && draft\.readOnly === null\) draft\.readOnly = 'production'/)
  })

  it('sends changes, never SQL, and runs only a plan that was on its card, whose focus is on Cancel', () => {
    const js = read('structure.js')
    expect([...js.matchAll(/type: '([a-z.]+)'/g)].map((m) => m[1]).filter((x) => x !== 'button' && x !== 'checkbox').sort()).toEqual(['cancel', 'schema', 'schema', 'structure.act', 'structure.choices', 'structure.piece', 'structure.plan', 'structure.read', 'structure.status'])
    expect(js.match(/type: 'structure\.act', view: o\.viewId, planId: p\.id/g)).toHaveLength(1)
    expect(js).toContain('p.focus = () => no.focus()')
    expect(js).not.toMatch(/ALTER TABLE|CREATE TABLE|DROP TABLE/)
  })

  it('hears how far a change got, and the sidebar reads the database again after one', () => {
    const js = read('panel.js')
    expect(js).toContain("m.type === 'structure.progress'")
    expect(js).toMatch(/bus\.postMessage\(\{ type: 'schema', profileId, database \}\)/)
    expect(js).toMatch(/data\.database !== undefined\) void refreshTables\(data\.database\)/)
  })

  it('has a word for every reason a structure is only looked at, every warning and every refusal', async () => {
    const { text } = loadUi(['lib/text.js'])
    const keys = Object.keys(text.STRINGS.en)
    const lib = ['structure', 'structureChanges', 'structureMysql', 'structurePostgres'].map((f) => readFileSync(path.join(ui, '..', 'lib', `${f}.mjs`), 'utf8')).join('\n')
    const refusals = new Set([...lib.matchAll(/new Refused\('([a-z-]+)'|refuse\('([a-z-]+)'/g)].map((m) => m[1] ?? m[2]))
    expect(refusals.size).toBeGreaterThan(15)
    for (const p of refusals) expect(keys, p).toContain(`problem.${p}`)
    const warnings = new Set([...lib.matchAll(/code: '([a-z-]+)'/g)].map((m) => m[1]))
    expect(warnings.size).toBeGreaterThan(10)
    for (const w of warnings) expect(keys, w).toContain(`st.w.${w}`)
    for (const r of ['production', 'system', 'partitioned', 'partition', 'inherited']) expect(keys, r).toContain(`st.ro.${r}`)
    // What the page itself says
    const js = read('structure.js')
    for (const m of js.matchAll(/(?<![\w.])(?:t|button)\('([\w.-]+)'/g)) expect(keys, m[1]).toContain(`st.${m[1]}`)
  })
})

// Plugin agent tools design §3 to §5: the switch per connection, a change an agent asked for on a card, and what agents
// asked of the plugin in this project
describe('Database Explorer’s page for agents', () => {
  it('has the Allow AI agents box in the form, off and disabled for a production connection', () => {
    expect(read('index.html')).toMatch(/<input id="f-agents" type="checkbox" \/>/)
    const js = read('panel.js')
    expect(js).toMatch(/\$\('f-agents'\)\.disabled = production/)
    expect(js).toMatch(/profiles\.withAgents\(/)
  })

  it('shows an agent request as a card, Decline before Run, and runs it through write.plan naming the request', () => {
    const js = read('panel.js')
    expect(js).toContain("type: 'agent.pending', project: projectKeyNow")
    expect(js).toContain("type: 'agent.decline', id")
    expect(js).toMatch(/type: 'write\.plan', agentRequest: r\.id/)
    expect(js).toMatch(/\[decline, runButton\]/)
    expect(js).toMatch(/decline\.focus\(\)/)
    expect(js).toMatch(/m\.type === 'agent\.request' \|\| m\.type === 'agent\.request-end'/)
  })

  it('says how many requests wait in another project', () => {
    expect(read('index.html')).toContain('id="agent-elsewhere"')
    expect(read('panel.js')).toMatch(/a\.elsewhere/)
  })

  // The final review's fixes on the panel
  it('allows no AI agents in a panel opened with no project, and says why (I5)', () => {
    expect(read('panel.js')).toMatch(/\$\('f-agents'\)\.disabled = production \|\| projectKeyNow === 'none'/)
    expect(read('panel.js')).toContain("t('agentsNoProject')")
  })

  it('says how many more requests wait than one answer carries (I2)', () => {
    expect(read('index.html')).toContain('id="agent-more"')
    expect(read('panel.js')).toMatch(/a\.more/)
  })

  it('runs no agent write while a statement or a transaction of its own runs (M2)', () => {
    expect(read('panel.js')).toMatch(/if \(tx !== null \|\| statementJob !== null\) \{/)
  })

  it('shows a statement that commits at once with its own note, and the deadline on every card (M4)', () => {
    const js = read('panel.js')
    expect(js).toContain("text: r.autoCommits ? t('autoCommitNote') : t('agentNote')")
    expect(js).toContain("t('agentDeadline', { time: whenOf(r.expiresAt) })")
  })

  it('puts agent cards after the person’s own approval and transaction, and takes the focus only from nothing (M8)', () => {
    const page = read('index.html')
    expect(page.indexOf('id="agent-requests"')).toBeGreaterThan(page.indexOf('id="tx"'))
    expect(read('panel.js')).toMatch(/const idle = document\.activeElement === null \|\| document\.activeElement === document\.body/)
  })

  it('lists what agents asked in this project from window.astera.agentCalls()', () => {
    expect(read('index.html')).toContain('id="activity-list"')
    expect(read('panel.js')).toContain('bridge.agentCalls()')
  })

  const saveFormOf = (js: string): string => js.slice(js.indexOf('async function saveForm()'), js.indexOf('async function refreshPasswordState()'))
  const connectOf = (js: string): string => js.slice(js.indexOf('async function connect()'), js.indexOf('async function disconnect()'))

  it('asks for the password above Save and saves it with the profile, with no button of its own', () => {
    const page = read('index.html')
    const form = page.slice(page.indexOf('<div id="form"'), page.indexOf('<div id="schema"'))
    expect(form.indexOf('id="password"')).toBeGreaterThan(-1)
    expect(form.indexOf('id="password"')).toBeLessThan(form.indexOf('id="f-save"'))
    expect(page).not.toContain('save-password')
    expect(read('panel.js')).not.toContain("$('save-password')")
    expect(saveFormOf(read('panel.js'))).toContain('if (!(await savePassword())) return')
  })
  it('closes the form after a save, picks the connection and says so, connecting only an edit of the one connected', () => {
    const save = saveFormOf(read('panel.js'))
    // The password's answer comes first: a refusal returns with the form still open
    expect(save.indexOf('await savePassword()')).toBeLessThan(save.indexOf("$('form').hidden = true"))
    expect(save).toContain('const reconnect = profiles.reconnectsAfterSave(current, connected, draft.id)')
    expect(save).toContain('await pick(draft, reconnect)')
    expect(save).toContain("t('profileSaved', { name: draft.name })")
    expect(save).toContain("$('connect').focus()")
    const page = read('index.html')
    expect(page).toMatch(/<p id="saved-note" class="note small" role="status" hidden>/)
    expect(page.indexOf('id="saved-note"')).toBeGreaterThan(page.indexOf('id="conn-state"'))
    expect(page.indexOf('id="saved-note"')).toBeLessThan(page.indexOf('id="confirm"'))
  })
  it('closes the form on Connect only when it shows that connection, then opens the schema at its database', () => {
    const conn = connectOf(read('panel.js'))
    expect(conn).toMatch(/if \(editing !== null && editing\.id === current\.id\) \{\s*\$\('form'\)\.hidden = true\s*\$\('password'\)\.value = ''\s*\}/)
    expect(conn).toContain("$('saved-note').hidden = true")
    expect(conn).toContain("if (current.kind === 'redis') return")
    expect(conn).toContain('const names = await loadSchema()')
    expect(conn).toContain('profiles.databaseToOpen(current.kind, current.database, names)')
    expect(conn).toMatch(/await loadTables\(open\)/)
  })
  it('draws no schema of a connection no longer picked, counting picks rather than comparing objects', () => {
    const js = read('panel.js')
    // loadProfiles swaps `current` for a fresh object on every focus, so only a counter says "still the same pick"
    expect(js).toContain('let picks = 0')
    const pickBody = js.slice(js.indexOf('async function pick('), js.indexOf('function renderCurrent('))
    expect(pickBody.indexOf('picks++')).toBeGreaterThan(-1)
    expect(pickBody.indexOf('picks++')).toBeLessThan(pickBody.indexOf('current = p'))
    const del = js.slice(js.indexOf('function askDelete('), js.indexOf('// ---- The connection picked'))
    expect(del.indexOf('picks++')).toBeGreaterThan(-1)
    expect(del.indexOf('picks++')).toBeLessThan(del.indexOf('current = null'))
    expect(js).not.toContain('current !== p')
    const conn = connectOf(js)
    expect(conn).toContain('const seq = picks')
    expect(conn.indexOf('const seq = picks')).toBeLessThan(conn.indexOf('await call('))
    // After the connect answer and after the first level: one check each
    expect(conn.match(/if \(seq !== picks \|\| current === null\) return/g)?.length).toBeGreaterThanOrEqual(2)
    expect(conn.indexOf('if (seq !== picks || current === null) return')).toBeLessThan(conn.indexOf('connected = true'))
    // The levels themselves draw nothing once the connection is no longer the picked one
    const bodyOf = (name: string, next: string): string => js.slice(js.indexOf(`async function ${name}(`), js.indexOf(next))
    for (const body of [bodyOf('loadSchema', '/** Marks the row'), bodyOf('loadTables', 'async function loadTable(')]) {
      const awaited = body.indexOf('await schemaLevel(')
      const draws = [body.indexOf('replaceChildren('), body.indexOf('.append(')].filter((i) => i > awaited)
      expect(body.indexOf('const seq = picks')).toBeGreaterThan(-1)
      expect(body.indexOf('const seq = picks')).toBeLessThan(awaited)
      const guard = body.indexOf('if (seq !== picks || current === null) return', awaited)
      expect(guard).toBeGreaterThan(awaited)
      expect(guard).toBeLessThan(Math.min(...draws))
    }
  })
  it('hides the saved note whenever the picture it described changes', () => {
    const js = read('panel.js')
    const render = js.slice(js.indexOf('function renderCurrent('), js.indexOf('async function connect('))
    const form = js.slice(js.indexOf('function openForm('), js.indexOf('function renderFormChoices('))
    expect(render).toContain("$('saved-note').hidden = true")
    expect(form).toContain("$('saved-note').hidden = true")
  })
  it('keeps the form and focus tidy: no stale Forget button, focus after a reconnecting save, password emptied on Connect', () => {
    const js = read('panel.js')
    const form = js.slice(js.indexOf('function openForm('), js.indexOf('function renderFormChoices('))
    expect(form.indexOf("$('forget-password').hidden = true")).toBeGreaterThan(-1)
    expect(form.indexOf("$('forget-password').hidden = true")).toBeLessThan(form.indexOf('void refreshPasswordState()'))
    const save = saveFormOf(js)
    // A password-only edit must try the new password: the pooled connection is closed first
    expect(save.indexOf("await call({ type: 'disconnect', profileId: draft.id })")).toBeGreaterThan(-1)
    expect(save.indexOf("await call({ type: 'disconnect', profileId: draft.id })")).toBeLessThan(save.indexOf('await pick(draft, reconnect)'))
    expect(save).toContain("$(connected ? 'disconnect' : 'connect').focus()")
    expect(connectOf(js)).toContain("$('password').value = ''")
    const show = js.slice(js.indexOf('function showRows('), js.indexOf('async function loadTable('))
    expect(show.indexOf('if (current === null) return')).toBeGreaterThan(-1)
    expect(show.indexOf('if (current === null) return')).toBeLessThan(show.indexOf('current.kind'))
  })
  it('shows Forget password only when a password is saved', () => {
    expect(read('panel.js')).toContain("$('forget-password').hidden = !(a.ok && a.has)")
  })

  it('reads a table’s or view’s first rows on double-click and from its menu, as a read in any mode', () => {
    const js = read('panel.js')
    expect(js).toContain('copy.rowsStatement(current.kind, at.database, at.table)')
    // Every table and view row carries what to read; the row's button reads it on double-click
    expect(js).toContain('rows: { database, table: name }')
    expect(js).toMatch(/if \(ctx\?\.rows\) \{\s*b\.addEventListener\('dblclick', \(\) => showRows\(ctx\.rows, true\)\)/)
    // The menu: the rows, the SELECT, then Export as before
    const menu = js.slice(js.indexOf('function openTreeMenu('), js.indexOf('function closeTreeMenu('))
    expect(menu.indexOf("t('menuRows')")).toBeGreaterThan(-1)
    expect(menu.indexOf("t('menuRows')")).toBeLessThan(menu.indexOf("'menuSelect')"))
    expect(menu.indexOf("'menuSelect')")).toBeLessThan(menu.indexOf("t('menuExport')"))
    expect(menu).toContain('showRows(ctx.rows, true)')
    expect(menu).toContain('showRows(ctx.rows, false)')
    // As a read: write mode's approval and its open-transaction refusal are both skipped, the mode unchanged
    const run = js.slice(js.indexOf('async function run('), js.indexOf('async function showResult('))
    expect(run).toContain('async function run(explain, asRead = false)')
    expect(run).toContain("if (mode === 'write' && explain === undefined && !asRead && tx !== null)")
    expect(run).toContain("if (mode === 'write' && explain === undefined && !asRead) return planWrite(sql, timeoutS)")
    const show = js.slice(js.indexOf('function showRows('), js.indexOf('async function loadTable('))
    expect(show).toContain('if (runNow && statementJob !== null) return')
    expect(show).toContain('if (runNow) void run(undefined, true)')
    expect(show).not.toContain('setMode(')
  })
  // Plugin results in tabs: what the sidebar's view opens, and what a tab does by itself
  it('opens a table’s rows, a statement, an export, an import and an agent’s write in tabs from the sidebar’s view', () => {
    const js = read('panel.js')
    const show = js.slice(js.indexOf('function showRows('), js.indexOf('async function loadTable('))
    expect(show).toMatch(/if \(place\.view === 'side'\) \{\s*if \(runNow\) void openTab\(\{ kind: 'table',[\s\S]*?else void openQuery\(copy\.rowsStatement\([\s\S]*?return\s*\}/)
    expect(js.slice(js.indexOf('async function openExport('), js.indexOf('function closeExport('))).toMatch(/if \(place\.view === 'side'\) \{\s*void openTab\(\{ kind: 'export'/)
    expect(js.slice(js.indexOf('async function openImport('), js.indexOf('async function planImport('))).toMatch(/if \(place\.view === 'side'\) \{\s*void openTab\(\{ kind: 'import'/)
    // An agent's write is never run from the sidebar: its Commit and Roll back would have nowhere to be
    expect(js).toMatch(/review \? openTab\(\{ kind: 'agent', profileId: r\.profileId, request: r\.id \}[^)]*\), r\.profileName\) : runRequest\(r\)/)
    // A double-click and the row's own button do the same
    expect(js).toMatch(/className: 'icon-btn row-open', title: t\('menuRows'\)[^\n]*onclick: \(\) => showRows\(ctx\.rows, true\)/)
  })

  it('reads a table’s first rows when its tab starts, and never runs a statement the person wrote', () => {
    const js = read('panel.js')
    const start = js.slice(js.indexOf('async function startTab('), js.indexOf('function openedAgain('))
    expect(start).toContain("if (what.kind === 'table' && what.sql === undefined && what.long !== true) void run(undefined, true)")
    expect(start.match(/\brun\(/g)).toHaveLength(1)
    expect(js).toContain("$('sql-text').addEventListener('input', keepTab)")
    expect(js).toContain('bridge.panels.onOpen(openedAgain)')
    // Named again while it starts, it starts once; and one with a statement the person wrote does not start over
    const again = js.slice(js.indexOf('function openedAgain('), js.indexOf('// ---- Statements'))
    expect(again).toContain("if (!starting && next.what.kind === 'table' && result === null && statementJob === null && (!connected || place.what.sql === undefined)) void startTab()")
    expect(again).toMatch(/bridge\.panels\.update\(\{ data: next\.what \}\)[^\n]*\s*if \(!starting\) void openExport\(next\.what\)/)
    expect(start).toContain("else if (what.kind === 'export') void openExport(place.what)")
  })

  it('shows the sidebar what it must say, and hides each view’s other half', () => {
    expect(read('panel.js')).toContain("$('side-slot').append($('alert'), $('agent-elsewhere'), $('agent-requests'), $('agent-more'), $('status'))")
    expect(read('panel.css')).toMatch(/\.view-side \.main,\s*\.view-tab \.side,\s*\.view-tab #export-close \{\s*display: none;/)
    expect(read('index.html')).toContain('<div id="layout" class="layout" hidden>')
    // What agents did goes under what the person works with
    const page = read('index.html')
    expect(page.indexOf('id="activity"')).toBeGreaterThan(page.indexOf('id="schema"'))
    expect(page.indexOf('id="activity"')).toBeLessThan(page.indexOf('</aside>'))
  })

  it('tells its other views when the connections change, and adds to the history kept now', () => {
    const js = read('panel.js')
    expect(js).toMatch(/await bridge\.storage\.set\(K\.profiles, list\)\s*bus\.postMessage\(\{ type: 'profiles' \}\)/)
    expect(js).toMatch(/await readHistory\(\)\s*history = profiles\.historyAfterAdd\(history, sql\)/)
  })

  it('unfolds the schema on Connect, and says a read beside an open transaction holds committed rows only', () => {
    const js = read('panel.js')
    const connect = connectOf(js)
    const after = connect.indexOf("if (current.kind === 'redis') return")
    const unfold = connect.indexOf("$('schema-body').hidden = false")
    const aria = connect.indexOf("$('schema-fold').setAttribute('aria-expanded', 'true')")
    const load = connect.indexOf('await loadSchema()')
    expect(after).toBeGreaterThan(-1)
    expect(unfold).toBeGreaterThan(after)
    expect(aria).toBeGreaterThan(after)
    expect(unfold).toBeLessThan(load)
    expect(aria).toBeLessThan(load)
    const run = js.slice(js.indexOf('async function run('), js.indexOf('async function showResult('))
    expect(run).toContain('const outsideTx = asRead && tx !== null')
    expect(run).toContain('void showResult(m, explain !== undefined, outsideTx)')
    const show = js.slice(js.indexOf('async function showResult('), js.indexOf('async function loadPage('))
    expect(show).toContain('async function showResult(m, isPlan, outsideTx = false)')
    expect(show).toMatch(/if \(outsideTx\) notes\.push\(t\('readOutsideTx'\)\)/)
  })
})
