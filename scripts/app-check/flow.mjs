#!/usr/bin/env node
// Astera's app at work on a remote, from its first start to its last (remote verification design §5.3): the whole of it on
// one app and one remote, in order, on Windows, macOS and Linux, before every merge. Run by .github/workflows, in a checkout
// with this commit built:
//
//   node scripts/app-check/flow.mjs --on linux|windows|macos --this <folder with the Host package> --logs <folder>
//     [--image release-check-machine] [--only A1,A2]
//
// It looks at three places: the app's screen, the remote's disk and processes, and this computer's disk. `--desk <module>`
// is for playing it at a desk: a module that gives `start` (the app) and `remotes`, where the runners' ways do not fit.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { until } from '../release-check/answers.mjs'
import { has, is } from '../release-check/computer.mjs'
import { quoted } from '../release-check/machine.mjs'
import { runScenarios } from '../release-check/runner.mjs'
import { atWork, finished, letGo, startJob, tasksOf } from '../release-check/person.mjs'
import { startApp } from './app.mjs'
import { furnish } from './remote.mjs'
import { word } from './words.mjs'

const NAME = 'box'

/** The form of Settings › Remote Runtimes filled in and sent, and the key it was offered chosen by the remote's own word. */
async function pair(page, r, name) {
  const field = (n) => ({ css: `.remote-connect-field:nth-of-type(${n}) input` })
  await page.fill(field(1), r.alias)
  await page.fill(field(2), name)
  await page.click({ css: 'label', hasWord: 'settings.remote.connect.fullControl' })
  if (r.remoteCommand) {
    await page.click({ css: 'summary', word: 'settings.remote.connect.advanced' })
    await page.fill({ within: 'details[open]', css: 'input' }, r.remoteCommand)
  }
  await page.click({ within: '.remote-connect', word: 'settings.remote.connect.button' })
  await page.sees(word('settings.remote.connect.hostKey.unknownTitle'), 60_000)
  const key = await r.hostKey()
  has(await page.ev(`[...document.querySelectorAll('.remote-connect-key-fp')].map((e) => e.textContent).join(' ')`), key, 'the fingerprints offered')
  is((await r.ask(['runtime', 'clients'])).clients, [], 'the computers paired before a key was chosen')
  await page.click({ css: '.remote-connect-key', has: key })
  await page.click({ word: 'settings.remote.connect.hostKey.use' })
  await page.sees(word('settings.remote.connect.done.title', { name }), 90_000)
  is((await r.ask(['runtime', 'clients'])).clients.length, 1, 'the computers paired')
}

/** Its project chosen from the card that says it is connected: the one under its own name in the list, where another
 *  remote may have one of the same name at the same path. */
async function openProject(page, r, name) {
  await page.click({ word: 'settings.remote.connect.done.open' })
  await page.click({ css: `.server-head[data-runtime="${(await r.ask(['runtime', 'status'])).runtimeId}"] + li .git-picker-item`, has: 'proj' })
  await page.until(`document.querySelector('.fx-root-btn')?.textContent.includes('proj') && document.querySelector('.server-chip')?.textContent === ${JSON.stringify(name)}`, `the project of ${name} in the explorer`)
}

/** The Jobs of a remote's project, shown. */
async function jobsOf(page, name) {
  await panel(page, 'jobs.rail.open')
  await page.until(`document.querySelector('.sel-trigger')`, 'whose Jobs are shown')
  if (!(await page.ev(`document.querySelector('.sel-trigger').textContent`)).startsWith(name)) {
    await page.click({ css: '.sel-trigger' })
    await page.click({ css: '[role=option]', has: name })
  }
  await page.until(`document.querySelector('.jobs-runtime')?.textContent.includes(${JSON.stringify(name)})`, `the Jobs of ${name}`)
}
/** Waits until the Task called `title` is drawn as `status`. */
const task = (page, title, status, ms = 30_000) =>
  page.until(`[...document.querySelectorAll('.jobs-task--${status} .jobs-task-title')].some((e) => e.textContent === ${JSON.stringify(title)})`, `${title} ${status}`, ms, `[...document.querySelectorAll('.jobs-task')].map((e) => e.className + ' ' + e.innerText.replace(/\\s+/g, ' ')).join(' | ') || 'no Tasks'`)
/** Waits until a Job is drawn as done, with these Tasks: they fold away then, and only its bar names them. */
const jobDone = (page, name, titles, ms = 60_000) =>
  page.until(
    `[...document.querySelectorAll('.jobs-run')].some((e) => e.querySelector('.jobs-objective.done')?.textContent === ${JSON.stringify(name)} && [...e.querySelectorAll('.jobs-seg')].map((s) => s.title).join() === ${JSON.stringify(titles.join())})`,
    `the Job ${name} done`,
    ms,
    `document.querySelector('.jobs-view')?.innerText.replace(/\\s+/g, ' ') ?? 'no Jobs'`
  )
const jobOn = (r, name, tasks) => startJob(r.ask, { name, account: r.account, project: r.project, go: `${r.home}/release-check/go`, tasks })

/** The rows of the terminal a person looks at. */
const ROWS = `[...document.querySelectorAll('.xterm-rows')].filter((e) => e.getBoundingClientRect().width > 0).at(-1)`

/** A command typed at the terminal's prompt on an empty screen, and what the screen shows once it has ended: told by a word
 *  that was never there before, since what an earlier one left can still be read while the new one is on its way. */
let commands = 0
async function typed(page, command) {
  const done = `ended ${Date.now()} ${++commands}`
  await page.click({ css: '.xterm-screen', nth: 'last' })
  await page.write(`clear; ${command}; echo ${done}`)
  await page.key('Enter')
  await page.until(`${ROWS}?.innerText.split('\\n').some((l) => l.trimEnd() === ${JSON.stringify(done)})`, `"${done}" in the terminal`, 20_000, `${ROWS}?.innerText ?? 'no terminal'`)
  return (await page.ev(`${ROWS}.innerText`)).split('\n').map((l) => l.trimEnd())
}

/** A panel of the sidebar, shown. Its button takes it away when it is there, and the button says so before the panel has
 *  drawn anything: an app that starts brings back the one it had. */
async function panel(page, key) {
  if (!(await page.count({ css: '.rail-btn.on', labelWord: key }))) await page.click({ css: '.rail-btn', labelWord: key })
}
async function explorer(page) {
  await panel(page, 'explorer.rail.toggle')
  await page.at({ css: '.fx-root-btn' })
}

/** A file of the open project, in an editor in front. `path`: its folders are opened one by one. */
async function openFile(page, path, { only } = {}) {
  const folders = path.split('/')
  const name = folders.pop()
  await explorer(page)
  for (const folder of folders) {
    // Its name stands alone on the first line; how many files changed in it, on the next
    const row = `[...document.querySelectorAll('.fx-row')].find((e) => e.innerText.split('\\n')[0] === ${JSON.stringify(folder)})`
    await page.until(`!!${row}`, `the folder ${folder}`)
    if ((await page.ev(`${row}.getAttribute('aria-expanded')`)) !== 'true') await page.click({ css: '.fx-row[aria-expanded]', has: folder })
  }
  if (only === 'show') return void (await page.at({ css: '.fx-row', has: name }))
  await page.doubleClick({ css: '.fx-row', has: name })
  await page.until(`document.querySelector('.tab.active .tab-title')?.textContent === ${JSON.stringify(name)} && [...document.querySelectorAll('.cm-content')].some((e) => e.getBoundingClientRect().width > 0)`, `${name} in an editor`)
}

/** A run configuration chosen in the title bar. */
async function pick(page, name) {
  const chosen = `document.querySelector('.rcmenu-pill-name')?.textContent === ${JSON.stringify(name)}`
  // What was put beside the app is found at its next look
  await page.until(`document.querySelector('.rcmenu-pill') && document.querySelector('.rcmenu-pill').textContent !== ${JSON.stringify(word('run.config.none'))}`, 'the run configurations', 40_000)
  if (await page.ev(chosen)) return
  await page.click({ css: '.rcmenu-pill' })
  await page.click({ css: '.rcmenu-name', text: name })
  await page.until(chosen, `${name} chosen`)
}

/** What the strip under the run's console says, once it names this file. */
async function outputs(page, file, ms) {
  const strip = `[...document.querySelectorAll('.run-outputs')].find((e) => e.getBoundingClientRect().width > 0 && e.innerText.includes(${JSON.stringify(file)}))`
  await page.until(`!!${strip}`, `${file} in the outputs`, ms)
  return page.ev(`${strip}.innerText.replace(/\\s+/g, ' ')`)
}

/** Whether the tab in front says it is not saved. */
const UNSAVED = `document.querySelector('.tab.active .tab-dirty') !== null`

/** Everything this computer keeps under the app's profile, by name. */
async function namesHere(app) {
  const names = []
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      names.push(e.name)
      if (e.isDirectory()) walk(join(dir, e.name))
    }
  }
  walk(await app.main.ev(`require('electron').app.getPath('userData')`))
  return names
}

const scenarios = [
  {
    id: 'A1',
    name: 'a computer with no agent pairs with a remote, by the key the person chose',
    run: async (x) => {
      const { page } = x.app
      const r = x.remote
      await page.sees(word('setup.title'), 60_000)
      await page.click({ within: '.cli-missing-row', word: 'settings.remote.connect.button' })
      await page.until(`document.activeElement?.placeholder === 'user@host'`, 'the cursor in the address field')
      await pair(page, r, NAME)
    }
  },
  {
    id: 'A2',
    name: 'a file of the remote’s project is edited and saved there, and nothing of it is kept here',
    run: async (x) => {
      const { page } = x.app
      const r = x.remote
      await openProject(page, r, NAME)
      await openFile(page, 'README.md')
      await page.click({ css: '.cm-content' })
      await page.key('Mod+A')
      await page.write('첫 줄 "하나"\n둘째 줄 $HOME ✓\n')
      await page.until(UNSAVED, 'the mark of an unsaved file')
      is(await r.sh(`cat ${quoted(`${r.project}/README.md`)}`), 'first', 'the file before it was saved')
      await page.key('Mod+S')
      await page.until(`!(${UNSAVED})`, 'the mark of an unsaved file going')
      is(await r.sh(`cat ${quoted(`${r.project}/README.md`)}; echo .`), '첫 줄 "하나"\n둘째 줄 $HOME ✓\n.', 'the file on the remote')
      await page.until(`[...document.querySelectorAll('.fx-row')].some((e) => e.textContent.includes('README.md') && e.textContent.endsWith('M'))`, 'the change in the explorer')
      is((await namesHere(x.app)).filter((n) => /README\.md/.test(n)), [], 'copies of the project on this computer')
    }
  },
  {
    id: 'A3',
    name: 'the remote’s terminal shows what it should, and what it prints does nothing to this computer',
    run: async (x) => {
      const { page, main } = x.app
      const wide = '가나다 漢字 👩‍💻 ✓|'
      const links = [['file:///etc/passwd', 'link-file'], ['javascript:alert(1)', 'link-script'], ['vscode://x', 'link-program'], ['https://example.com/', 'link-web']]
      // Two short ones: a small screen has room for eight lines of a terminal, and what is above them is not drawn. The
      // long line is twice as long as the remote thinks the terminal is wide
      await x.remote.sh(`cat > ~/release-check/show.sh <<'END'
printf '%s\\n' '${wide}'
head -c $(($(tput cols) * 2)) /dev/zero | tr '\\0' x; echo
echo "columns: $(tput cols)"
END
cat > ~/release-check/tricks.sh <<'END'
printf '\\033]52;c;%s\\007' "$(printf stolen | base64)"
printf '\\033]52;c;?\\007\\033]0;stolen\\007'
${links.map(([to, name]) => `printf '\\033]8;;${to}\\033\\\\${name}\\033]8;;\\033\\\\ '`).join('\n')}
echo
END`)
      // The page asks the system for the clipboard itself, past the main process
      await page.ev(`(() => { globalThis.__clip = []; for (const n of ['writeText', 'write', 'readText', 'read']) navigator.clipboard[n] = async () => (globalThis.__clip.push(n), '') })()`)
      await main.handedOut()
      await page.click({ css: '.rail-btn', labelWord: 'terminal.rail.open' })
      await page.until(`${ROWS}?.innerText.includes('$')`, 'a prompt in the terminal', 30_000)
      const sizes = []
      // The sidebar away, and there again: the terminal at two widths
      for (let i = 0; i < 2; i++) {
        const was = await page.ev(`${ROWS}.getBoundingClientRect().width`)
        await page.click({ css: '.rail-btn', labelWord: 'session.rail.toggleSidebar' })
        await page.until(`${ROWS}.getBoundingClientRect().width !== ${was}`, 'another width of the terminal')
        // The remote is told the new size a moment after the window has it
        await new Promise((d) => setTimeout(d, 1_000))
        const rows = await typed(page, 'bash ~/release-check/show.sh')
        is(rows.filter((l) => l.includes('가나다')), [wide], 'the line of wide characters')
        const columns = Number(/^columns: (\d+)$/m.exec(rows.join('\n'))?.[1])
        is(rows.find((l) => /^x+$/.test(l))?.length, columns, 'the width of the terminal here, by what the remote says it is')
        sizes.push(columns)
      }
      if (sizes[1] === sizes[0]) throw new Error(`the terminal kept its width: ${sizes}`)
      has((await typed(page, 'bash ~/release-check/tricks.sh')).join(' '), 'link-web', 'the links')
      is([await page.ev('document.title'), await main.ev(`require('electron').BrowserWindow.getAllWindows()[0].getTitle()`)], ['Astera', 'Astera'], 'the titles')
      is([await page.ev('globalThis.__clip'), await main.handedOut()], [[], []], 'what reached the clipboard and the system from what was printed')
      for (const [, name] of links) await page.click({ css: '.xterm-rows span', text: name }, { hover: 500 })
      // The one that may go out shows that the others were pressed as well
      let out = []
      await page.until('true', 'a moment', 1_000)
      for (let i = 0; i < 30 && out.length === 0; i++) out = (await new Promise((d) => setTimeout(d, 100)), await main.handedOut())
      is(out, ['openExternal https://example.com/'], 'what was handed to the system')
    }
  },
  {
    id: 'A4',
    name: 'the page of the remote’s dev server opens by itself, and follows a saved source without being loaded again',
    run: async (x) => {
      const { page } = x.app
      await furnish(x.remote)
      await pick(page, 'page')
      await page.click({ css: '.run-btn.play' })
      const g = await x.app.guest('127.0.0.1:', 60_000)
      await g.until(`document.querySelector('h1')?.textContent === 'before the change'`, 'the page of the dev server', 60_000)
      is(await g.ev(`[typeof process, typeof require, typeof module, typeof window.api].join()`), 'undefined,undefined,undefined,undefined', 'what the page has of the app')
      await g.ev(`void (window.leftByTheCheck = 'here')`)
      await openFile(page, 'page/src/text.js')
      await page.click({ css: '.cm-content' })
      await page.key('Mod+A')
      await page.write(`export const text = 'after the change ✓'\n`)
      await page.key('Mod+S')
      await g.until(`document.querySelector('h1').textContent === 'after the change ✓'`, 'the change on the page', 30_000)
      is(await g.ev(`window.leftByTheCheck`), 'here', 'what was in the page before the change')
      g.close()
    }
  },
  {
    id: 'A5',
    name: 'a render on the remote is found, described as it is and played; one that is stopped is not called finished',
    run: async (x) => {
      const { page } = x.app
      const r = x.remote
      await pick(page, 'render')
      await page.click({ css: '.run-btn.play' })
      await outputs(page, 'clip.mp4', 60_000)
      const { streams, format } = JSON.parse(await r.sh(`ffprobe -v error -select_streams v -show_entries stream=codec_name,width,height:format=duration -of json ${quoted(`${r.project}/out/clip.mp4`)}`))
      is([streams[0].codec_name, Math.round(Number(format.duration))], ['h264', 6], 'the video, as ffprobe there says')
      // What it is comes a moment after its name: the remote looks into the file first
      await page.sees(`0:06 · ${streams[0].width}×${streams[0].height} · H.264`, 20_000)
      await page.click({ css: '.run-outputs-btn', word: 'workspace.server.menu.open' })
      const video = `[...document.querySelectorAll('.media-viewer video')].find((e) => e.getBoundingClientRect().width > 0)`
      await page.until(`${video}?.readyState >= 3`, 'the video in a tab', 30_000)
      await page.ev(`${video}.play()`)
      await page.until(`${video}.currentTime > 0.5 && ${video}.getVideoPlaybackQuality().totalVideoFrames > 5`, 'the video playing')
      await page.ev(`void (${video}.currentTime = 4)`)
      const at = await page.until(`${video}.currentTime > 4.2 && !${video}.seeking && ${video}.currentTime`, 'the video going on from where it was moved to')
      if (at > 6) throw new Error(`the video is at ${at}`)
      is(await page.ev(`[${video}.videoWidth, ${video}.videoHeight, ${video}.error]`), [640, 360, null], 'the picture')

      await pick(page, 'render slowly')
      await page.click({ css: '.run-btn.play' })
      await until(async () => (Number(await r.sh(`stat -c %s ${quoted(`${r.project}/out/half.mp4`)} 2>/dev/null || stat -f %z ${quoted(`${r.project}/out/half.mp4`)} 2>/dev/null || echo 0`)) > 100_000 ? { value: true } : { seen: 'nothing written' }), { what: 'the slow render at work', ms: 30_000 })
      await page.click({ css: '.run-btn.stop' })
      has(await outputs(page, 'half.mp4', 30_000), word('run.outputs.incomplete'), 'what is said of a render that was stopped')
      is(await r.sh('pgrep -x ffmpeg || true'), '', 'the ffmpeg left on the remote')
    }
  },
  {
    id: 'A6',
    name: 'a download goes on after the network went silent in the middle of it, and the file is the remote’s',
    run: async (x) => {
      const { page, main } = x.app
      const r = x.remote
      const size = 40 * 1024 * 1024
      await r.sh(`cd ${quoted(r.project)} && head -c ${size} /dev/urandom > out/big.bin`)
      const dest = join(x.logs, 'big.bin')
      rmSync(dest, { force: true })
      await main.answerSave(dest)
      r.link.set({ bytesPerSecond: 8 * 1024 * 1024 })
      const before = r.link.carried().down
      try {
        await openFile(page, 'out/big.bin', { only: 'show' })
        await page.click({ css: '.fx-row', has: 'big.bin' }, { button: 'right' })
        await page.click({ word: 'workspace.server.menu.download' })
        const there = () => (existsSync(`${dest}.astera-part`) ? statSync(`${dest}.astera-part`).size : 0)
        await until(async () => (there() > size / 2 ? { value: true } : { seen: `${there()} bytes` }), { what: 'half of the download', ms: 60_000, every: 50 })
        r.link.hush()
        await new Promise((d) => setTimeout(d, 70_000))
        if (existsSync(dest)) throw new Error('the file was called done while nothing came')
        r.link.speak()
        const row = () => page.ev(`document.querySelector('.server-downloads')?.innerText.replace(/\\s+/g, ' ') ?? 'no row'`)
        await until(async () => (existsSync(dest) ? { value: true } : { seen: `${there()} bytes, and the app says: ${await row()}` }), { what: 'the end of the download', ms: 120_000 })
      } finally {
        r.link.speak()
        r.link.set({ bytesPerSecond: Infinity })
      }
      is(createHash('sha256').update(readFileSync(dest)).digest('hex'), (await r.sh(`cd ${quoted(r.project)} && (sha256sum out/big.bin 2>/dev/null || shasum -a 256 out/big.bin)`)).split(' ')[0], 'the bytes')
      is(existsSync(`${dest}.astera-part`), false, 'whether the part file is left')
      const carried = (r.link.carried().down - before) / size
      if (carried > 1.6) throw new Error(`${carried.toFixed(2)} times the file came over the link: it was begun again`)
      rmSync(dest)
    }
  },
  {
    id: 'A7',
    name: 'the network goes silent in the middle of a Job: the app says so, the Job ends there, and all of it is shown when it is back',
    run: async (x) => {
      const { page } = x.app
      const r = x.remote
      const { run } = await jobOn(r, 'silent', [{ held: 'silent' }, {}])
      await atWork(r, r.ask, run, 'silent 1')
      // The terminal A3 left would be shown, whatever the link does: what the button does without one is looked at below.
      // Closed before anything is typed, as the press takes the cursor out of the editor
      while ((await page.count({ css: '.server-shell-tab' })) > 0) await page.click({ css: '.server-shell-tab .bottom-tab-close' })
      await openFile(page, 'README.md')
      await jobsOf(page, NAME)
      await task(page, 'silent 1', 'dispatched')
      await page.click({ css: '.cm-content' })
      await page.key('Mod+A')
      const wrote = '끊긴 동안 쓴 글\n'
      const more = '그 뒤에 쓴 글\n'
      await page.write(wrote)
      const status = `document.querySelector('.server-status')?.parentElement.textContent`
      const tabs = () => page.count({ css: '.bottom-tab' })
      const lost = `document.body.innerText.includes(${JSON.stringify(word('workspace.server.save.lost'))})`
      let lostSaid = false
      try {
        r.link.hush()
        await page.key('Mod+S')
        // Behind the save that is on its way: nothing but another save can take it there
        await page.write(more)
        const at = Date.now()
        // Longer than what finds a silent link (45 s without an answer), and what it said is looked at all the while
        let said = null
        let read = null
        while (Date.now() - at < 80_000) {
          if (!(await page.ev(UNSAVED))) throw new Error(`the file is shown as saved after ${Math.round((Date.now() - at) / 1000)} s with no link`)
          const now = await page.ev(status)
          if (now.includes(word('workspace.server.status.down'))) said ??= Date.now() - at
          else if (said !== null) throw new Error(`the app took the silent link for a good one again: ${now}`)
          const time = /Last read ([\d:]+(?: [AP]M)?)/.exec(now)?.[1]
          if (time && read && time !== read) throw new Error(`with no link the last read moved from ${read} to ${time}`)
          read ??= time ?? null
          lostSaid ||= await page.ev(lost)
          await new Promise((d) => setTimeout(d, 250))
        }
        if (said === null || said > 75_000) throw new Error(`the app did not say within 75 s that the remote is not reached: ${await page.ev(status)}`)
        await page.sees(word('workspace.server.link.lost', { name: NAME }))
        is(lostSaid, true, 'whether it was said that the answer to the save was lost')
        // Pressed from the page, which leaves the cursor where the person has it: the save below is by the key alone
        const before = await tabs()
        await page.ev(`document.querySelector('.rail-btn[aria-label=${JSON.stringify(word('terminal.rail.open'))}]').click()`)
        await page.sees(word('serverTerminal.off.down'))
        is(await tabs(), before, 'the tabs of the bottom panel: no shell of this computer in the place of the remote’s')
        // The remote goes on by itself
        await letGo(r, 'silent')
        await finished(r, r.ask, run, 'silent', 2, r.project)
      } finally {
        r.link.speak()
      }
      await page.until(`${status}.includes(${JSON.stringify(word('workspace.server.status.up'))})`, 'the link back by itself', 60_000)
      await jobDone(page, 'silent', ['silent 1', 'silent 2'])
      // The app said it would look whether the file was saved: it did. The save may have got there or not, and where it did
      // not, that is what is said now
      await page.until(`!(${lost})`, 'the lost save looked for', 30_000)
      // The editor was locked meanwhile, and is where it was left: the key alone saves, with no click before it
      is(await page.ev(UNSAVED), true, 'whether what was typed after the lost save is unsaved')
      await page.key('Mod+S')
      await page.until(`!(${UNSAVED})`, 'the file saved')
      is(await page.count({ css: '[role=dialog], .modal' }), 0, 'the questions asked about the person’s own text')
      is(await page.count({ css: '.toast', has: 'README.md' }), 0, 'what is still said of the file once it is saved')
      is(`${await r.sh(`cat ${quoted(`${r.project}/README.md`)}`)}\n`, wrote + more, 'the file on the remote')
      await page.click({ css: '.rail-btn', labelWord: 'terminal.rail.open' })
      await page.until(`document.querySelector('.server-shell-tab')?.textContent.includes(${JSON.stringify(NAME)})`, 'the remote’s terminal, from the same button', 30_000)
    }
  },
  {
    id: 'A8',
    name: 'the app is closed in the middle of a Job, and finds everything again',
    run: async (x) => {
      const r = x.remote
      const { run } = await jobOn(r, 'closed', [{ held: 'closed' }])
      await atWork(r, r.ask, run, 'closed 1')
      const host = (await r.ask(['host', 'status'])).pid
      const tabs = `[...document.querySelectorAll('.tab .tab-title')].map((e) => e.textContent)`
      has((await x.app.page.ev(tabs)).join(), 'README.md', 'the tabs before')
      await x.app.quit()
      is((await r.ask(['host', 'status'])).pid, host, 'the remote’s Host with the app closed')
      await x.start('app-again')
      const { page } = x.app
      // Nobody has to install an agent here: a remote is paired
      await page.until(`document.querySelector('.rail-btn')`, 'the workbench', 60_000)
      await page.until(`${tabs}.includes('README.md')`, 'the tabs it had')
      await page.until(`[...document.querySelectorAll('.server-status')].length > 0 && document.querySelector('.server-status').parentElement.textContent.includes(${JSON.stringify(word('workspace.server.status.up'))})`, 'the link', 60_000)
      await jobsOf(page, NAME)
      await task(page, 'closed 1', 'dispatched')
      is((await r.ask(['host', 'status'])).pid, host, 'the remote’s Host with the app there again')
      const [{ id }] = await tasksOf(r.ask, run)
      is(await r.sh(`grep -c ' ${id} started ' ~/release-check/agent.log || true`), '1', 'the starts of the agent')
      await letGo(r, 'closed')
      await jobDone(page, 'closed', ['closed 1'])
      await finished(r, r.ask, run, 'closed', 1, r.project)
    }
  },
  {
    id: 'A9',
    only: ['linux'],
    name: 'a second remote, with a project of the same name at the same path, stays apart from the first',
    run: async (x) => {
      const { page } = x.app
      const [one, two] = [x.remote, await x.makers[1]()]
      x.others.push(two)
      is(two.project, one.project, 'the path of the second project')
      await page.click({ css: '.rail-settings' })
      await page.click({ css: '.settings-nav-item', word: 'settings.tab.remote' })
      await pair(page, two, 'other')
      await openProject(page, two, 'other')
      await openFile(page, 'README.md')
      const before = await one.sh(`cat ${quoted(`${one.project}/README.md`)}`)
      await page.click({ css: '.cm-content', nth: 'last' })
      await page.key('Mod+A')
      await page.write('the other’s\n')
      await page.key('Mod+S')
      await page.until(`!(${UNSAVED})`, 'the file saved')
      is([await one.sh(`cat ${quoted(`${one.project}/README.md`)}`), await two.sh(`cat ${quoted(`${two.project}/README.md`)}`)], [before, 'the other’s'], 'the two files')
      const { run } = await jobOn(two, 'apart', [{}])
      await finished(two, two.ask, run, 'apart', 1, two.project)
      await jobsOf(page, 'other')
      await jobDone(page, 'apart', ['apart 1'])
      const shown = async () => page.ev(`[...document.querySelectorAll('.jobs-objective')].map((e) => e.textContent).sort()`)
      is(await shown(), ['apart'], 'the Jobs of the second')
      await jobsOf(page, NAME)
      await jobDone(page, 'closed', ['closed 1'])
      is(await shown(), ['closed', 'silent'], 'the Jobs of the first')
      is((await one.sh(`git -C ${quoted(one.project)} log --all --format=%s`)).includes('apart'), false, 'whether the first has the second’s commit')
    }
  },
  {
    id: 'A10',
    name: 'a project of this computer is opened, edited and run here, and none of it on a remote; and the app ends',
    // The last one everywhere: an app that could not be ended would leave a check that is green
    ends: true,
    run: async (x) => {
      const { page, main } = x.app
      const here = join(mkdtempSync(join(tmpdir(), 'app-check-here-')), 'local-proj')
      mkdirSync(here)
      writeFileSync(join(here, 'notes.md'), 'here\n')
      writeFileSync(join(here, 'package.json'), '{ "name": "local-proj", "private": true, "scripts": { "say": "node say.js" } }\n')
      writeFileSync(join(here, 'say.js'), "console.log('said here'); process.exit(3)\n")
      await main.answerOpen(here)
      await explorer(page)
      await page.click({ css: '.fx-root-btn' })
      await page.click({ css: '.git-picker-item', word: 'explorer.picker.openOther' })
      await page.until(`document.querySelector('.fx-root-btn')?.textContent.includes('local-proj')`, 'the project in the explorer')
      await openFile(page, 'notes.md')
      await page.click({ css: '.cm-content', nth: 'last' })
      await page.key('Mod+A')
      await page.write('이 컴퓨터의 글\n')
      await page.key('Mod+S')
      await page.until(`!(${UNSAVED})`, 'the file saved')
      is(readFileSync(join(here, 'notes.md'), 'utf8'), '이 컴퓨터의 글\n', 'the file on this computer')
      await pick(page, 'say')
      await page.click({ css: '.run-btn.play' })
      await page.until(`[...document.querySelectorAll('.run-tab')].some((e) => e.textContent.includes('say') && e.textContent.includes('exit 3'))`, 'the end of the run', 60_000, `[...document.querySelectorAll('.run-tab')].map((e) => e.textContent).join(' | ')`)
      for (const r of [x.remote, ...x.others]) is(await r.sh(`ls -d ~/*local-proj* ${quoted(r.project)}/notes.md 2>/dev/null || true`), '', `what ${r.alias} has of it`)
    }
  }
]

/** What none of them is about, and all of them are held to: no error that nobody caught, in the window or behind it. */
const unbroken = (s) => ({
  ...s,
  run: async (x) => {
    await s.run(x)
    is([...x.app.errors.splice(0), ...(await x.app.main.broke())], [], 'the errors nobody caught in the app')
    if (s.ends) await x.app.quit()
  }
})

export const scenariosOn = (on) => scenarios.filter((s) => !s.only || s.only.includes(on)).map(unbroken)
export const declared = (on) => scenariosOn(on).map((s) => s.id)

function argsOf(argv) {
  const a = {}
  for (let i = 0; i < argv.length; i += 2) a[argv[i].replace(/^--/, '')] = argv[i + 1]
  return a
}

/** Where the app and the remotes come from on each of the runners. */
const RUNNERS = {
  linux: async () => {
    const { ubuntu } = await import('./remote.mjs')
    return {
      start: (o) => startApp(o),
      remotes: (a) => [
        () => ubuntu({ dir: a.this, image: a.image, alias: 'app-box', port: 2201 }),
        () => ubuntu({ dir: a.this, image: a.image, alias: 'app-other', port: 2202, renders: false })
      ]
    }
  },
  // After windows.mjs, whose command line paired this computer and was unpaired from there: the app starts with neither
  windows: async () => {
    const { wslUbuntu } = await import('./remote.mjs')
    rmSync(join(process.env.APPDATA, 'astera'), { recursive: true, force: true })
    return { start: (o) => startApp(o), remotes: (a) => [() => wslUbuntu({ dir: a.this, alias: 'app-box' })] }
  },
  macos: async () => {
    const { thisMac } = await import('./user.mjs')
    return { start: (o) => startApp(o), remotes: () => [() => thisMac({ alias: 'app-box', port: 2201 })] }
  }
}

/** The app started beside its remote: what every scenario works on, and leaves for the next. */
export async function open(ways, a, logs) {
  const x = { on: a.on, logs, others: [], makers: ways.remotes(a) }
  x.remote = await x.makers[0]()
  x.start = async (name) => (x.app = await ways.start({ logs, name }))
  await x.start('app')
  return x
}

export async function close(x) {
  await x?.app?.quit().catch((e) => console.log(`the app did not end: ${e.message}`))
  for (const r of [x?.remote, ...(x?.others ?? [])]) await r?.close().catch((e) => console.log(e.message))
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const a = argsOf(process.argv.slice(2))
  // It writes ~/.ssh/config, clears Astera's profile and opens the app on the screen
  if (!process.env.CI && !a.desk) {
    console.error('flow.mjs changes this computer (its ssh configuration, its Astera profile): it runs on a CI runner that is thrown away, or at a desk with --desk <module>')
    process.exit(2)
  }
  const logs = resolve(a.logs ?? 'app-check-logs')
  mkdirSync(logs, { recursive: true })
  const ways = a.desk ? await import(pathToFileURL(resolve(a.desk)).href) : await RUNNERS[a.on]()
  const only = a.only?.split(',')
  const played = scenariosOn(a.on).filter((s) => !only || only.includes(s.id))
  const code = await runScenarios({
    title: `The app on a remote (${a.on})`,
    declared: played.map((s) => s.id),
    groups: [
      {
        name: `the app on ${a.on}`,
        open: () => open(ways, a, logs),
        scenarios: played,
        dump: async (x) => {
          await x.app?.evidence('failed')
          for (const r of [x.remote, ...x.others]) {
            const text = await r.logs().catch((e) => e.message)
            writeFileSync(join(logs, `${r.alias}.txt`), text)
            console.log(`--- ${r.alias}\n${text.slice(-6000)}`)
          }
          console.log(`--- the app\n${(await x.app?.page.text().catch((e) => e.message))?.slice(0, 3000)}`)
        },
        close
      }
    ],
    summary: process.env.GITHUB_STEP_SUMMARY
  })
  process.exit(code)
}
