// What the two builds for the stores have in common (android.mjs, iphone.mjs), and what is decided before either begins.

/** The first nine letters of a commit, as everywhere here. */
export const nameOf = ({ version, build, commit }, ext) => `astera-${version}-${build}-${commit.slice(0, 9)}.${ext}`

/** Why nothing is built, or null. `status` is `git status --porcelain`, null where git failed. */
export function refusal(status) {
  if (status === null) return 'git으로 상태를 읽지 못했습니다. 저장소 안에서 실행하세요.'
  const changed = status.split('\n').filter((l) => l.trim() !== '').length
  if (changed > 0) return `커밋하지 않은 파일이 ${changed}개 있습니다. 스토어에 올릴 앱은 커밋 그대로 만들어야 하니 커밋하거나 치운 뒤 실행하세요.`
  return null
}

/** Of the names in a jar (`jar tf`). jarsigner says it in the language of the computer. */
export const isSigned = (names) => names.split(/\r?\n/).some((n) => /^META-INF\/[^/]+\.(RSA|DSA|EC|SF)$/i.test(n))

/** The Team ID of the person's Apple membership: ten capital letters and digits. */
export function teamOf(args) {
  const at = args.indexOf('--team')
  const team = at < 0 ? undefined : args[at + 1]
  return /^[A-Z0-9]{10}$/.test(team ?? '') ? team : null
}
export const without = (text, team) => text.replaceAll(team, '•'.repeat(team.length))

const [METHOD, TO] = ['app-store-connect', 'upload']
/** What Xcode is told of the upload. The number stays the one of app.config.ts, so that both stores have the same. */
export function exportOptions(team) {
  const options = { method: METHOD, destination: TO, signingStyle: 'automatic', teamID: team, manageAppVersionAndBuildNumber: false }
  const lines = Object.entries(options).map(([k, v]) => `  <key>${k}</key>\n  ${v === false ? '<false/>' : `<string>${v}</string>`}`)
  return {
    keys: Object.keys(options),
    text: `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n<dict>\n${lines.join('\n')}\n</dict>\n</plist>\n`
  }
}
/** Those of the names above that `xcodebuild -help` does not have: Apple has renamed them before. */
export const unknownIn = (help, keys) => [
  ...keys.filter((k) => !new RegExp(`^\\s*${k} : `, 'm').test(help)),
  ...[METHOD, TO].filter((v) => !new RegExp(`(^|[^\\w-])${v}([^\\w-]|$)`, 'm').test(help))
]
