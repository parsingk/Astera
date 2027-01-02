#!/usr/bin/env node
// The Android app as Google Play takes it (docs/mobile-release.md, in Korean): a bundle of the commit this checkout is at,
// signed by nobody.
//
//   node scripts/mobile-release/android.mjs
//
// The person signs it with a key only they have: this never asks for the key or its password, and says the command that does.
// It writes only what git ignores: node_modules where there is none yet, apps/mobile/android, and out/mobile-release. Nothing
// is sent anywhere.
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanEnv } from '../mac-check/ci.mjs'
import { ask, createSteps, install } from '../mac-check/mobile.mjs'
import { isSigned, nameOf, refusal } from './release.mjs'

const root = realpathSync(join(dirname(fileURLToPath(import.meta.url)), '../..'))
const app = join(root, 'apps', 'mobile')
const { UPLOAD } = createRequire(import.meta.url)(join(app, 'plugins', 'upload.js'))
const windows = process.platform === 'win32'
/** Every phone there is, and the emulators a store may look at it with. */
const KINDS = 'arm64-v8a,armeabi-v7a,x86_64'

function refuse(why) {
  console.error(`android.mjs: ${why}`)
  process.exit(2)
}

async function main() {
  const why = refusal(ask('git', ['-C', root, 'status', '--porcelain']))
  if (why) refuse(why)
  const jdk = process.env.JAVA_HOME
  const tool = (name) => join(jdk, 'bin', windows ? `${name}.exe` : name)
  if (!jdk || !existsSync(tool('jarsigner'))) refuse('JDK 17이 필요합니다. JAVA_HOME에 그 폴더를 적어 주세요.')
  if (!existsSync(process.env.ANDROID_HOME ?? '')) refuse('Android SDK가 필요합니다. ANDROID_HOME에 그 폴더를 적어 주세요.')
  const commit = ask('git', ['-C', root, 'rev-parse', 'HEAD'])
  const out = join(root, 'out', 'mobile-release')
  const logs = join(out, 'logs-android')
  rmSync(logs, { recursive: true, force: true })
  mkdirSync(logs, { recursive: true })
  console.log(`커밋 ${commit.slice(0, 9)}: ${ask('git', ['-C', root, 'log', '-1', '--format=%s'])}\n기록 ${logs.replace(homedir(), '~')}\n`)

  // Windows starts a command file only by its shell; and never the app that proves its native half (apps/mobile/proof)
  const { EXPO_PUBLIC_PROOF: _, ...env } = cleanEnv(process.env)
  const step = createSteps({ logs, env: { ...env, NODE_ENV: 'production', EXPO_NO_TELEMETRY: '1' }, cwd: app })
  const android = join(app, 'android')
  const gradle = (run, args) => (windows ? run('cmd.exe', ['/d', '/c', join(android, 'gradlew.bat'), ...args], { cwd: android }) : run(join(android, 'gradlew'), args, { cwd: android }))
  let made = null
  const good =
    (await step('packages', (run) => install(run, app))) &&
    (await step('project', (run) => run(process.execPath, [join(app, 'node_modules', 'expo', 'bin', 'cli'), 'prebuild', '--platform', 'android', '--clean', '--no-install'], { more: { CI: '1' } }))) &&
    (await step('bundle', (run) => gradle(run, [':app:createBundleReleaseJsAndAssets', '--rerun', ':app:bundleRelease', `-P${UPLOAD}`, `-PreactNativeArchitectures=${KINDS}`, '--console=plain', '--max-workers=2']))) &&
    (await step('check', async (run) => {
      const bundle = join(android, 'app', 'build', 'outputs', 'bundle', 'release', 'app-release.aab')
      const names = ask(tool('jar'), ['tf', bundle])
      if (names === null) throw new Error('만들어진 파일을 읽지 못했습니다')
      if (isSigned(names)) throw new Error('서명이 이미 들어 있습니다. 이 파일은 올리면 안 됩니다')
      const [, build, version] = /versionCode (\d+)\s+versionName "(.+?)"/.exec(readFileSync(join(android, 'app', 'build.gradle'), 'utf8'))
      made = join(out, nameOf({ version, build, commit }, 'aab'))
      copyFileSync(bundle, made)
    }))
  if (!good) process.exit(1)
  const quoted = (s) => `'${s}'`
  console.log(`\n만들었습니다: ${made.replace(homedir(), '~')}\n\n서명은 직접 해 주세요${windows ? ' (PowerShell에서)' : ''}. 비밀번호는 실행하면 묻습니다.\n\n  ${windows ? '& ' : ''}${quoted(tool('jarsigner'))} -keystore '<키 파일>' ${quoted(made)} '<키 별칭>'\n`)
}

await main()
