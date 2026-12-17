// Docker Explorer's page (PE-04 under ADR-008's CSP): classic scripts of its own, loaded in order, no inline script or
// handler, no address in its own code, no HTML from text, and no way out but its own Host code: it asks Astera for no
// network, file or secret.
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadUi } from './loadUi'

const ui = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'ui')
const read = (file: string): string => readFileSync(path.join(ui, file), 'utf8')
const LIBS = ['lib/text.js', 'lib/view.js', 'lib/listbox.js']
const scripts = (): string[] => ['panel.js', ...readdirSync(path.join(ui, 'lib')).map((f) => `lib/${f}`)]

describe('Docker Explorer’s page', () => {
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

  it('talks to its Host code and nothing else', () => {
    expect(read('panel.js')).toContain('window.astera.host.send(')
    expect(read('panel.js')).toContain('bridge.host.onMessage(')
    for (const file of scripts()) {
      expect(read(file), file).not.toMatch(/(?:window\.astera|bridge)\.(?:net|files|secrets)\./)
      expect(read(file), file).not.toMatch(/\bfetch\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon/)
    }
  })

  it('renews its runs and cancels them when the page goes', () => {
    expect(read('panel.js')).toMatch(/type: 'renew'/)
    expect(read('panel.js')).toMatch(/addEventListener\('pagehide'/)
  })

  it('draws dark, on the theme’s background', () => {
    expect(read('panel.css')).toMatch(/color-scheme: dark;/)
    expect(read('panel.css')).toMatch(/body \{[^}]*background: var\(--astera-bg, #0a0a0a\);/)
  })

  it('its modules load together and each names itself', () => {
    expect(Object.keys(loadUi(LIBS)).sort()).toEqual(['listbox', 'text', 'view'])
  })

  it('asks Astera for the language and the project', () => {
    expect(read('panel.js')).toContain('window.astera.context()')
  })

  // The real run showed "Done" wiped at once: the refresh after an action cleared the status line it had just written
  it('says how an action ended after the refresh that follows it', () => {
    expect(read('panel.js')).toMatch(/const sentence = [^\n]*view\.runEndSentence\(t, m, command\)\s*void refresh\(\)\.then\(\(\) => showStatus\(sentence\)\)/)
  })

  // The design: "Cancel stops it (the containers started so far stay, and the panel says so)"; the first build had no
  // Cancel for an action at all
  it('offers Cancel while an action runs, and says what a cancelled Up leaves', () => {
    expect(read('index.html')).toMatch(/<button id="run-cancel"[^>]*data-text="cancelRun"/)
    expect(read('panel.js')).toMatch(/\$\('run-cancel'\)\.addEventListener\('click'/)
    expect(read('panel.js')).toMatch(/m\.failure === 'cancelled' && effect === 'up' \? t\('upCancelled'\)/)
  })

  // Final review M1: Logs, Inspect, Logs inside one round trip left the first follow running and writing into the log
  it('cancels a logs start that a newer one replaced while it waited', () => {
    expect(read('panel.js')).toMatch(/const generation = \+\+logGeneration/)
    expect(read('panel.js')).toMatch(/generation !== logGeneration[\s\S]{0,120}cancelRun\(a\.runId\)/)
  })

  // Final review M3: the note named only the first drop, and text after a gap was glued onto the line before it
  it('counts every drop, and breaks the line at one', () => {
    expect(read('panel.js')).toMatch(/droppedTotal \+= dropped/)
    expect(read('panel.js')).toMatch(/if \(logs\.partial !== ''\) logs = view\.appendLog\(logs, '\\n'\)/)
  })

  // Final review M6: after the plugin restarted, a view kept "Running", a live Cancel and a checked Follow for runs that
  // were gone
  it('ends the runs a renewal no longer names', () => {
    expect(read('panel.js')).toMatch(/const sent = \[\.\.\.runs\.keys\(\)\]\.slice\(0, 50\)[\s\S]*for \(const runId of sent\) if \(!alive\.includes\(runId\)\)/)
  })

  // Final review M4: the panel sends each later page's request with the snapshot its first page came with
  it('pages a list by the snapshot its first page came with', () => {
    expect(read('panel.js')).toMatch(/\.\.\.\(snapshot !== null \? \{ snapshot \} : \{\}\)/)
    expect(read('panel.js')).toMatch(/if \(offset !== 0 && a\.offset === 0\)/)
  })

  // Final review M8: a held or doubled Enter could land on Run of a Down as soon as the plan arrived
  it('puts the approval’s focus on Cancel', () => {
    expect(read('panel.js')).toMatch(/\$\('ask-cancel'\)\.focus\(\)/)
    expect(read('panel.js')).not.toMatch(/\$\('ask-run'\)\.focus\(\)/)
  })

  // Final review I3, and the recheck: closing the sidebar view sent no cancel, so a follow lived on until its lease ran
  // out. A shown view's runs are leased 30 s; a hidden one (its timers then wake once a minute) says so at once
  it('renews its runs saying whether it is hidden, and at once when that changes', () => {
    expect(read('panel.js')).toMatch(/type: 'renew', view: viewId, runIds: sent, hidden: document\.visibilityState === 'hidden'/)
    expect(read('panel.js')).toMatch(/addEventListener\('visibilitychange', \(\) => \{(?:\s*\/\/[^\n]*)?\s*renew\(\)/)
  })

  // Final review I3: an approved action runs to its end when its view goes; only a log follow is stopped with it
  it('cancels only its log runs when the page goes, and says an action runs on', () => {
    expect(read('panel.js')).toMatch(/addEventListener\('pagehide', \(\) => \{\s*for \(const \[runId, run\] of \[\.\.\.runs\]\) if \(run\.kind === 'logs'\) cancelRun\(runId\)/)
    expect(read('index.html')).toMatch(/id="ask-note"[^>]*data-text="approveNote"/)
  })

  // The real run showed stats asked for every 5 s while the Compose tab was shown
  it('asks for stats only while the containers tab shows them', () => {
    expect(read('panel.js')).toMatch(/if \(tab !== 'containers' \|\| detailTab !== 'stats'/)
  })

  // The real run showed a picked container's details below a long list in the narrow sidebar view, out of sight; and
  // with 'nearest' they came only half into view, since they grow once inspect has answered
  it('brings a picked container’s details into view in the one-column layout, once they are filled', () => {
    expect(read('panel.js')).toMatch(/if \(reveal && window\.matchMedia\('\(max-width: 719px\)'\)\.matches\) \$\('detail-body'\)\.scrollIntoView\(\{ block: 'start' \}\)/)
    expect(read('panel.css')).toMatch(/@media \(min-width: 720px\) \{\s*\.split/)
    // On picking, and again once inspect (its text or its refusal), logs or stats have filled the details: the page is
    // only that long then. Four calls and the function itself.
    expect(read('panel.js')).toMatch(/reveal = true\s*revealDetail\(\)/)
    expect(read('panel.js').match(/\brevealed\(\)/g)?.length).toBe(5)
  })
})

// The plugin panel theme design: the panel draws from the theme, its state filter is the app's own list, the tab rows carry
// counts and their right-end tools sit centred, and a container's actions are named icon buttons
describe('Docker Explorer’s page in the app’s theme', () => {
  it('has no native select', () => {
    expect(read('index.html')).not.toMatch(/<select\b/)
    expect(read('panel.js')).toMatch(/listbox\.attach\(\$\('state'\), \$\('state-list'\)/)
  })

  it('the tab rows carry counts', () => {
    for (const name of ['containers', 'images', 'compose']) expect(read('index.html')).toContain(`id="count-${name}"`)
    expect(read('panel.js')).toContain("$('count-containers').textContent = String(containers.length)")
  })

  // The fix pass's screen check: a long name and its status widened the container list past its 300 px column, and the
  // detail column then covered the status and the group's count
  it('keeps the container list as wide as its column, a long name cut with an ellipsis', () => {
    const css = read('panel.css')
    expect(css).toMatch(/\.groups \{[^}]*grid-template-columns: minmax\(0, 1fr\);/)
    expect(css).toMatch(/\.rows \{[^}]*grid-template-columns: minmax\(0, 1fr\);/)
    expect(css).toMatch(/\.row button\.name \{[^}]*white-space: nowrap;/)
  })

  // The final review: Images and Compose showed no count until each tab was opened
  it('a refresh fills every tab’s count, the shown tab first', () => {
    const js = read('panel.js')
    expect(js).toMatch(/if \(st\.ok && st\.server !== null\) \{\s*await loadTab\(tab\)\s*for \(const other of TABS\) if \(other !== tab\) await loadTab\(other\)\s*\}/)
    expect(js).toContain('async function loadTab(which) {')
  })

  it('moves between tabs with the arrows, one Tab stop on the tab picked', () => {
    const page = read('index.html')
    expect(page).toContain('<nav id="main-tabs" class="tabs" role="tablist">')
    expect(page).toContain('<nav id="detail-tabs" class="tabs" role="tablist">')
    const js = read('panel.js')
    expect(js).toContain("listbox.rove($('main-tabs'), '[role=tab]', { vertical: false, onMove: (b) => showTab(b.id.slice('tab-'.length)) })")
    expect(js).toContain("listbox.rove($('detail-tabs'), '[role=tab]', { vertical: false, onMove: (b) => showDetail(b.id.slice('d-tab-'.length)) })")
    expect(js).toContain("$(`tab-${name}`).tabIndex = name === which ? 0 : -1")
    expect(js).toContain("$(`d-tab-${name}`).tabIndex = name === which ? 0 : -1")
  })

  it('Follow and Clear sit in the detail tab row’s tool group', () => {
    const page = read('index.html')
    const start = page.indexOf('class="tab-tools"')
    expect(start).toBeGreaterThan(-1)
    const tools = page.slice(start, page.indexOf('</span>', page.indexOf('id="logs-clear"')))
    expect(tools).toContain('id="follow"')
    expect(tools).toContain('id="logs-clear"')
    expect(read('panel.css')).toMatch(/\.tab-tools \{[^}]*align-self: center;/)
    // Beside the tablist, not in it: a tablist holds tabs only
    const nav = page.slice(page.indexOf('<nav id="detail-tabs"'), page.indexOf('</nav>', page.indexOf('<nav id="detail-tabs"')))
    expect(nav).not.toContain('tab-tools')
    expect(page).toMatch(/<div class="tab-row">\s*<nav id="detail-tabs"/)
  })

  it('container actions are icon buttons with names', () => {
    const js = read('panel.js')
    expect(js).toContain("className: 'icon-btn', title: t(action), ariaLabel: t(action)")
    expect(js).toContain('className: `dot ${dotOf(c.state)}`')
  })

  it('draws only from --astera variables', () => {
    const css = read('panel.css').replace(/var\(--astera-[a-z-]+(?:,(?:[^()]|\([^()]*\))*)?\)/g, 'VAR')
    expect(css).not.toMatch(/\b(?:Canvas|CanvasText|GrayText|ButtonFace|ButtonText|Field|FieldText|Highlight)\b/)
    expect(css).not.toMatch(/rgba?\(/)
    expect([...css.matchAll(/#[0-9a-fA-F]{3,8}\b/g)].map((m) => m[0]).filter((c) => c !== '#fff')).toEqual([])
    expect(css).not.toMatch(/var\(--(?!astera-)/)
  })
})

// Plugin results in tabs: a container picked in the sidebar opens in a tab of its own, which shows only its details
describe('Docker Explorer’s page in the sidebar and in a container’s tab', () => {
  it('opens a tab for the container picked in the sidebar’s view, and its details beside the list elsewhere', () => {
    const js = read('panel.js')
    expect(js).toMatch(/function select\(c\) \{\s*if \(place\.view === 'side'\) \{\s*selected = c\s*renderContainers\(\)\s*void openTab\(c\)\s*return\s*\}/)
    expect(js).toContain("await bridge.panels.open({ key: view.keyOf(data), title: c.name, hint: 'Docker', data })")
  })

  it('shows a tab’s container only in the context it was opened in', () => {
    const js = read('panel.js')
    const start = js.slice(js.indexOf('async function startTab('), js.indexOf('async function findContainer('))
    expect(start.indexOf('st.context.endpoint !== want.endpoint')).toBeGreaterThan(-1)
    expect(start.indexOf('st.context.endpoint !== want.endpoint')).toBeLessThan(start.indexOf('await findContainer()'))
  })

  it('hides each view’s other half, the page drawn only once it knows where it is', () => {
    const css = read('panel.css')
    const hidden = css.slice(css.indexOf('.view-side .detail,'), css.indexOf('display: none;', css.indexOf('.view-side .detail,')))
    for (const part of ['.bar', '#agents-row', '#main-tabs', '#list-tools', '#containers', '#activity', '#status-line']) expect(hidden, part).toContain(`.view-tab ${part}`)
    expect(read('index.html')).toContain('<div id="app" class="app" hidden>')
  })

  it('tells a container’s tab that an action ended', () => {
    const js = read('panel.js')
    expect(js).toMatch(/showStatus\(sentence\)\)\s*bus\.postMessage\(\{ type: 'changed' \}\)/)
    // A container clicked again is read again, unless its log is being followed
    expect(js).toContain("selected.id === c.id && detailTab === 'logs' && $('follow').checked) selected = c")
    expect(js).toContain('bus.onmessage = () => void (selected === null ? startTab() : findContainer())')
  })
})

// Plugin agent tools design §3 to §5: the switch for the context shown, an action an agent asked for on a card, and what
// agents asked of the plugin in this project
describe('Docker Explorer’s page for agents', () => {
  it('has the Allow AI agents switch for the context shown, warning when its endpoint is another computer', () => {
    expect(read('index.html')).toMatch(/<input id="agents-allow" type="checkbox" \/>/)
    expect(read('index.html')).toContain('id="agents-remote"')
    const js = read('panel.js')
    expect(js).toContain("type: 'agents.allowed'")
    expect(js).toMatch(/type: 'agents\.allow', context: s\.context\.name, endpoint: s\.context\.endpoint, on/)
    expect(js).toMatch(/\$\('agents-remote'\)\.hidden = s\.context\.local/)
  })

  it('shows an agent request as a card, Decline before Run, and runs it through plan naming the request', () => {
    const js = read('panel.js')
    expect(js).toContain("type: 'agent.pending'")
    expect(js).toContain("type: 'agent.decline', id")
    expect(js).toMatch(/type: 'plan', agentRequest: r\.id/)
    expect(js).toMatch(/\[decline, runButton\]/)
    expect(js).toMatch(/decline\.focus\(\)/)
    expect(js).toMatch(/m\.type === 'agent\.request' \|\| m\.type === 'agent\.request-end'/)
    // Another computer asks twice, as the panel's own approval does, the focus going back to Decline (final review M1)
    expect(js).toMatch(/if \(r\.remote && stage === 1\)/)
    expect(js).toMatch(/runButton\.textContent = t\('remoteRun', \{ endpoint: r\.endpoint \}\)\s*decline\.focus\(\)/)
    // Final review M8: agent cards come after the person's own approval, and take the focus only from nothing
    const page = read('index.html')
    expect(page.indexOf('id="agent-requests"')).toBeGreaterThan(page.indexOf('id="ask"'))
    expect(js).toMatch(/const idle = document\.activeElement === null \|\| document\.activeElement === document\.body/)
    // Screen check: the Context row read "Context Context desktop-linux (…)": its value is the name and endpoint alone
    expect(js).toContain("el('dd', { text: `${r.context} (${r.endpoint})` })")
    expect(js).not.toContain("t('approveContext', { name: r.context")
  })

  it('lists what agents asked in this project from window.astera.agentCalls()', () => {
    expect(read('index.html')).toContain('id="activity-list"')
    expect(read('panel.js')).toContain('bridge.agentCalls()')
  })
})
