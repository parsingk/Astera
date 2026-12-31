// The phones the proof runs on, each with the same few things to do to it (drive.mjs).
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const APP = 'run.astera.app'
const PIN = '1234'
const SAVED = ['/sdcard/Movies/Astera', '/sdcard/Pictures/Astera']
const run = (file, args, over) => execFileSync(file, args, { encoding: 'utf8', windowsHide: true, maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'pipe'], ...over })
/** Not waited for: the app connects while it starts, and drive.mjs has to answer it. */
const go = (file, args) => {
  const p = spawn(file, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] })
  return new Promise((r) => {
    let out = ''
    p.stdout.on('data', (d) => (out += d))
    p.on('close', () => r(out))
  })
}
const quietly = (what) => {
  try {
    what()
  } catch {
    /* it was not there */
  }
}

/** An Android phone or emulator, by adb. */
export function android({ device, adb: file = 'adb' }) {
  const adb = (...a) => run(file, ['-s', device, ...a])
  const start = (told) => void go(file, ['-s', device, 'shell', 'am', 'start', ...(told ? ['-a', 'android.intent.action.VIEW', '-d', `astera://proof/${told}`] : ['-n']), `${APP}${told ? '' : '/.MainActivity'}`])
  const home = () => void adb('shell', 'input', 'keyevent', 'KEYCODE_HOME')
  /** A cabled phone is a person's: what is on it is theirs, and so are its network and how it looks. */
  const persons = !device.startsWith('emulator-')
  let installed = false
  let secured = false
  const ports = new Set()
  /** Files in the folders the app saves to, one still being written among them. */
  const kept = () => adb('shell', `find ${SAVED.join(' ')} -type f 2>/dev/null; true`).split(/\r?\n/).filter(Boolean)
  let before = []
  const saved = () => kept().filter((f) => !before.includes(f))
  const asked = async () => {
    for (let i = 0; i < 60 && !/mCurrentFocus=.*(BiometricPrompt|ConfirmDeviceCredential|ConfirmLock)/.test(adb('shell', 'dumpsys', 'window')); i++) await sleep(250)
    await sleep(700)
  }
  return {
    os: 'android',
    install(app) {
      // With the computers it is paired with, whose keys nothing brings back
      if (persons && adb('shell', 'pm', 'list', 'packages', APP).split(/\s+/).includes(`package:${APP}`)) throw new Error(`${APP} is on this phone already: remove it there first`)
      before = kept()
      installed = true
      quietly(() => adb('uninstall', APP))
      adb('install', app)
      // As its first person reads it; before Android 13 an app has no language of its own
      quietly(() => adb('shell', 'cmd', 'locale', 'set-app-locales', APP, '--user', '0', '--locales', 'ko-KR'))
      adb('logcat', '-c')
    },
    /** The cable's way to this computer. */
    reach(port) {
      ports.add(port)
      adb('reverse', `tcp:${port}`, `tcp:${port}`)
    },
    /** `told` is given to the app with its first start. */
    start,
    stop: () => void adb('shell', 'am', 'force-stop', APP),
    home,
    /** What a connection left open would hold on to. */
    held: () => ({ n: adb('shell', `ps -T -p $(pidof ${APP}) -o CMD`).split('\n').filter((l) => l.includes('astera-link')).length, of: 'threads' }),
    saved: () => saved().map((f) => adb('shell', 'sha256sum', `'${f}'`).slice(0, 64)),
    network: !persons
      ? async (on) => {
          for (const what of ['wifi', 'data']) adb('shell', 'svc', what, on ? 'enable' : 'disable')
          // The system takes seconds over it, and more on the way off than on
          const there = () => !/Active default network: none/.test(adb('shell', 'dumpsys', 'connectivity'))
          for (let i = 0; i < 40 && there() !== on; i++) await sleep(250)
          return there() === on
        }
      : undefined,
    // A PIN of its own. The system draws where it is asked for, and that is there once it has the keys
    secure: !persons
      ? (on) => {
          secured = on
          adb('shell', 'locksettings', ...(on ? ['set-pin', PIN] : ['clear', '--old', PIN]))
          return true
        }
      : undefined,
    async enter() {
      await asked()
      adb('shell', 'input', 'text', PIN)
      adb('shell', 'input', 'keyevent', 'KEYCODE_ENTER')
    },
    async giveUp() {
      await asked()
      adb('shell', 'input', 'keyevent', 'KEYCODE_BACK')
    },
    look: !persons
      ? async ({ dark, large }) => {
          // A person sets it in the settings, and comes back to the app: it asks for the size of the text then
          home()
          adb('shell', 'settings', 'put', 'system', 'font_scale', large ? '2.0' : '1.0')
          adb('shell', 'cmd', 'uimode', 'night', dark ? 'yes' : 'no')
          await sleep(2000)
          start()
          await sleep(2000)
        }
      : undefined,
    shot: (to) => writeFileSync(to, run(file, ['-s', device, 'exec-out', 'screencap', '-p'], { encoding: 'buffer' })),
    said: () => adb('logcat', '-d', '-t', '400').split('\n').filter((l) => /ReactNativeJS|AndroidRuntime|FATAL|astera/i.test(l)).slice(-40).join('\n'),
    leave() {
      if (installed) {
        quietly(() => adb('uninstall', APP))
        // What an app saved outlives it
        for (const f of saved()) quietly(() => adb('shell', 'rm', `'${f}'`))
        if (before.length === 0) adb('shell', `rmdir ${SAVED.join(' ')} 2>/dev/null; true`)
      }
      if (secured) quietly(() => adb('shell', 'locksettings', 'clear', '--old', PIN))
      for (const port of ports) quietly(() => adb('reverse', '--remove', `tcp:${port}`))
    }
  }
}

/** An iPhone's simulator, by Xcode's simctl. 127.0.0.1 is this Mac there too. */
export function iphone({ device }) {
  const sim = (...a) => run('xcrun', ['simctl', ...a])
  let pid = ''
  const library = join(homedir(), 'Library', 'Developer', 'CoreSimulator', 'Devices', device, 'data', 'Media', 'DCIM')
  const kept = () => (existsSync(library) ? readdirSync(library, { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && !f.name.startsWith('.')).map((f) => join(f.parentPath, f.name)) : [])
  let before = []
  return {
    os: 'ios',
    install(app) {
      before = kept()
      quietly(() => sim('uninstall', device, APP))
      sim('install', device, app)
      // Nobody is there to answer when it asks
      sim('privacy', device, 'grant', 'photos-add', APP)
    },
    saved: () => kept().filter((f) => !before.includes(f)).map((f) => createHash('sha256').update(readFileSync(f)).digest('hex')),
    reach() {},
    // An address would have the system ask whether to open the app
    start: (told) => void go('xcrun', ['simctl', 'launch', device, APP, ...(told ? ['-proof', told] : [])]).then((said) => (pid = /: (\d+)/.exec(said)?.[1] ?? pid)),
    stop: () => void sim('terminate', device, APP),
    home: () => void sim('launch', device, 'com.apple.Preferences'),
    held: () => ({ n: run('lsof', ['-nP', '-a', '-p', pid, '-i', 'TCP']).split('\n').filter((l) => l.includes('TCP')).length, of: 'connections' }),
    network: undefined,
    async look({ dark, large }) {
      sim('ui', device, 'appearance', dark ? 'dark' : 'light')
      sim('ui', device, 'content_size', large ? 'accessibility-large' : 'large')
      await sleep(1000)
    },
    shot: (to) => void sim('io', device, 'screenshot', to),
    said: () => sim('spawn', device, 'log', 'show', '--last', '2m', '--style', 'compact', '--predicate', 'process == "Astera"').split('\n').filter((l) => /error|fault|javascript|exception|Fatal/i.test(l)).slice(-40).join('\n'),
    leave: () => quietly(() => sim('uninstall', device, APP))
  }
}
