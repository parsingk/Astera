// The HTTP client's page (PE-02 under ADR-008's CSP): classic scripts of its own, loaded in order, no inline script or
// handler, no address in its own code, no HTML from text, and no way to the network but the broker: a panel's page has
// connect-src 'none', and this one never tries.
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadUi } from './loadUi'

const ui = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'ui')
const read = (file: string): string => readFileSync(path.join(ui, file), 'utf8')
const LIBS = ['lib/text.js', 'lib/request.js', 'lib/mask.js', 'lib/store.js', 'lib/response.js', 'lib/snapshot.js', 'lib/listbox.js', 'lib/tabs.js']
const scripts = (): string[] => ['panel.js', ...readdirSync(path.join(ui, 'lib')).map((f) => `lib/${f}`)]

describe('the HTTP client’s page', () => {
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
    // An icon's <use href="#…"> names a symbol of the page itself
    const named = [...read('index.html').matchAll(/(?:src|href)="([^"#][^"]*)"/g)].map((m) => m[1])
    expect(named).toContain('panel.css')
    for (const file of named) expect(existsSync(path.join(ui, file)), file).toBe(true)
  })

  it('keeps to what a plugin page may do', () => {
    expect(read('index.html')).not.toMatch(/\son[a-z]+=/i)
    // The SVG namespace an icon is made in is a name, not an address the page loads
    for (const file of ['index.html', 'panel.css', ...scripts()]) expect(read(file).split("'http://www.w3.org/2000/svg'").join(''), file).not.toMatch(/https?:\/\//)
    for (const file of scripts()) expect(read(file), file).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/)
  })

  it('reaches the network only through the broker', () => {
    for (const file of scripts()) expect(read(file), file).not.toMatch(/\bfetch\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon/)
    expect(read('panel.js')).toContain('window.astera.net.request(')
  })

  it('draws dark', () => {
    expect(read('panel.css')).toMatch(/color-scheme: dark;/)
  })

  it('its modules load together and each names itself', () => {
    expect(Object.keys(loadUi(LIBS)).sort()).toEqual(['listbox', 'mask', 'request', 'response', 'snapshot', 'store', 'tabs', 'text'])
  })

  it('asks Astera for the language and the project', () => {
    expect(read('panel.js')).toContain('window.astera.context()')
  })

  // The real run showed Astera's secret prompt with an English purpose on a Korean app
  it('states a secret’s purpose in the panel’s language', () => {
    expect(read('panel.js')).toMatch(/secrets\.request\(name, t\('secretLabel', \{ name, origin \}\)/)
  })

  // Final review I4: Astera replaces a secret's origins with the ones given, so "Set" for a new origin unbound the old
  it('sets a secret for one more origin keeping the ones it is bound to', () => {
    expect(read('panel.js')).toMatch(/origins: \[\.\.\.new Set\(\[\.\.\.bound, origin\]\)\]/)
  })

  // Final review I3: a history that could not be kept (STORAGE_FULL) replaced the send's SECRET_UNKNOWN alert and its button
  it('says a history entry it could not keep in the status line, not over the send’s alert', () => {
    expect(read('panel.js')).toMatch(/showStatus\(t\('historyNotKept', \{ reason: alertOf\(err\)\.message \}\)\)/)
  })

  // The recheck after the final review showed a typed environment name put back to "New environment" by Add variable
  it('keeps an environment name as typed while rows are added or removed', () => {
    expect(read('panel.js')).toMatch(/\$\('env-name'\)\.addEventListener\('input', \(\) => \{\s*if \(editing !== null\) editing\.name = \$\('env-name'\)\.value/)
  })

  // The real run showed a long request name pushing its row's buttons under the request column in a 730 px tab
  it('lets the side column’s lists shrink to the column', () => {
    expect(read('panel.css')).toMatch(/\.list \{[^}]*grid-template-columns: minmax\(0, 1fr\);/)
  })
})

// Plugin results in tabs: a request picked in the sidebar, or a new one, opens in a tab of its own
describe('HTTP Client’s page in the sidebar and in a request’s tab', () => {
  it('opens a tab from the sidebar’s history, collections and New request, and fills the panel’s own request elsewhere', () => {
    const js = read('panel.js')
    expect(js).toContain("place.view === 'side' ? openTab({ kind: 'history', id: h.id }, tabs.titleOf(h)) : openHistory(h.id)")
    expect(js).toContain("place.view === 'side' ? openTab({ kind: 'saved', collection: collection.id, request: r.id }, r.name) : openDraft(clone(r.draft), false)")
    expect(js).toContain("$('new-request').addEventListener('click', () => void openTab({ kind: 'new', id: newId() }, ''))")
  })

  it('sends nothing when a tab starts, and keeps its request masked', () => {
    const js = read('panel.js')
    const start = js.slice(js.indexOf('async function startTab('), js.indexOf('async function addTo('))
    expect(start).not.toMatch(/\bsend\(/)
    expect(js.slice(js.indexOf('function keepTab('), js.indexOf('async function startTab('))).toContain('const d = mask.maskDraft(draft)')
    // Named again before its request is in the page, an empty one would be kept over it
    expect(js).toMatch(/await startTab\(\)[^\n]*\n(?:\s*\/\/[^\n]*\n)*\s*bridge\.panels\.onOpen\(/)
  })

  // The real app showed "No collection" beside a request just added to one from its tab
  it('opens in the sidebar the collection a tab put its request in', () => {
    const js = read('panel.js')
    expect(js).toContain("bus.postMessage({ type: 'added', collection: target.id })")
    expect(js).toMatch(/if \(place\.view === 'side' && m\?\.type === 'added' && collections\.some\(\(c\) => c\.id === m\.collection\)\) await openCollection\(m\.collection\)/)
  })

  it('keeps the environment chosen for every page of the project, and a tab says which one it sends with', () => {
    const js = read('panel.js')
    expect(js).toContain('bridge.storage.set(K.environment, id)')
    expect(js).toContain("$('tab-env').textContent = t('sendsWith', { name: chosen })")
    expect(js).toContain("envId = envs.some((e) => e.id === chosen) ? chosen : ''")
  })

  it('asks for agents’ requests beside the lists, never in a request’s tab', () => {
    const js = read('panel.js')
    expect(js).toMatch(/function loadAgents\(\) \{(?:\s*\/\/[^\n]*)?\s*if \(place\.view === 'tab'\) return/)
    expect(js).toContain("if (place.view !== 'tab') bridge.host.onMessage(onHostMessage)")
    expect(js).toContain("$('side-slot').append($('agent-requests'), $('agent-more'), $('ask'), $('alert'), $('status'))")
  })

  it('draws the page only once it knows where it is', () => {
    expect(read('index.html')).toContain('<div id="layout" class="layout" hidden>')
    const css = read('panel.css')
    expect(css).toMatch(/\.view-side \.main,\s*\.view-side #col-add,\s*\.view-tab \.side \{\s*display: none;/)
  })
})

// The plugin panel theme design: the panel draws from the theme, its four choices are the app's own lists, a response body
// copies, and a collection's import and export are buttons with words
describe('HTTP Client’s page in the app’s theme', () => {
  it('has no native select', () => {
    expect(read('index.html')).not.toMatch(/<select\b/)
    for (const id of ['env', 'col', 'method', 'body-kind']) expect(read('panel.js'), id).toContain(`listbox.attach($('${id}'), $('${id}-list')`)
  })

  it('the response line has Copy before the snapshot', () => {
    const page = read('index.html')
    expect(page.indexOf('id="res-copy"')).toBeGreaterThan(-1)
    expect(page.indexOf('id="res-copy"')).toBeLessThan(page.indexOf('id="snapshot"'))
  })

  it('collections show add, import and export as labelled buttons and rename and delete as icons', () => {
    const page = read('index.html')
    for (const [id, key] of [['col-add', 'addCurrent'], ['col-import', 'import'], ['col-export', 'export']]) expect(page).toMatch(new RegExp(`id="${id}"[^>]*>(?:<svg[^]*?</svg>)?<span data-text="${key}"`))
    for (const [id, key] of [['col-rename', 'rename'], ['col-delete', 'delete']]) expect(page).toMatch(new RegExp(`id="${id}"[^>]*data-title="${key}"`))
  })

  it('copies through clipboard.writeText only in the Copy handler, never navigator.clipboard', () => {
    const js = read('panel.js')
    for (const file of scripts()) expect(read(file), file).not.toMatch(/navigator\.clipboard/)
    expect(js.split('bridge.clipboard.writeText(').length - 1).toBe(1)
    expect(js).toContain("$('res-copy').addEventListener('click', () => void copyResponse())")
    expect(js).toContain('response.copyTextOf(last === null ? null : last.res, CLIPBOARD_MAX)')
  })

  it('colours a JSON body through text nodes', () => {
    expect(read('panel.js')).toContain('response.jsonTokens(v.text)')
  })

  // The final review: a 617 KB JSON array is 156,001 tokens, past what a spread into replaceChildren takes, and the
  // answer then read as a refused request
  it('colours a JSON body only up to COLOUR_MAX characters, through a fragment, and shows a longer one as plain text', () => {
    const js = read('panel.js')
    expect(js).toContain("if (v.kind === 'json' && v.text.length <= response.COLOUR_MAX) {")
    expect(js).toContain('const fragment = document.createDocumentFragment()')
    expect(js).not.toMatch(/replaceChildren\(\.\.\.response\.jsonTokens/)
  })

  it('offers Copy for any answer with a body, and says on a click why one is not copied', () => {
    const js = read('panel.js')
    expect(js).toMatch(/function copyable\(\) \{\s*return response\.copyTextOf\(last === null \? null : last\.res, CLIPBOARD_MAX\)\.why !== 'none'\s*\}/)
  })

  it('moves between the request tabs with the arrows, one Tab stop on the tab picked', () => {
    const js = read('panel.js')
    expect(read('index.html')).toContain('<div id="req-tabs" class="tabs" role="tablist">')
    expect(js).toContain("listbox.rove($('req-tabs'), '[role=tab]', { vertical: false, onMove: (b) => showTab(b.dataset.tab) })")
    expect(js).toContain('tab.tabIndex = tab.dataset.tab === name ? 0 : -1')
  })

  // The real run showed a secret's name squeezed to nothing by its origins in the sidebar
  it('keeps a secret’s name and lets its origins shrink with an ellipsis', () => {
    const css = read('panel.css')
    expect(css).toMatch(/\.row > \.label \{[^}]*flex: 0 1 auto;[^}]*max-width: 60%;/)
    expect(css).toMatch(/\.row > \.sub \{[^}]*flex: 1;[^}]*min-width: 0;/)
  })

  it('draws on the theme’s background', () => {
    expect(read('panel.css')).toMatch(/body \{[^}]*background: var\(--astera-bg, #0a0a0a\);/)
  })

  it('draws only from --astera variables', () => {
    const css = read('panel.css').replace(/var\(--astera-[a-z-]+(?:,(?:[^()]|\([^()]*\))*)?\)/g, 'VAR')
    expect(css).not.toMatch(/\b(?:Canvas|CanvasText|GrayText|ButtonFace|ButtonText|Field|FieldText|Highlight)\b/)
    expect(css).not.toMatch(/rgba?\(/)
    expect([...css.matchAll(/#[0-9a-fA-F]{3,8}\b/g)].map((m) => m[0]).filter((c) => c !== '#fff')).toEqual([])
    expect(css).not.toMatch(/var\(--(?!astera-)/)
  })

  // HTTP Client agent tools design §3, §5, §6
  it('has an AI agents section, agent cards and agent activity, with no native select', () => {
    const html = read('index.html')
    for (const id of ['agents', 'agents-list', 'agents-empty', 'agent-requests', 'activity', 'activity-list', 'activity-empty']) expect(html, id).toContain(`id="${id}"`)
    expect(html).not.toMatch(/<select\b/)
  })

  it('asks its Host code for origins and sends Send and Decline to it', () => {
    const js = read('panel.js')
    for (const m of ['agents.origins', 'agents.allow', 'agent.pending', 'agent.send', 'agent.decline', 'agent.request', 'agent.request-end', 'agent.request-outcome']) expect(js, m).toContain(`'${m}'`)
    expect(js).toContain('bridge.host.send(')
    expect(js).toContain('bridge.host.onMessage(')
  })

  // The real run (2026-12-06): a secret set after the panel opened was missing from the AI agents rows until a switch was
  // turned; a new card went under the ended ones; the request on a card was not in the code font
  it('draws the AI agents rows again with the secrets, puts a new card first, and shows its request in the code font', () => {
    const js = read('panel.js')
    const renderSecrets = /function renderSecrets\(\) \{[\s\S]*?\n  \}\n/.exec(js)?.[0] ?? ''
    expect(renderSecrets).toContain('renderAgentOrigins()')
    expect(js).toContain('box.prepend(c.card)')
    expect(read('panel.css')).toMatch(/pre\.agent-request \{[^}]*font: [^;]*var\(--astera-font-mono/)
  })

  // Final review (branch 2): a card that hears nothing ends, focus stays where the person was, a decline says so, the
  // request on a card shows hidden characters, and the waiting requests past one answer are counted
  it('ends a card that hears nothing, keeps focus, says Declined, shows hidden characters and counts the rest', () => {
    const js = read('panel.js')
    expect(js).toContain("t('agentNoWord')")
    expect(js).toContain("t('agentDeclined')")
    expect(js).toContain('response.visibleText(')
    expect(js).toContain("t('agentMore'")
    expect(js).toMatch(/renderAgentOrigins\([^)]+\)/)
    expect(js).toMatch(/close\.focus\(\)/)
  })

  it('reads agent activity through window.astera.agentCalls', () => {
    expect(read('panel.js')).toContain('bridge.agentCalls()')
  })
})
