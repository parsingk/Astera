#!/usr/bin/env node
// The iPhone app as App Store Connect takes it, on the person's own Mac (docs/mobile-release.md, in Korean): an archive of the
// commit this checkout is at, signed by Xcode with the account the person is signed in with there.
//
//   node scripts/mobile-release/iphone.mjs --team <Team ID>            leaves the archive
//   node scripts/mobile-release/iphone.mjs --team <Team ID> --upload   and sends it to App Store Connect
//
// It writes only what git ignores: node_modules where there is none yet, apps/mobile/ios, and out/mobile-release. Xcode itself
// makes the app's identifier and certificates in that account where there are none.
import { spawn } from 'node:child_process'
import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanEnv } from '../mac-check/ci.mjs'
import { ask, createSteps, install, said, toolsHere } from '../mac-check/mobile.mjs'
import { exportOptions, nameOf, refusal, teamOf, unknownIn, without } from './release.mjs'

const root = realpathSync(join(dirname(fileURLToPath(import.meta.url)), '../..'))
const app = join(root, 'apps', 'mobile')

function refuse(why) {
  console.error(`iphone.mjs: ${why}`)
  process.exit(2)
}

async function main(args) {
  const { why, xcode } = toolsHere()
  if (why) refuse(why)
  const team = teamOf(args)
  if (!team) refuse('팀 ID를 적어 주세요: --team 뒤에 영문 대문자와 숫자 10자리 (developer.apple.com › Membership details)')
  const upload = args.includes('--upload')
  const changed = refusal(ask('git', ['-C', root, 'status', '--porcelain']))
  if (changed) refuse(changed)
  const options = exportOptions(team)
  // Before the long part: Apple has renamed these before
  const unknown = unknownIn(said('xcodebuild', ['-help']), options.keys)
  if (unknown.length > 0) refuse(`이 Xcode(${xcode})가 모르는 이름이 있습니다: ${unknown.join(', ')}. xcodebuild -help를 보고 release.mjs를 고쳐야 합니다.`)

  const commit = ask('git', ['-C', root, 'rev-parse', 'HEAD'])
  const out = join(root, 'out', 'mobile-release')
  const logs = join(out, 'logs-iphone')
  rmSync(logs, { recursive: true, force: true })
  mkdirSync(logs, { recursive: true })
  console.log(`커밋 ${commit.slice(0, 9)}: ${ask('git', ['-C', root, 'log', '-1', '--format=%s'])}\nXcode ${xcode}, 팀 ${without(team, team)}\n기록 ${logs.replace(homedir(), '~')}\n`)
  spawn('caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' }).unref() // awake until this ends

  // CocoaPods reads its files as UTF-8 only where the shell says so. Never the app that proves its native half (apps/mobile/proof)
  const { EXPO_PUBLIC_PROOF: _, ...env } = cleanEnv(process.env)
  const step = createSteps({ logs, env: { ...env, LANG: 'en_US.UTF-8', EXPO_NO_TELEMETRY: '1' }, cwd: app, hide: (line) => without(line, team) })
  let archive = null
  const good =
    (await step('packages', (run) => install(run, app))) &&
    (await step('project', async (run) => {
      await run('npx', ['expo', 'prebuild', '--platform', 'ios', '--clean', '--no-install'], { more: { CI: '1' } })
      writeFileSync(join(app, 'ios', '.xcode.env.local'), `export NODE_BINARY=${JSON.stringify(process.execPath)}\nexport EXPO_NO_TELEMETRY=1\n`)
    })) &&
    (await step('pods', (run) => run('pod', ['install'], { cwd: join(app, 'ios') }))) &&
    (await step('archive', async (run) => {
      const [version, build] = ['CFBundleShortVersionString', 'CFBundleVersion'].map((k) => ask('plutil', ['-extract', k, 'raw', join(app, 'ios', 'Astera', 'Info.plist')]))
      const at = join(out, nameOf({ version, build, commit }, 'xcarchive'))
      rmSync(at, { recursive: true, force: true })
      await run('xcodebuild', ['-workspace', 'ios/Astera.xcworkspace', '-scheme', 'Astera', '-configuration', 'Release', '-destination', 'generic/platform=iOS', '-archivePath', at, '-allowProvisioningUpdates', 'archive', `DEVELOPMENT_TEAM=${team}`, 'CODE_SIGN_STYLE=Automatic'])
      archive = at
    }))
  if (!good) process.exit(1)
  if (!upload) return console.log(`\n만들었습니다: ${archive.replace(homedir(), '~')}\n올리려면 같은 명령 끝에 --upload를 붙이세요. Xcode의 Organizer에서 올려도 됩니다.`)
  const sent = await step('upload', async (run) => {
    const plist = join(logs, 'export.plist')
    writeFileSync(plist, options.text)
    await run('xcodebuild', ['-exportArchive', '-archivePath', archive, '-exportPath', join(out, 'export'), '-exportOptionsPlist', plist, '-allowProvisioningUpdates'])
  })
  if (!sent) process.exit(1)
  console.log('\n올렸습니다. App Store Connect의 TestFlight에 나오기까지 시간이 걸릴 수 있습니다.')
}

await main(process.argv.slice(2))
