import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

vi.mock('../i18n/I18nProvider', () => ({ useI18n: () => ({ lang: 'en', t: (key: string) => key, tm: (m: unknown) => String(m) }) }))

const { ConfirmView } = await import('./ConfirmHost')

// 2d final review M7: the plugin install warning (spec §31) puts the trust sentence after the permissions, before the
// buttons; a confirm modal's footer is drawn there.
describe('ConfirmView', () => {
  it('draws the body, the choices, the footer, then the buttons', () => {
    const html = renderToStaticMarkup(
      React.createElement(ConfirmView, {
        pending: { title: 'TITLE', body: 'BODY-TEXT', footer: 'FOOTER-TEXT', choices: [{ id: 'a', label: 'CHOICE-LABEL' }], resolve: () => {} },
        checked: ['a'],
        onChecked: () => {}
      })
    )
    const at = (s: string): number => html.indexOf(s)
    expect(at('BODY-TEXT')).toBeLessThan(at('CHOICE-LABEL'))
    expect(at('CHOICE-LABEL')).toBeLessThan(at('FOOTER-TEXT'))
    expect(at('FOOTER-TEXT')).toBeLessThan(at('<button'))
  })

  // Provider plugin SDK §8, the approved removal mockup: what stands in the way, in a warning box after the body and before
  // the choices, each item with its icon and a quieter word beside it
  it('draws a notice after the body and before the choices: its title, its items with their icon, then its note', () => {
    const html = renderToStaticMarkup(
      React.createElement(ConfirmView, {
        pending: {
          title: 'T',
          body: 'BODY-TEXT',
          notice: { title: 'NOTICE-TITLE', items: [{ label: 'ITEM-ONE', meta: 'META-ONE', icon: React.createElement('i', { className: 'ICON-ONE' }) }, { label: 'ITEM-TWO' }], note: 'NOTE-TEXT' },
          choices: [{ id: 'a', label: 'CHOICE-LABEL' }],
          resolve: () => {}
        },
        checked: [],
        onChecked: () => {}
      })
    )
    const at = (s: string): number => html.indexOf(s)
    expect(html).toContain('class="confirm-notice"')
    for (const [a, b] of [['BODY-TEXT', 'NOTICE-TITLE'], ['NOTICE-TITLE', 'ICON-ONE'], ['ICON-ONE', 'ITEM-ONE'], ['ITEM-ONE', 'META-ONE'], ['META-ONE', 'ITEM-TWO'], ['ITEM-TWO', 'NOTE-TEXT'], ['NOTE-TEXT', 'CHOICE-LABEL']])
      expect(at(a), `${a} before ${b}`).toBeLessThan(at(b))
    expect(at('ITEM-TWO')).toBeGreaterThan(-1)
  })

  // Provider plugin SDK §6, the approved consent mockup: a plain box of the agents an install adds, each with its rows of
  // what each side runs (a command in code, a line an update replaces struck through), its hint under the title
  it('draws a plain notice with its hint, and each item’s rows: the label, the value in code or words, its note, struck when gone', () => {
    const html = renderToStaticMarkup(
      React.createElement(ConfirmView, {
        pending: {
          title: 'T',
          body: 'B',
          notice: {
            tone: 'plain',
            title: 'AGENTS-TITLE',
            hint: 'AGENTS-HINT',
            items: [
              {
                label: 'Mock Agent',
                rows: [
                  { label: 'CHAT-LABEL', value: 'mock-agent acp', code: true, gone: true },
                  { label: '', value: 'npx mock acp', code: true },
                  { label: 'ACCOUNT-LABEL', value: 'FOLDER-WORDS', note: '(MOCK_HOME)' }
                ]
              }
            ]
          },
          resolve: () => {}
        },
        checked: [],
        onChecked: () => {}
      })
    )
    const at = (s: string): number => html.indexOf(s)
    expect(html).toContain('class="confirm-notice plain"')
    expect(at('AGENTS-TITLE')).toBeLessThan(at('AGENTS-HINT'))
    expect(at('AGENTS-HINT')).toBeLessThan(at('Mock Agent'))
    expect(html).toMatch(/<dd class="gone"><code>mock-agent acp<\/code><\/dd>/)
    expect(html).toMatch(/<dt><\/dt><dd><code>npx mock acp<\/code><\/dd>/)
    expect(html).toMatch(/<dt>ACCOUNT-LABEL<\/dt><dd><span>FOLDER-WORDS<\/span><span class="confirm-notice-meta">\(MOCK_HOME\)<\/span><\/dd>/)
  })

  // A question whose confirm loses work (a hunk discard): Cancel holds the focus, so a stray Enter keeps the work
  it('gives Cancel the focus when asked to', () => {
    const html = renderToStaticMarkup(React.createElement(ConfirmView, { pending: { title: 'T', body: 'B', cancelFocus: true, resolve: () => {} }, checked: [], onChecked: () => {} }))
    const buttons = html.match(/<button[^>]*>/g) ?? []
    expect(buttons.filter((b) => b.includes('autofocus'))).toHaveLength(1)
    expect(buttons.find((b) => b.includes('autofocus'))).not.toContain('primary')
  })

  // The register dialog: an account's servers, skills and plugins are areas, each named once, with a rule between them,
  // rather than a kind word on every row
  it('draws each group of choices under its name once, with a rule between groups', () => {
    const html = renderToStaticMarkup(
      React.createElement(ConfirmView, {
        pending: {
          title: 'T',
          body: 'B',
          choices: [
            { id: 'a', label: 'LINEAR', group: 'GROUP-MCP' },
            { id: 'b', label: 'GITHUB', group: 'GROUP-MCP' },
            { id: 'c', label: 'HUD', group: 'GROUP-PLUGINS' }
          ],
          resolve: () => {}
        },
        checked: [],
        onChecked: () => {}
      })
    )
    const at = (s: string): number => html.indexOf(s)
    expect(html.match(/GROUP-MCP/g)).toHaveLength(1)
    expect(html.match(/<hr/g)).toHaveLength(1)
    expect(at('GROUP-MCP')).toBeLessThan(at('LINEAR'))
    expect(at('LINEAR')).toBeLessThan(at('GITHUB'))
    expect(at('GITHUB')).toBeLessThan(at('<hr'))
    expect(at('<hr')).toBeLessThan(at('GROUP-PLUGINS'))
    expect(at('GROUP-PLUGINS')).toBeLessThan(at('HUD'))
  })

  it('draws choices without a group as one list, with no name and no rule', () => {
    const html = renderToStaticMarkup(
      React.createElement(ConfirmView, {
        pending: { title: 'T', body: 'B', choices: [{ id: 'a', label: 'A-LABEL' }, { id: 'b', label: 'B-LABEL' }], resolve: () => {} },
        checked: [],
        onChecked: () => {}
      })
    )
    expect(html).toContain('B-LABEL')
    expect(html).not.toContain('<hr')
    expect(html).not.toContain('confirm-choices-group')
  })

  // The register dialog with many servers, skills and plugins ran past the window at both ends, its buttons out of
  // reach. It stops at 80% of the window and its list of choices scrolls, the title, body, footer and buttons staying
  // in view. Layout cannot be measured here, so the rules are read from styles.css, as shrinkCss.test.ts does.
  it('stops at 80% of the window and scrolls its list of choices inside', () => {
    const html = renderToStaticMarkup(
      React.createElement(ConfirmView, {
        pending: { title: 'T', body: 'B', choices: [{ id: 'a', label: 'A' }], resolve: () => {} },
        checked: [],
        onChecked: () => {}
      })
    )
    expect(html).toContain('class="modal confirm-modal"')
    const styles = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../styles.css'), 'utf8')
    expect(styles).toMatch(/\.modal\.confirm-modal\s*\{[^}]*max-height:\s*80vh/)
    // min-height: 0 lets the list, a flex item of the modal's column, shrink below its rows; overflow scrolls them
    expect(styles).toMatch(/\.confirm-modal \.confirm-choices\s*\{[^}]*min-height:\s*0/)
    expect(styles).toMatch(/\.confirm-modal \.confirm-choices\s*\{[^}]*overflow-y:\s*auto/)
  })

  // A plugin's install consent, its box of agents above one permission: the window reached its height and the list, the
  // one item allowed to shrink, was squeezed to half a checkbox. With a box of agents, the box scrolls instead and the
  // choices after a notice keep their rows.
  it('scrolls a box of agents, not the choices after it, when a consent runs out of height', () => {
    const html = renderToStaticMarkup(
      React.createElement(ConfirmView, {
        pending: { title: 'T', body: 'B', notice: { tone: 'plain', title: 'AGENTS', items: [{ label: 'A' }] }, choices: [{ id: 'a', label: 'A' }], resolve: () => {} },
        checked: [],
        onChecked: () => {}
      })
    )
    expect(html.indexOf('class="confirm-notice plain"')).toBeLessThan(html.indexOf('class="confirm-choices"'))
    const styles = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../styles.css'), 'utf8')
    expect(styles).toMatch(/\.confirm-modal \.confirm-notice\.plain\s*\{[^}]*min-height:\s*0[^}]*overflow-y:\s*auto/)
    expect(styles).toMatch(/\.confirm-modal \.confirm-notice ~ \.confirm-choices\s*\{[^}]*flex-shrink:\s*0/)
  })

  // The approved consent mockup (12-20, "주절주절 쓸데없는 말이 많아"): a plugin's install or update consent is a head of its
  // tile, its title and one line of its version and source; then its agents in cards under their heading and its choices
  // in one card under theirs; then the trust sentence shortened beside the buttons, the whole of it on hover
  it('draws a plugin consent as the approved mockup: a head, sections of cards, then the trust line beside the buttons', () => {
    const html = renderToStaticMarkup(
      React.createElement(ConfirmView, {
        pending: {
          title: 'TITLE',
          body: '',
          consent: { meta: 'META-LINE', choicesTitle: 'PERMS-TITLE', trust: { short: 'TRUST-SHORT', full: 'TRUST-FULL' } },
          notice: {
            tone: 'plain',
            title: 'AGENTS-TITLE',
            items: [{ label: 'Mock Agent', meta: 'SIDES', icon: React.createElement('i', { className: 'ICON' }), rows: [{ label: 'CHAT', value: 'mock-agent acp', code: true }] }]
          },
          choices: [{ id: 'a', label: 'CHOICE-LABEL' }],
          confirmLabel: 'INSTALL',
          resolve: () => {}
        },
        checked: ['a'],
        onChecked: () => {}
      })
    )
    const at = (s: string): number => html.indexOf(s)
    expect(html).toContain('class="modal confirm-modal confirm-consent"')
    const order = [
      'consent-head', 'plugin-tile', 'TITLE', 'META-LINE', 'consent-body', 'AGENTS-TITLE', 'ICON', 'Mock Agent', 'SIDES', 'CHAT',
      'PERMS-TITLE', 'CHOICE-LABEL', 'consent-foot', 'TRUST-SHORT', 'INSTALL'
    ]
    for (let i = 1; i < order.length; i++) expect(at(order[i - 1]), `${order[i - 1]} before ${order[i]}`).toBeLessThan(at(order[i]))
    expect(html).toMatch(/<span class="consent-trust" title="TRUST-FULL">/)
    expect(html).toMatch(/<dt>CHAT<\/dt><dd><code class="consent-code">mock-agent acp<\/code><\/dd>/)
    // An empty body draws no paragraph, and the trust sentence is said once, on hover
    expect(html).not.toContain('confirm-body')
    expect(html.match(/TRUST-FULL/g)).toHaveLength(1)
    // The window scrolls its middle, its head and its buttons staying in view
    const styles = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../styles.css'), 'utf8')
    expect(styles).toMatch(/\.confirm-consent \.consent-body\s*\{[^}]*min-height:\s*0[^}]*overflow-y:\s*auto/)
    expect(styles).toMatch(/\.modal\.confirm-consent\s*\{[^}]*padding:\s*0[^}]*overflow:\s*hidden/)
  })

  it('keeps what an update changes above a consent\u2019s sections, says it asks for nothing in its choices\u2019 card, and strikes an update\u2019s old line', () => {
    const html = renderToStaticMarkup(
      React.createElement(ConfirmView, {
        pending: {
          title: 'T',
          body: 'REPLACES-LINE',
          consent: { meta: 'M', choicesTitle: 'PERMS-TITLE', empty: 'ASKS-NOTHING', trust: { short: 'S', full: 'F' } },
          notice: { tone: 'warn', title: 'CHANGES-TITLE', items: [{ label: 'Mock Agent', rows: [{ label: 'CHAT', value: 'old acp', code: true, gone: true }, { label: '', value: 'new acp', code: true }] }] },
          resolve: () => {}
        },
        checked: [],
        onChecked: () => {}
      })
    )
    const at = (s: string): number => html.indexOf(s)
    for (const [a, b] of [['REPLACES-LINE', 'CHANGES-TITLE'], ['CHANGES-TITLE', 'PERMS-TITLE'], ['PERMS-TITLE', 'ASKS-NOTHING']]) expect(at(a), `${a} before ${b}`).toBeLessThan(at(b))
    expect(html).toContain('class="consent-heading warn"')
    expect(html).toMatch(/<dd class="gone"><code class="consent-code">old acp<\/code><\/dd>/)
    // The line keeps only the body's gap below it: .confirm-text's own margin, declared later, made it twice as far
    const styles = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../styles.css'), 'utf8')
    expect(styles).toMatch(/\.confirm-consent \.consent-lines\s*\{[^}]*margin:\s*0;/)
  })

  // A plugin's secret came in a white box with its name in the dialog's body type: the dialog's field is a label holding a
  // span and a password input, which neither `.field label` nor `.field input[type="text"]` reaches
  it('draws a secret’s field as the app’s forms draw theirs', () => {
    const html = renderToStaticMarkup(
      React.createElement(ConfirmView, {
        pending: { title: 'T', body: 'B', input: { label: 'jira.1 value', maxLength: 100, secret: true }, resolve: () => {} },
        checked: [],
        onChecked: () => {}
      })
    )
    expect(html).toMatch(/<label class="field"><span>jira\.1 value<\/span><input class="confirm-input" type="password"/)
    const styles = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../styles.css'), 'utf8')
    expect(styles).toMatch(/\.confirm-input\s*\{[^}]*background:\s*var\(--bg\)[^}]*border:\s*1px solid var\(--line-soft\)/)
    expect(styles).toMatch(/label\.field > span:first-child\s*\{[^}]*font-size:\s*12px[^}]*color:\s*var\(--text-dim\)/)
  })

  it('draws no footer when there is none', () => {
    const html = renderToStaticMarkup(
      React.createElement(ConfirmView, { pending: { title: 'T', body: 'B', resolve: () => {} }, checked: [], onChecked: () => {} })
    )
    expect(html.match(/confirm-body/g)).toHaveLength(1)
    expect(html).not.toContain('<pre')
  })

  // Claude plugin sharing §5.4: a marketplace-declared command is shown to the person as it is, before it runs
  it('draws a command in a code block after the body, as it is', () => {
    const command = 'npx -y "@acme/helper@1.2.0" --token=%TOKEN% & echo <done>\nhttps://example.test/archive.tgz'
    const html = renderToStaticMarkup(
      React.createElement(ConfirmView, { pending: { title: 'T', body: 'BODY-TEXT', code: command, resolve: () => {} }, checked: [], onChecked: () => {} })
    )
    const pre = /<pre class="confirm-code">([\s\S]*?)<\/pre>/.exec(html)
    expect(pre).not.toBeNull()
    const shown = pre![1].replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#x27;/g, "'").replace(/&amp;/g, '&')
    expect(shown).toBe(command)
    expect(html.indexOf('BODY-TEXT')).toBeLessThan(html.indexOf('<pre'))
    expect(html.indexOf('<pre')).toBeLessThan(html.indexOf('<button'))
  })

  // Task 10 review I1: a command confirmation opens from a poll, not a click, so a stray Enter must not run the command
  it('focuses Cancel, not the confirm button, when it shows a command', () => {
    const buttons = (pending: { title: string; body: string; code?: string; resolve: () => void }): string[] =>
      [...renderToStaticMarkup(React.createElement(ConfirmView, { pending, checked: [], onChecked: () => {} })).matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map(
        (m) => `${m[1]}${/autofocus/.test(m[0]) ? ' [focused]' : ''}`
      )
    expect(buttons({ title: 'T', body: 'B', code: 'npx run-me', resolve: () => {} })).toEqual(['common.cancel [focused]', 'common.confirm'])
    expect(buttons({ title: 'T', body: 'B', resolve: () => {} })).toEqual(['common.cancel', 'common.confirm [focused]'])
  })

  // Phase 3 Part 1b: a dismissal's note is asked in the modal, and the modal does not confirm without one
  it('draws a text field for an input after the body, and keeps confirm off while it is blank', () => {
    const pending = { title: 'T', body: 'BODY-TEXT', input: { label: 'WHY-LABEL', maxLength: 300 }, resolve: () => {} }
    const blank = renderToStaticMarkup(React.createElement(ConfirmView, { pending, checked: [], onChecked: () => {}, text: ' ', onText: () => {} }))
    expect(blank.indexOf('BODY-TEXT')).toBeLessThan(blank.indexOf('WHY-LABEL'))
    expect(blank).toMatch(/<input[^>]*class="confirm-input"[^>]*maxLength="300"|<input[^>]*maxLength="300"[^>]*class="confirm-input"/)
    expect(blank).toMatch(/<button class="primary" type="button" disabled=""/)
    const typed = renderToStaticMarkup(React.createElement(ConfirmView, { pending, checked: [], onChecked: () => {}, text: 'known', onText: () => {} }))
    expect(typed).not.toMatch(/<button class="primary" type="button" disabled=""/)
  })

  // The Git panel's rename: the field opens on the branch's name, which ConfirmHost puts in as the confirm opens
  it('opens the input with its initial text', () => {
    const src = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'ConfirmHost.tsx'), 'utf8')
    expect(src).toMatch(/setText\(next\?\.input\?\.initial \?\? ''\)/)
  })

  // A branch or tag name git would refuse says so under the field, and the confirm stays off
  it('shows what check says and turns the confirm off', () => {
    const check = (s: string): string | null => (s.includes(' ') ? 'BAD-NAME' : null)
    const pending = { title: 'T', body: 'B', input: { label: 'NAME', maxLength: 255, check }, resolve: () => {} }
    const bad = renderToStaticMarkup(React.createElement(ConfirmView, { pending, checked: [], onChecked: () => {}, text: 'a b', onText: () => {} }))
    expect(bad).toContain('BAD-NAME')
    expect(bad.indexOf('NAME')).toBeLessThan(bad.indexOf('BAD-NAME'))
    expect(bad).toMatch(/<button class="primary" type="button" disabled=""/)
    const good = renderToStaticMarkup(React.createElement(ConfirmView, { pending, checked: [], onChecked: () => {}, text: 'ab', onText: () => {} }))
    expect(good).not.toContain('BAD-NAME')
    expect(good).not.toMatch(/<button class="primary" type="button" disabled=""/)
  })
})

// Test matrix T17, a plugin removed by keys (2026-11-28 screen check): the confirm took the focus to its button and,
// closed, left it on nothing, so the keyboard lost its place after every answer, Cancel included. The rule is
// lib/dialogFocus.ts restoreTarget (tested there); the host's wiring is pinned by its text, as it needs a DOM.
describe('ConfirmHost and the focus', () => {
  const src = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'ConfirmHost.tsx'), 'utf8')

  it('gives the focus back to what had it when a confirm opened, once it closes and the focus is on nothing', () => {
    // Noted as the confirm is asked for, before it draws: its button takes the focus with autoFocus as it mounts, so an
    // effect after that would note the button itself (found on the hidden desktop)
    expect(src).toMatch(
      /subscribe\(\(next\) => \{\s*if \(next !== null && opener\.current === null\) opener\.current = document\.activeElement instanceof HTMLElement \? document\.activeElement : null\s*setPending\(next\)/
    )
    expect(src).toMatch(
      /const open = pending !== null\s*useEffect\(\(\) => \{\s*if \(open\) return\s*const saved = opener\.current\s*opener\.current = null\s*if \(saved\) queueMicrotask\(\(\) => restoreTarget\(saved, document\.activeElement, document\.body\)\?\.focus\(\)\)\s*\}, \[open\]\)/
    )
  })
})

// PE-B part 1 final review: a plugin panel's prompt tells a click on its Cancel from a prompt closed with Escape or a
// click outside it, and holds no button in the focus, so a stray Enter answers nothing
describe('a prompt closed without an answer', () => {
  it('settles as dismissed from Escape and the backdrop, as refused from the Cancel button', async () => {
    const { confirmModalWithChoices, settle } = await import('../lib/confirm')
    const a = confirmModalWithChoices({ title: 't', body: 'b' })
    settle(false, [], undefined, true)
    expect(await a).toEqual({ ok: false, checked: [], dismissed: true })
    const b = confirmModalWithChoices({ title: 't', body: 'b' })
    settle(false)
    expect(await b).toEqual({ ok: false, checked: [] })
    const src = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'ConfirmHost.tsx'), 'utf8')
    expect(src).toContain('backdropProps(() => settle(false, [], undefined, true))')
    expect(src).toMatch(/if \(e\.key !== 'Escape'\) return[\s\S]{0,200}settle\(false, \[\], undefined, true\)/)
  })

  it('autofocuses no button of a prompt that holds none', () => {
    const html = renderToStaticMarkup(
      React.createElement(ConfirmView, { pending: { title: 'T', body: 'B', focusNone: true, resolve: () => {} }, checked: [], onChecked: () => {} })
    )
    expect(html).not.toMatch(/<button[^>]*autofocus/i)
    // React's autoFocus moves the focus to a button or a field only: the box takes it in an effect, out of the panel that
    // opened the prompt, so Escape reaches the app (screen check, final review fix pass)
    const src = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'ConfirmHost.tsx'), 'utf8')
    expect(src).toMatch(/if \(pending\.focusNone === true\) box\.current\?\.focus\(\)/)
  })
})
