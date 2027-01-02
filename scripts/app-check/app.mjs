// Astera's app as a person uses it, for the app check (remote verification design §5.1): started from this commit's build,
// read by what is on its screen, and driven with real mouse and key events through its own debugging port. What belongs to
// the system and has no page (the save dialog, the folder picker, what is handed to another program) is answered and
// written down in the main process, through its inspector: the product knows nothing of the check.
import { spawn } from 'node:child_process'
import { createWriteStream, mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import net from 'node:net'
import { join } from 'node:path'
import { until } from '../release-check/answers.mjs'
import { connect } from './cdp.mjs'
import { word } from './words.mjs'

const mac = process.platform === 'darwin'
const MOD = mac ? 4 : 2 // Cmd there, Ctrl elsewhere
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

/** So many ports that nobody listens at, no two the same: each is held until all are known, or the system may give one again. */
export async function freePorts(n, create = net.createServer) {
  const held = []
  try {
    for (let i = 0; i < n; i++) {
      const s = create()
      await new Promise((resolve, reject) => {
        s.once('error', reject)
        s.listen(0, '127.0.0.1', resolve)
      })
      held.push(s)
    }
    return held.map((s) => s.address().port)
  } finally {
    await Promise.all(held.map((s) => new Promise((r) => s.close(r))))
  }
}

/** Runs in the page: the elements a `how` names that a person can see. `word` has been made `text` before. A label may have
 *  its keys behind it: `File explorer (Ctrl+Shift+E)`. */
const PICK = `((how) => {
  const seen = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden' }
  const said = (e) => e.textContent.replace(/\\s+/g, ' ').trim()
  const from = how.within ? [...document.querySelectorAll(how.within)].filter(seen) : [document]
  const all = from.flatMap((r) => [...r.querySelectorAll(how.css ?? 'button, a, summary, label, [role=button], [role=tab], [role=menuitem], [role=menuitemradio], [role=option], [role=treeitem]')])
  return all.filter((e) => seen(e)
    && (how.text === undefined || said(e) === how.text)
    && (how.has === undefined || said(e).includes(how.has))
    && (how.label === undefined || [e.getAttribute('aria-label'), e.title].some((l) => l === how.label || (l ?? '').startsWith(how.label + ' ('))))
})`

const spelled = (how) => {
  const { word: key, params, hasWord, labelWord, ...rest } = how
  return {
    ...rest,
    ...(key !== undefined ? { text: word(key, params) } : {}),
    ...(hasWord !== undefined ? { has: word(hasWord, params) } : {}),
    ...(labelWord !== undefined ? { label: word(labelWord, params) } : {})
  }
}

/** A page or a web view: what it says, and what a hand does to it. */
function hands(c, name) {
  const p = {
    ev: (js) => c.ev(js),
    /** Everything a person can read on it, on one line. */
    text: async () => (await c.ev(`document.body.innerText`)).replace(/\s+/g, ' '),
    /** Waits until an expression is true (or has a value), and says what was there instead. */
    until: (js, what, ms = 20_000, seen = `document.body.innerText.replace(/\\s+/g, ' ').slice(0, 1500)`) =>
      until(
        async () => {
          // An element of the page cannot come out of it
          const v = await c.ev(`((v) => (v instanceof Node ? true : v))(${js})`)
          return v ? { value: v } : { seen: `${name}: ${await c.ev(seen)}` }
        },
        { what, ms, every: 100 }
      ),
    count: (how) => c.ev(`${PICK}(${JSON.stringify(spelled(how))}).length`),
    /** Whether a person reads this now. */
    reads: async (text) => (await p.text()).includes(text),
    async sees(text, ms) {
      return p.until(`document.body.innerText.replace(/\\s+/g, ' ').includes(${JSON.stringify(text)})`, `"${text}" on the screen`, ms)
    },
    /** The middle of the one element `how` names, once it stands still, is not greyed out and nothing lies over it. */
    async at(how, ms = 20_000) {
      const h = spelled(how)
      let last = ''
      return until(
        async () => {
          const r = await c.ev(`(() => {
            const all = ${PICK}(${JSON.stringify(h)})
            const e = all[${h.nth === 'last' ? 'all.length - 1' : Number(h.nth ?? 0)}]
            if (!e) return { no: 'it is not on the screen: ' + ${PICK}(${JSON.stringify({ ...h, text: undefined, has: undefined, label: undefined })}).slice(0, 60).map((x) => x.textContent.replace(/\\s+/g, ' ').trim().slice(0, 30) || x.getAttribute('aria-label') || x.title).join(' | ') }
            e.scrollIntoView({ block: 'nearest', inline: 'nearest' })
            if (e.disabled || e.getAttribute('aria-disabled') === 'true') return { no: 'it is greyed out' }
            const b = e.getBoundingClientRect()
            const x = b.x + b.width / 2, y = b.y + b.height / 2
            const top = document.elementFromPoint(x, y)
            if (!top || !(e === top || e.contains(top) || top.contains(e))) return { no: 'something lies over it: ' + (top ? top.className || top.tagName : 'nothing there') }
            return { x, y }
          })()`)
          if (r.no) return { seen: r.no }
          const here = `${r.x},${r.y}`
          if (here !== last) return (last = here), { seen: 'it is moving' }
          return { value: r }
        },
        { what: `${name}: ${JSON.stringify(h)}`, ms, every: 80 }
      )
    },
    /** `hover`: how long the pointer rests on it first, for what is a link only once it was pointed at. */
    async click(how, { times = 1, button = 'left', hover = 0, ms } = {}) {
      const { x, y } = await p.at(how, ms)
      await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x - 1, y })
      await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
      if (hover) await wait(hover)
      for (let n = 1; n <= times; n++) {
        await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, clickCount: n })
        await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, clickCount: n })
      }
    },
    doubleClick: (how, o) => p.click(how, { ...o, times: 2 }),
    /** A key, with `Mod+` for Cmd on macOS and Ctrl elsewhere, and `Shift+`. */
    async key(chord) {
      const parts = chord.split('+')
      const key = parts.pop()
      const modifiers = (parts.includes('Mod') ? MOD : 0) | (parts.includes('Ctrl') ? 2 : 0) | (parts.includes('Shift') ? 8 : 0)
      const named = { Enter: 13, Escape: 27, Tab: 9, Backspace: 8, Delete: 46, End: 35, Home: 36, ArrowDown: 40, ArrowUp: 38, ArrowLeft: 37, ArrowRight: 39 }
      const one = key.length === 1
      const base = { key: one ? key.toLowerCase() : key, code: one ? `Key${key.toUpperCase()}` : key, windowsVirtualKeyCode: named[key] ?? key.toUpperCase().charCodeAt(0), modifiers }
      // macOS edits text by commands and not by the keys themselves
      const commands = mac && modifiers === MOD ? { a: ['selectAll'], z: ['undo'] }[base.key] : undefined
      await c.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base, ...(commands ? { commands } : {}) })
      if (key === 'Enter') await c.send('Input.dispatchKeyEvent', { type: 'char', ...base, text: '\r' })
      await c.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base })
    },
    /** Text as a keyboard or an input method gives it, wherever the cursor is. */
    write: (text) => c.send('Input.insertText', { text }),
    /** A field with this text in place of what it had. */
    async fill(how, text) {
      await p.click(how)
      await p.key('Mod+A')
      await p.write(text)
    },
    async shot(file) {
      const r = await c.send('Page.captureScreenshot', { format: 'png' })
      writeFileSync(file, Buffer.from(r.data, 'base64'))
    }
  }
  return p
}

/** What the main process does where a person would meet the system: a save dialog answered with `save`, a folder picker
 *  with `open`, and everything handed to the system, its clipboard too, written down and handed on to nobody. An error
 *  nobody caught there would hold the whole app behind a box of Electron's own: it is written down too. */
const INSTALL = `(() => {
  const { clipboard, dialog, shell } = require('electron')
  const s = (globalThis.__asteraCheck ??= { save: null, open: null, out: [], broke: [] })
  if (s.installed) return
  s.installed = true
  dialog.showSaveDialog = async () => { const filePath = s.save; s.save = null; return filePath ? { canceled: false, filePath } : { canceled: true, filePath: '' } }
  dialog.showOpenDialog = async () => { const at = s.open; s.open = null; return at ? { canceled: false, filePaths: [at] } : { canceled: true, filePaths: [] } }
  dialog.showErrorBox = (title, text) => void s.broke.push(title + ': ' + text)
  for (const name of ['openExternal', 'openPath', 'showItemInFolder']) shell[name] = async (what) => (s.out.push(name + ' ' + what), '')
  for (const name of ['writeText', 'write', 'writeHTML', 'readText']) clipboard[name] = (what) => (s.out.push('clipboard ' + name), '')
})()`

/** The app behind these ports. `gone` tells whether its process has ended. */
export async function attach({ port, inspectPort, pid, gone = () => null, logs, ms = 60_000 }) {
  const targets = () => fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json(), () => [])
  const target = await until(
    async () => {
      const ended = gone()
      if (ended) throw new Error(`the app has ended: ${JSON.stringify(ended)}`)
      const list = await targets()
      const t = list.find((x) => x.type === 'page' && /\/out\/renderer\/index\.html/.test(x.url))
      return t ? { value: t } : { seen: list.map((x) => `${x.type} ${x.url.slice(0, 80)}`) }
    },
    { what: 'the app’s window', ms }
  )
  const c = await connect(target.webSocketDebuggerUrl)
  const errors = []
  await c.send('Runtime.enable')
  c.on('Runtime.exceptionThrown', (e) => errors.push(e.exceptionDetails.exception?.description ?? e.exceptionDetails.text))

  // Connected only while something is asked: an app does not end while an inspector is attached to it
  const inMain = async (js) => {
    const list = await fetch(`http://127.0.0.1:${inspectPort}/json`).then((r) => r.json())
    const m = await connect(list[0].webSocketDebuggerUrl)
    try {
      return await m.ev(js, { includeCommandLineAPI: true })
    } finally {
      m.close()
    }
  }
  await inMain(INSTALL)

  const app = {
    page: hands(c, 'the app'),
    pid,
    errors,
    main: {
      ev: inMain,
      answerSave: (file) => inMain(`void (globalThis.__asteraCheck.save = ${JSON.stringify(file)})`),
      answerOpen: (folder) => inMain(`void (globalThis.__asteraCheck.open = ${JSON.stringify(folder)})`),
      /** What was handed to the system since the last look. */
      handedOut: () => inMain(`globalThis.__asteraCheck.out.splice(0)`),
      /** The errors nobody caught in the main process since the last look. */
      broke: () => inMain(`globalThis.__asteraCheck.broke.splice(0)`)
    },
    /** The page of a web view whose address holds this. */
    async guest(part, ms = 30_000) {
      const t = await until(
        async () => {
          const list = (await targets()).filter((x) => x.type === 'webview')
          const one = list.find((x) => x.url.includes(part))
          return one ? { value: one } : { seen: list.map((x) => x.url) }
        },
        { what: `a page at ${part}`, ms }
      )
      const g = await connect(t.webSocketDebuggerUrl)
      return { ...hands(g, `the page at ${part}`), url: t.url, close: () => g.close() }
    },
    /** Ended as a person ends it, by its own way out. */
    async quit() {
      if (gone()) return
      // After this connection is gone, for the same reason; and with it goes the `require` it was given
      await inMain(`((app) => void setTimeout(() => app.quit(), 300))(require('electron').app)`)
      await until(async () => (gone() ? { value: true } : { seen: 'it runs' }), { what: 'the app’s end', ms: 30_000 })
    },
    async evidence(name) {
      if (!logs) return
      mkdirSync(logs, { recursive: true })
      await app.page.shot(join(logs, `${name}.png`)).catch(() => {})
      writeFileSync(join(logs, `${name}.txt`), `${await app.page.text().catch((e) => e.message)}\n\nerrors of the page:\n${errors.join('\n')}\n`)
    }
  }
  return app
}

/** Starts the app of this checkout. Linux has no set up sandbox helper on a runner, as the workspace's e2e notes. */
export async function startApp({ logs, env = process.env, name = 'app' }) {
  const electron = createRequire(join(process.cwd(), 'package.json'))('electron')
  const [port, inspectPort] = await freePorts(2)
  mkdirSync(logs, { recursive: true })
  const log = createWriteStream(join(logs, `${name}.log`), { flags: 'a' })
  const child = spawn(electron, [`--inspect=127.0.0.1:${inspectPort}`, '.', `--remote-debugging-port=${port}`, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  child.stdout.pipe(log, { end: false })
  child.stderr.pipe(log, { end: false })
  let ended = null
  child.on('exit', (code, signal) => (ended = { code, signal }))
  child.on('error', (e) => (ended = { error: e.message }))
  try {
    return await attach({ port, inspectPort, pid: child.pid, gone: () => ended, logs })
  } catch (e) {
    child.kill()
    throw e
  }
}
export { wait }
