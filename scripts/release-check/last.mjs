// The last public release, whose records the checks open in this version (release checks design §5.1).
import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

const VERSION = /^\d+\.\d+\.\d+$/

/** The version the checks' second build carries (linux-package.yml's `npm version patch`). */
export function nextPatch(version) {
  if (!VERSION.test(version)) throw new Error(`${version} is no version of a release`)
  const [a, b, c] = version.split('.').map(Number)
  return `${a}.${b}.${c + 1}`
}

const above = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number))
  return (x[0] - y[0] || x[1] - y[1] || x[2] - y[2]) > 0
}

/** Why the checks cannot change from `now` or from the last release to `next`, or null. */
export function versionsProblem({ now, next, last }) {
  if (next !== nextPatch(now)) return `the next version is ${next}, not ${nextPatch(now)}`
  return above(next, last) ? null : `this branch builds ${now} and v${last} is out: bring it up to date with develop, then run this again`
}

/** What of a release (GitHub's `releases/latest`) stands for it on a server: its Host package, or the app's deb for one
 *  from before there was one. */
export function chooseLast(release) {
  const version = /^v(.*)$/.exec(release.tag_name)?.[1] ?? ''
  if (!VERSION.test(version)) throw new Error(`the latest release is ${release.tag_name}, not one of the app`)
  const find = (name) => release.assets.find((a) => a.name === name)
  const host = find(`astera-host_${version}_amd64.deb`)
  const asset = host ?? find(`astera-${version}-amd64.deb`)
  if (!asset) throw new Error(`${release.tag_name} has no Linux deb`)
  return { tag: release.tag_name, version, kind: host ? 'host-package' : 'app', asset }
}

const headers = () => (process.env.GITHUB_TOKEN ? { authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {})

export async function latestRelease() {
  const r = await fetch('https://api.github.com/repos/parsingk/Astera/releases/latest', { headers: { accept: 'application/vnd.github+json', ...headers() } })
  if (!r.ok) throw new Error(`the latest release could not be read: HTTP ${r.status}`)
  return chooseLast(await r.json())
}

/** Downloads a release's file, and refuses bytes that are not the ones GitHub says it holds. */
export async function download(asset, dir) {
  const r = await fetch(asset.browser_download_url)
  if (!r.ok) throw new Error(`${asset.name} could not be downloaded: HTTP ${r.status}`)
  const bytes = Buffer.from(await r.arrayBuffer())
  const digest = `sha256:${createHash('sha256').update(bytes).digest('hex')}`
  if (digest !== asset.digest) throw new Error(`${asset.name} is ${digest}, and GitHub says ${asset.digest}`)
  const file = join(dir, asset.name)
  writeFileSync(file, bytes)
  return file
}
