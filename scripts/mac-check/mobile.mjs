#!/usr/bin/env node
// The iPhone app on a person's own Mac (scripts/mac-check/ci.md, in Korean): builds it for the simulator, holds its native
// half to what the client counts on (apps/mobile/proof) and leaves a picture of each screen.
//
//   node scripts/mac-check/mobile.mjs
//   node scripts/mac-check/mobile.mjs --store     the same on the largest iPhone, whose pictures the App Store takes
//
// It works in the checkout it is in, and there only in what git ignores: node_modules where there is none yet, apps/mobile/ios,
// and out/iphone with the logs and the pictures. Beyond that: a simulator of its own, removed at the end, a temporary folder,
// and the caches of npm, CocoaPods and Xcode. Nothing is signed with anybody's account and nothing is sent anywhere.
import { spawn, spawnSync } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanEnv, older } from './ci.mjs'

/** What Expo SDK 58 asks for, and the oldest iPhone the app is for (apps/mobile/modules/astera-link/ios/AsteraLink.podspec). */
const XCODE = '26.4'
const IOS = '16.4'

const whole = (version) => [...version.split('.'), '0', '0'].slice(0, 3).join('.')
export const isOlder = (a, b) => older(whole(a), whole(b))

/** The simulator to make, of `simctl list -j runtimes`: the newest iOS, and the newest iPhone with a plain number, or the newest
 *  Pro Max where it is `large`. */
export function simulatorOf(runtimes, large = false) {
  const fit = runtimes
    .filter((r) => r.platform === 'iOS' && r.isAvailable && !isOlder(r.version, IOS))
    .map((r) => ({ ...r, phones: (r.supportedDeviceTypes ?? []).filter((d) => d.productFamily === 'iPhone') }))
    .filter((r) => r.phones.length > 0)
    .sort((a, b) => (isOlder(a.version, b.version) ? 1 : -1))[0]
  if (!fit) return null
  const number = (d) => (large ? /^iPhone (\d+) Pro Max$/ : /^iPhone (\d+)$/).exec(d.name)?.[1]
  const plain = fit.phones.filter(number).sort((a, b) => number(b) - number(a))
  const phone = plain[0] ?? (large ? null : fit.phones[0])
  if (!phone) return null
  return { runtime: fit.identifier, type: phone.identifier, says: `${phone.name}, iOS ${fit.version}` }
}

/** The one this makes, which is nobody's name for a phone of their own. */
const SIMULATOR = 'Astera check'
/** Those a run left that could not end by itself, of `simctl list -j devices`. */
export const leftOf = (devices) => Object.values(devices).flat().filter((d) => d.name === SIMULATOR).map((d) => d.udid)

/** What to show of a step that failed: its errors where it names any, else its end. */
export function faultsIn(log, home) {
  const lines = log.split('\n').filter((l) => l.trim() !== '').map((l) => l.replaceAll(home, '~'))
  const faults = lines.filter((l) => /\berror:|^\[!\]|\*\* .+ FAILED \*\*|npm error/.test(l))
  return (faults.length > 0 ? faults : lines).slice(-20)
}

function refuse(why) {
  console.error(`mobile.mjs: ${why}`)
  process.exit(2)
}
/** A command's output, or null when it failed. */
export function ask(command, args) {
  const r = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 1 << 26 })
  return r.status === 0 ? r.stdout.trim() : null
}
/** All a command says, on either of its outputs: xcodebuild writes its help as an error. */
export function said(command, args) {
  const r = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 1 << 26 })
  return `${r.stdout ?? ''}${r.stderr ?? ''}`
}

/** The Xcode of this Mac, or why the app cannot be built here. */
export function toolsHere() {
  if (process.platform !== 'darwin') return { why: `이 명령은 macOS 전용입니다 (이 컴퓨터: ${process.platform}). 아무것도 하지 않았습니다.` }
  if (isOlder(process.versions.node, '22.13.0')) return { why: `Node 22.13 이상이 필요합니다 (지금 ${process.versions.node}). 24를 권합니다.` }
  const xcode = /Xcode (\S+)/.exec(ask('xcodebuild', ['-version']) ?? '')?.[1]
  if (!xcode) return { why: 'Xcode가 없습니다. App Store에서 설치한 뒤 실행하세요: sudo xcode-select -s /Applications/Xcode.app' }
  if (isOlder(xcode, XCODE)) return { why: `Xcode ${XCODE} 이상이 필요합니다 (지금 ${xcode}).` }
  if (ask('pod', ['--version']) === null) return { why: 'CocoaPods가 없습니다: brew install cocoapods' }
  return { xcode }
}

/** Each step of a run: one line of the result, with a log of its own. False where it failed. `hide`: what of a log is shown. */
export function createSteps({ logs, env, cwd: here, hide = (line) => line }) {
  let n = 0
  return async (name, work) => {
    const log = join(logs, `${String(++n).padStart(2, '0')}-${name}.log`)
    const run = (command, args, { cwd = here, more = {}, says = false } = {}) =>
      new Promise((resolve, reject) => {
        const to = openSync(log, 'a')
        const child = spawn(command, args, { cwd, env: { ...env, ...more }, stdio: ['ignore', says ? 'inherit' : to, to] })
        child.on('error', reject)
        child.on('exit', (code, signal) => (code === 0 ? resolve() : reject(new Error(`${command}: ${signal ?? `exit ${code}`}`))))
        child.on('close', () => closeSync(to))
      })
    const began = Date.now()
    const took = () => `${Math.round((Date.now() - began) / 1000)}초`
    try {
      await work(run)
      console.log(`PASS  ${name.padEnd(12)} ${took()}`)
      return true
    } catch (e) {
      const said = existsSync(log) ? faultsIn(readFileSync(log, 'utf8'), homedir()) : []
      console.log(`FAIL  ${name.padEnd(12)} ${took()}\n${[e.message, ...said, log.replace(homedir(), '~')].map((l) => `      ${hide(l)}`).join('\n')}`)
      return false
    }
  }
}
/** Installed once, and again when its lock file has changed. Nothing here needs what the packages build for themselves. */
export const install = (run, cwd) => {
  const [lock, made] = [join(cwd, 'package-lock.json'), join(cwd, 'node_modules', '.package-lock.json')]
  if (existsSync(made) && statSync(made).mtimeMs >= statSync(lock).mtimeMs) return
  // Windows starts a command file only by its shell
  return process.platform === 'win32' ? run('cmd.exe', ['/d', '/c', 'npm', 'ci', '--ignore-scripts'], { cwd }) : run('npm', ['ci', '--ignore-scripts'], { cwd })
}

async function main(store) {
  const { why, xcode } = toolsHere()
  if (why) refuse(why)
  const simulator = simulatorOf(JSON.parse(ask('xcrun', ['simctl', 'list', '-j', 'runtimes']) ?? '{"runtimes":[]}').runtimes, store)
  if (!simulator) refuse(`${store ? 'Pro Max' : 'iPhone'} 시뮬레이터가 없습니다: xcodebuild -downloadPlatform iOS`)

  const root = realpathSync(join(dirname(fileURLToPath(import.meta.url)), '../..'))
  const app = join(root, 'apps', 'mobile')
  const [logs, pictures] = ['logs', 'pictures'].map((d) => join(root, 'out', 'iphone', d))
  for (const d of [logs, pictures]) rmSync(d, { recursive: true, force: true })
  for (const d of [logs, pictures]) mkdirSync(d, { recursive: true })
  console.log(`Xcode ${xcode}, ${simulator.says}, Node ${process.versions.node}\n기록 ${logs.replace(homedir(), '~')}\n`)
  spawn('caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' }).unref() // awake until this ends

  // CocoaPods reads its files as UTF-8 only where the shell says so
  const env = { ...cleanEnv(process.env), LANG: 'en_US.UTF-8', EXPO_NO_TELEMETRY: '1' }
  const step = createSteps({ logs, env, cwd: app })

  let device = null
  let told = null
  const remove = (udid) => ['shutdown', 'delete'].forEach((what) => ask('xcrun', ['simctl', what, udid]))
  const leave = () => {
    // The project in ios/ is a person's to build from after this, and that is the app then
    if (told) rmSync(told, { force: true })
    if (device) remove(device)
  }
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'])
    process.on(signal, () => {
      leave()
      process.exit(130)
    })
  const check = async () => {
    if (!(await step('packages', async (run) => {
      // One that is there is the person's own, with its Electron: it does as it is
      if (!existsSync(join(root, 'node_modules'))) await install(run, root)
      await install(run, app)
    }))) return false
    if (!(await step('project', (run) => run('npx', ['expo', 'prebuild', '--platform', 'ios', '--clean', '--no-install'], { more: { CI: '1' } })))) return false
    // What Xcode's own shell is told: it takes nothing of this one's
    told = join(app, 'ios', '.xcode.env.local')
    writeFileSync(told, `export NODE_BINARY=${JSON.stringify(process.execPath)}\nexport EXPO_PUBLIC_PROOF=1\nexport EXPO_NO_TELEMETRY=1\n`)
    if (!(await step('pods', (run) => run('pod', ['install'], { cwd: join(app, 'ios') })))) return false
    if (!(await step('simulator', async (run) => {
      leftOf(JSON.parse(ask('xcrun', ['simctl', 'list', '-j', 'devices']) ?? '{"devices":{}}').devices).forEach(remove)
      device = ask('xcrun', ['simctl', 'create', SIMULATOR, simulator.type, simulator.runtime])
      if (!device) throw new Error('simctl made none')
      const boot = () => run('xcrun', ['simctl', 'bootstatus', device, '-b'])
      await boot()
      // In Korean, the system's own questions too, which it reads as it starts
      await run('xcrun', ['simctl', 'spawn', device, 'defaults', 'write', '-g', 'AppleLanguages', '-array', 'ko-KR'])
      await run('xcrun', ['simctl', 'spawn', device, 'defaults', 'write', '-g', 'AppleLocale', 'ko_KR'])
      await run('xcrun', ['simctl', 'shutdown', device])
      await boot()
    }))) return false
    const built = join(app, 'ios', 'build')
    // Signed as Xcode signs for a simulator, with no account: an app that is not signed at all gets no Keychain
    if (!(await step('build', (run) => run('xcodebuild', ['-workspace', 'ios/Astera.xcworkspace', '-scheme', 'Astera', '-configuration', 'Release', '-destination', `id=${device}`, '-derivedDataPath', built, 'build'])))) return false
    console.log('')
    return step('proof', (run) => run(process.execPath, ['proof/drive.mjs', '--app', join(built, 'Build', 'Products', 'Release-iphonesimulator', 'Astera.app'), '--device', device, '--shots', pictures], { says: true }))
  }
  let good = false
  try {
    good = await check()
  } finally {
    leave()
  }
  console.log(`\n${good ? '통과했습니다' : '실패했습니다'}. 화면 사진: ${pictures.replace(homedir(), '~')}`)
  process.exit(good ? 0 : 1)
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) await main(process.argv.includes('--store'))
