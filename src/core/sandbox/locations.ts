// The places a sandboxed session may not read (sandbox design §6): the sensitive locations of the credentials design's E6
// list, the OS credential stores a CLI's own sandbox does not close by itself, and the agents' own login files (Claude
// Code's `.credentials.json`, Codex's `auth.json`, Antigravity's sign-in file, those of homeAgents.ts) of every account and of the default folders. All paths
// come out absolute with forward slashes, the one form both CLIs' settings and the Codex profile take on every OS.
import { existsSync, lstatSync, mkdirSync, readdirSync, readlinkSync, realpathSync, statSync } from 'node:fs'
import { lstat, readdir } from 'node:fs/promises'
import { AGY_ACCOUNTS_ROOT, AGY_SIGN_IN_DIR, isAgySignInFile } from '../agents/agyAccount'
import { hermesRootOf } from '../agents/hermesHome'
import { HOME_AGENTS } from '../agents/homeAgents'
import { declaredAgents } from '../agents/declared'
import { declaredAccountRoot } from '../agents/declaredAccount'

const slashed = (p: string): string => p.replace(/\\/g, '/').replace(/\/+$/, '')

/** One place a sandboxed session may not read, and whether it names a file or a folder (Task E fix round 6): Codex's
 *  Windows sandbox makes a missing deny-read path a folder, which is harmless for a folder and breaks the program that
 *  later wants a file there (core/sandbox/prepared.ts leaves a missing E6 file out on Windows, and an agent's login file on
 *  every OS, presentAgentLogins). Said where each list is
 *  built, so a new entry is classed too. */
export interface DenyEntry {
  path: string
  kind: 'file' | 'folder'
}

/** The E6 list. Windows keeps the GitHub CLI and gcloud under `APPDATA`; the other systems keep them under `~/.config`.
 *  `.npmrc` and `.git-credentials` are files (npm's config, git's credential store); the rest are folders. */
export function sensitiveEntries(platform: NodeJS.Platform, env: Record<string, string | undefined>, home: string): DenyEntry[] {
  const h = slashed(home)
  const roaming = slashed(env.APPDATA ?? '') || `${h}/AppData/Roaming`
  const gh = platform === 'win32' ? `${roaming}/GitHub CLI` : `${h}/.config/gh`
  const gcloud = platform === 'win32' ? `${roaming}/gcloud` : `${h}/.config/gcloud`
  const folder = (path: string): DenyEntry => ({ path, kind: 'folder' })
  const file = (path: string): DenyEntry => ({ path, kind: 'file' })
  return [folder(`${h}/.ssh`), folder(`${h}/.aws`), folder(gh), folder(gcloud), folder(`${h}/.docker`), file(`${h}/.npmrc`), file(`${h}/.git-credentials`), folder(`${h}/.kube`)]
}

/** The E6 list's paths (sensitiveEntries). */
export function sensitiveLocations(platform: NodeJS.Platform, env: Record<string, string | undefined>, home: string): string[] {
  return sensitiveEntries(platform, env, home).map((e) => e.path)
}

/** The file each agent keeps its login in, inside its config folder: Claude Code's `<CLAUDE_CONFIG_DIR>/.credentials.json`
 *  and Codex's `<CODEX_HOME>/auth.json` (the files the login probes look at, accounts/loginStatus.ts). */
export const AGENT_LOGIN_FILE = { claude: '.credentials.json', codex: 'auth.json' } as const

/** The agents' login files as deny entries (sandbox design §6): `~/.claude/.credentials.json`, `~/.codex/auth.json` and
 *  each account's `<configDir>/<its provider's file>`, an account with no provider being a Claude one (`Account.provider`,
 *  core/types.ts). A sandboxed session's shell had these open (measured on Windows, 2026-11-16) and the sandbox allows
 *  the network, so a command could send them out. Files, so a start leaves one out that is not there
 *  (a logged-out account has none to protect, and Codex's Windows sandbox makes a missing deny path a folder). Only the
 *  login file is named, not the folder: `.claude.json` and `config.toml` beside it are not credentials. Forward
 *  slashes, each path once. One rule for every wiring (the app, the Host, both CLIs). */
export function agentLoginEntries(o: { homeDir: string; accounts: readonly { provider?: 'claude' | 'codex'; configDir: string }[] }): DenyEntry[] {
  const home = slashed(o.homeDir)
  const paths = [
    `${home}/.claude/${AGENT_LOGIN_FILE.claude}`,
    `${home}/.codex/${AGENT_LOGIN_FILE.codex}`,
    ...o.accounts.map((a) => `${slashed(a.configDir)}/${AGENT_LOGIN_FILE[a.provider ?? 'claude']}`)
  ]
  return [...new Set(paths)].map((path) => ({ path, kind: 'file' as const }))
}

/** What agentAccountFolders reads of a folder: its entries' names and whether each is a folder. `readdirSync` with
 *  `withFileTypes` is one. */
type FolderList = (dir: string) => readonly { name: string; isDirectory(): boolean; isSymbolicLink?(): boolean }[]

const onDisk: FolderList = (dir) => readdirSync(dir, { withFileTypes: true })

/** A folder's entries, a link to a folder counted as one; none when it cannot be listed. */
function entriesOf(dir: string, list: FolderList): { name: string; isDirectory(): boolean }[] {
  try {
    return [...list(dir)].map((e) => ({
      name: e.name,
      isDirectory: () => {
        if (e.isDirectory()) return true
        try {
          return Boolean(e.isSymbolicLink?.()) && statSync(`${dir}/${e.name}`).isDirectory()
        } catch {
          return false
        }
      }
    }))
  } catch {
    return []
  }
}

/** The folders account detection looks at, for both providers, found on the disk now (sandbox design §6): `~/.claude`,
 *  every sub-folder of `~/.claude-accounts`, every `~/.claude-*` folder, and the same three for `.codex`. It mirrors
 *  `collectCandidateDirs` in accounts/detect.ts and its Codex twin in accounts/detectCodex.ts, minus their config marker
 *  test (a folder with no login file is dropped by the start's presence rule). A login file in a folder nobody
 *  registered (one made by `claude` or `codex` run by hand with `CLAUDE_CONFIG_DIR` or `CODEX_HOME` set) was readable to
 *  a sandboxed session (measured on Windows, 2026-11-16), and the registry does not know it. The default folders are
 *  always there; a folder that cannot be listed gives none of its children, never an exception.
 *
 *  Synchronous on purpose: the spawn that asks is synchronous, so it cannot await a listing, and it already looks at
 *  paths under the home folder this way (`LinkLook`). The list must also be the one at THIS start: a list kept from an
 *  earlier read would miss a folder made since. A link to a folder (a junction, a symlink: a `~/.claude-accounts` moved
 *  off the system drive is commonly one) counts as a folder, which `Dirent.isDirectory()` alone says no to. `list` is a
 *  test seam for the directory read. */
export function agentAccountFolders(
  homeDir: string,
  list: FolderList = onDisk
): { provider: 'claude' | 'codex'; configDir: string }[] {
  const home = slashed(homeDir)
  const top = entriesOf(home, list)
  return (['claude', 'codex'] as const).flatMap((provider) => {
    const base = `.${provider}`
    const folders = [`${home}/${base}`]
    for (const entry of top) {
      if (!entry.isDirectory()) continue
      if (entry.name === `${base}-accounts`) {
        for (const sub of entriesOf(`${home}/${entry.name}`, list)) if (sub.isDirectory()) folders.push(`${home}/${entry.name}/${sub.name}`)
      } else if (entry.name.startsWith(`${base}-`)) folders.push(`${home}/${entry.name}`)
    }
    return folders.map((configDir) => ({ provider, configDir }))
  })
}

/** Antigravity's sign-in files as deny entries, beside agentLoginEntries': the ones there now in the PC's own agy folder
 *  (`~/.gemini`; on Windows and macOS its sign-in is usually in the OS's store instead) and in each account folder
 *  (agyAccount.ts). Read from the disk at each ask and synchronously, as agentAccountFolders is. */
export function agyLoginEntries(homeDir: string): DenyEntry[] {
  const home = slashed(homeDir)
  const root = `${home}/${AGY_ACCOUNTS_ROOT}`
  const folders = [`${home}/.gemini`, ...entriesOf(root, onDisk).filter((e) => e.isDirectory()).map((e) => `${root}/${e.name}`)]
  return folders.flatMap((dir) =>
    entriesOf(`${dir}/${AGY_SIGN_IN_DIR}`, onDisk)
      .filter((e) => isAgySignInFile(e.name))
      .map((e) => ({ path: `${dir}/${AGY_SIGN_IN_DIR}/${e.name}`, kind: 'file' as const }))
  )
}

/** What the agents of homeAgents.ts keep of their sign-ins and keys, as agyLoginEntries names agy's: the ones there now in
 *  the PC's own folder of each and in each of its account folders. Hermes's are its root and every profile in it, the
 *  person's own ones too, wherever the environment has Hermes keep them. */
export function homeLoginEntries(homeDir: string, env: Record<string, string | undefined> = process.env, platform: NodeJS.Platform = process.platform): DenyEntry[] {
  const home = slashed(homeDir)
  return [...builtInLoginEntries(home, homeDir, env, platform), ...declaredLoginEntries(home)]
}

/** What a declared agent's plugin says it keeps of a sign-in (provider plugin SDK §4 `account`), there now in the PC's folder
 *  it declares and in each folder under its accounts' root. A name may hold a `/`, so each is looked for where it would be. */
function declaredLoginEntries(home: string): DenyEntry[] {
  return declaredAgents().agents.flatMap((a) => {
    const account = a.account
    if (account === undefined) return []
    const root = `${home}/${declaredAccountRoot(a)}`
    const folders = [...(account.pcDir !== undefined ? [`${home}/${slashed(account.pcDir)}`] : []), ...entriesOf(root, onDisk).filter((e) => e.isDirectory()).map((e) => `${root}/${e.name}`)]
    return folders.flatMap((dir) => [
      ...account.secretFiles.map((f): DenyEntry => ({ path: `${dir}/${slashed(f)}`, kind: 'file' })),
      ...account.secretDirs.map((f): DenyEntry => ({ path: `${dir}/${slashed(f)}`, kind: 'folder' }))
    ]).filter((e) => existsSync(e.path))
  })
}

function builtInLoginEntries(home: string, homeDir: string, env: Record<string, string | undefined>, platform: NodeJS.Platform): DenyEntry[] {
  return Object.values(HOME_AGENTS).flatMap(({ root, pcDir, secretFiles, secretDirs, inHermesRoot }) => {
    const top = inHermesRoot ? slashed(hermesRootOf(env, homeDir, platform)) : `${home}/${pcDir}`
    const accounts = inHermesRoot ? `${top}/profiles` : `${home}/${root}`
    const folders = [top, ...entriesOf(accounts, onDisk).filter((e) => e.isDirectory()).map((e) => `${accounts}/${e.name}`)]
    return folders.flatMap((dir) =>
      entriesOf(dir, onDisk).flatMap((e): DenyEntry[] => {
        const folder = e.isDirectory()
        return (folder ? secretDirs : secretFiles).includes(e.name) ? [{ path: `${dir}/${e.name}`, kind: folder ? 'folder' : 'file' }] : []
      })
    )
  })
}

/** The app's key (`<profile>/host/app.key`, core/host/hostKey.ts appKeyPath): what lets a process be the app to the
 *  Host, which spawns any program for it and counts it as the person (sandbox follow-ups, item 1). The one file of the
 *  profile a sandboxed session may not read, on every OS. The Host key beside it is not named: the `astera` inside the
 *  session checks the loopback's proof with it. None when the file is not known. */
export function appKeyDenies(appKeyFile: string | null): string[] {
  return appKeyEntries(appKeyFile).map((e) => e.path)
}

/** The app key as a deny entry: a file. */
export function appKeyEntries(appKeyFile: string | null): DenyEntry[] {
  return appKeyFile ? [{ path: slashed(appKeyFile), kind: 'file' }] : []
}

/** Astera's profile folder (`profileDir`: the app's userData, the Host's ASTERA_HOST_PROFILE_DIR), read-only in every
 *  sandboxed session, for both CLIs on every OS (Task E, 2026-10-28): what the app and the Host run outside any sandbox
 *  is kept there (the Host's scripts under `host`, the capture and Enforce hooks, the sessions' `.cmd` files,
 *  `audit-policy.json`, the settings files), so a session that wrote it could have its code run outside the sandbox. It
 *  matters where the session's folder holds the profile (a session started in the home folder or above it); anywhere
 *  else the profile is already outside what the sandbox lets a session write. Reads are not touched: the Host key in it
 *  stays readable, and the app key stays denied (appKeyDenies). The one list for every start and the S2 measurement
 *  (scripts/measure/s2.mjs). None when the folder is not known. */
export function profileReadOnly(profileDir: string | null): string[] {
  return profileDir ? [slashed(profileDir)] : []
}

/** electron-updater's download cache base (its `getAppCacheDir`, `dist/AppAdapter.js` at 6.8.9):
 *  `%LOCALAPPDATA%` on Windows, `~/Library/Caches` on macOS, `$XDG_CACHE_HOME` or `~/.cache` on Linux. */
function appCacheBase(platform: NodeJS.Platform, env: Record<string, string | undefined>, home: string): string {
  const h = slashed(home)
  if (platform === 'win32') return slashed(env.LOCALAPPDATA ?? '') || `${h}/AppData/Local`
  if (platform === 'darwin') return `${h}/Library/Caches`
  return slashed(env.XDG_CACHE_HOME ?? '') || `${h}/.cache`
}

/** electron-updater's download cache folder (Task E fix round 1): `<appCacheBase>/astera-updater`. The name is the
 *  app's sanitized name lowercased plus `-updater` (app-builder-lib `appInfo.ts` `updaterCacheDirName`), `astera` here.
 *  The installer run on update is its `pending` subfolder, and Astera unpacks a manual copy into `manual/<version>`
 *  (src/main/manualInstall.ts), so the whole folder is what a sandboxed session must not write. */
export const UPDATER_CACHE_DIR = 'astera-updater'
export function updaterCacheDir(platform: NodeJS.Platform, env: Record<string, string | undefined>, home: string): string {
  return `${appCacheBase(platform, env, home)}/${UPDATER_CACHE_DIR}`
}

/** The installed app's own folder, from its executable (`process.execPath`, the Host's `ASTERA_HOST_CLI_EXEC`): on
 *  Windows the executable's folder (a per-user install under `%LOCALAPPDATA%\Programs`; a machine-wide one is not the
 *  session's to write anyway), on macOS the enclosing `.app` bundle. On Linux the AppImage's own folder is the person's
 *  download folder, and the update is staged in the updater cache, not there, so none. None without an executable. */
export function installRootOf(appExe: string | null | undefined, platform: NodeJS.Platform): string | null {
  if (!appExe) return null
  const p = slashed(appExe)
  if (platform === 'win32') return p.replace(/\/[^/]*$/, '')
  if (platform === 'darwin') {
    const bundle = /^(.*\.app)(\/|$)/.exec(p)
    return bundle ? bundle[1] : p.replace(/\/[^/]*$/, '')
  }
  return null
}

/** Astera's own folder under `%LOCALAPPDATA%` on Windows (Task E fix round 2): `%LOCALAPPDATA%\astera`, literal
 *  `astera` (cliInstall.ts `binDirFor`). It holds the public CLI's `bin`, the `app` junction the session `.cmd` goes
 *  through (exec/shuttle.ts `cmdLinkPath`) and the installed app's `host-runtime` (core/host/runtime.ts), and nothing a
 *  sandboxed session writes, so it is read-only whole rather than child by child. None off Windows. */
export function localAsteraDir(platform: NodeJS.Platform, env: Record<string, string | undefined>, home: string): string | null {
  if (platform !== 'win32') return null
  const local = slashed(env.LOCALAPPDATA ?? '') || `${slashed(home)}/AppData/Local`
  return `${local}/astera`
}

/** The public CLI's own files on macOS and Linux (Task E fix round 2): the folder (`binDir`, cliInstall.ts `binDirFor`,
 *  `~/.local/bin`) is the person's PATH folder and keeps their own programs, so only the files Astera writes into it
 *  (`names`, exec/shuttle.ts `shuttleNames`) are named, and only those that `exists` says are there: a read-only path
 *  that is missing would have bubblewrap put a placeholder file at it, which an interrupted sandbox could leave on the
 *  person's PATH. None on Windows, where localAsteraDir names the whole folder. A look that throws counts as missing. */
export function publicShuttleFiles(o: { platform: NodeJS.Platform; binDir: string; names: readonly string[]; exists: (p: string) => boolean }): string[] {
  if (o.platform === 'win32') return []
  const dir = slashed(o.binDir)
  return o.names
    .map((n) => `${dir}/${n}`)
    .filter((p) => {
      try {
        return o.exists(p)
      } catch {
        return false
      }
    })
}

/** The whole list of paths a sandboxed session keeps read-only (Task E and its fix rounds 1 to 3): Astera's profile
 *  folder and every place Astera itself writes executable code or an installer to and later runs outside any sandbox —
 *  the Windows Host runtime (core/host/runtime.ts hostRuntimeBase), electron-updater's download cache, the installed
 *  app's own folder, Astera's own `%LOCALAPPDATA%\astera` on Windows (the public CLI and the session-`.cmd` junction),
 *  and on macOS and Linux the public CLI's own files. The one function every start path and the measurement build from,
 *  as for the profile; each caller passes what it knows (nulls dropped). Forward slashes, each once.
 *
 *  `resolve` (presentOrNull at both wirings; fix rounds 3 and 5, re-review Minor 5) drops a path that is not there or
 *  cannot be looked at, on every OS. A missing read-only path is not harmless: while a sandboxed command runs, Codex and
 *  srt put an empty read-only file at it on the host to block its creation, so a missing `~/.cache/astera-updater` would
 *  make an update download fail then, and an interrupted sandbox could leave the file behind. Where a path that is there
 *  really is depends on the session (a link it could change is not followed), so each start decides that
 *  (namedPathFor). Without it (the measurement, whose profile is there), each path is named as given. */
export function sandboxReadOnly(o: {
  profileDir?: string | null
  hostRuntimeBase?: string | null
  updaterCache?: string | null
  installRoot?: string | null
  localAstera?: string | null
  publicShuttle?: readonly string[]
  resolve?: (p: string) => string | null
}): string[] {
  const named = [o.profileDir, o.hostRuntimeBase, o.updaterCache, o.installRoot, o.localAstera, ...(o.publicShuttle ?? [])]
    .filter((p): p is string => Boolean(p))
    .map(slashed)
  const resolve = o.resolve
  const all = resolve
    ? named
        .map((p) => {
          try {
            const real = resolve(p)
            return real ? slashed(real) : null
          } catch {
            return null
          }
        })
        .filter((p): p is string => p !== null)
    : named
  return [...new Set(all)]
}

/** Makes, empty, each of the folders Astera owns and later writes code or an installer into, if it is missing, before a
 *  wiring builds the read-only list (Task E fix round 4): electron-updater's download cache and, on Windows, the Host
 *  runtime folder. A folder that is there when the list is built is always named (sandboxReadOnly keeps only what is
 *  there), so one a download first makes while the app runs is never left writable until the next start, and as a real
 *  folder it gets no placeholder. An empty one reads as nothing there to everything that reads it: electron-updater
 *  6.8.9 makes its `pending` subfolder with `mkdir(…, { recursive: true })` (`out/AppUpdater.js:587`), reads
 *  `pending/update-info.json` and `current.blockmap` only after `pathExists` (`out/DownloadedUpdateHelper.js:89-93`,
 *  `out/AppUpdater.js:682-692`); the Host runtime is found by listing it (core/host/installedRuntime.ts). Folders only:
 *  never a file, and nothing on the person's PATH. One that cannot be made is left out by the resolver; never throws.
 *  `mkdir` is a test seam. */
export function ensureOwnFolders(
  folders: readonly (string | null | undefined)[],
  mkdir: (p: string) => void = (p) => void mkdirSync(p, { recursive: true })
): void {
  for (const folder of folders) {
    if (!folder) continue
    try {
      mkdir(folder)
    } catch {
      // Not made: presentOrNull finds nothing there and the list leaves it out, as before
    }
  }
}

/** A path as spelled, forward slashes, when it is there (a link on it followed to see that); null when it is not or
 *  cannot be looked at. What both wirings hand sandboxReadOnly, once, when the app or the Host starts: where the path
 *  really is is each start's to decide (namedPathFor). */
export function presentOrNull(p: string): string | null {
  return existsSync(p) ? slashed(p) : null
}

/** How namedPathFor looks at the disk: `lstat` gives null for a path that is not there and throws when it cannot look;
 *  `readlink` gives a link's target as stored. */
export interface LinkLook {
  lstat(p: string): { isSymbolicLink(): boolean } | null
  readlink(p: string): string
  /** A path that is there by its canonical spelling (throws when it is not): on Windows its 8.3 short names written out
   *  long, on macOS its own case (CI fix, run 40809399938). namedPathFor asks it only of a path with no link left on it. */
  realpath(p: string): string
}

/** The disk, as namedPathFor looks at it. On Windows a junction is a link too (`lstat` reports it so). */
export const nodeLinkLook: LinkLook = {
  lstat: (p) => lstatSync(p, { throwIfNoEntry: false }) ?? null,
  readlink: (p) => readlinkSync(p),
  realpath: (p) => realpathSync.native(p)
}

/** Where one path Astera names for a sandboxed start lands (namedPathFor): `link` is the link that left it as given. */
export interface NamedPath {
  path: string
  link: string | null
}

/** How many links one path may go through before it is named as given, the kernel's own bound (ELOOP, 40). */
const MAX_LINKS = 40

/** An absolute path's root (`/`, or a drive's `C:/`) and its components; null for one that is relative or a UNC path. */
function splitAbsolute(p: string): { root: string; parts: string[] } | null {
  const s = p.replace(/\\/g, '/').replace(/^\/\/[?.]\//, '').replace(/^\/\?\?\//, '')
  const drive = /^([A-Za-z]:)(\/|$)/.exec(s)
  const root = drive ? `${drive[1]}/` : s.startsWith('/') && !s.startsWith('//') ? '/' : null
  if (root === null) return null
  return { root, parts: s.slice(drive ? drive[0].length : 1).split('/').filter((c) => c !== '' && c !== '.') }
}

/** Whether a link's target is a network path: `//server/share`, or `//?/UNC/…` once slashed (not `//?/D:/…`). */
const isNetworkPath = (target: string): boolean => {
  const t = target.replace(/\\/g, '/')
  return /^\/\/[?.]\/UNC\//i.test(t) || (t.startsWith('//') && !/^\/\/[?.]\/[A-Za-z]:/.test(t))
}

const fold = (p: string, platform: NodeJS.Platform): string => (platform === 'win32' || platform === 'darwin' ? p.toLowerCase() : p)

/** Whether `p` is a writable folder or lies inside one, each folder by both its spellings (as given, and where it really
 *  is), case folded where the OS ignores case. */
function inWritable(p: string, writable: readonly string[], platform: NodeJS.Platform): boolean {
  const target = fold(p, platform)
  return writable.some((w) => {
    const root = fold(w, platform)
    return target === root || target.startsWith(root.endsWith('/') ? root : `${root}/`)
  })
}

/** A session's writable folders by every spelling they have: as given, and where each really is. */
function writableSpellings(writable: readonly string[], look: LinkLook): string[] {
  return [
    ...new Set(
      writable.flatMap((w) => {
        const given = slashed(w)
        try {
          return [given, slashed(look.realpath(w))]
        } catch {
          return [given]
        }
      })
    )
  ]
}

/**
 * Where one path Astera names for a sandboxed start (a read-only folder, the app key, an E6 location, an OS credential
 * store) is named, for a session whose writable folders are `writable` (its work folder, its temp folders, npm's cache,
 * the repository's git folders): Task E fix round 5, under the person's rule E5 (a session whose protection cannot be
 * put in place does not start).
 * - A link on the path that lies outside every writable folder is one the session cannot change: it is followed, so the
 *   entry names where the path really is. A missing rest is joined onto the nearest existing folder, so a missing
 *   `~/.config/gcloud` under a linked `~/.config` lands in the link's target, where a write through it would land.
 * - A link that lies inside a writable folder (at the folder itself or below) is one the session could repoint after the
 *   sandbox was built: the path is named as given and the link is returned. Codex on Linux then refuses every command
 *   for that path, as it does by design ("Resolving and masking the symlink's current target is a TOCTTOU snapshot",
 *   linux-sandbox/src/bwrap.rs:1328-1334 at rust-v0.160.0); where nothing refuses it, the start is refused instead.
 * Every link a chain goes through is judged by the folder that holds it, by that folder's canonical spelling. A path
 * that is named where it really is takes its canonical spelling (`look.realpath` of its deepest existing folder: a
 * Windows 8.3 short name written out long, a macOS case; CI fix). A path that cannot be looked at, or whose links go
 * round, is named as given, as before this round. Forward slashes.
 */
export function namedPathFor(p: string, writable: readonly string[], platform: NodeJS.Platform, look: LinkLook = nodeLinkLook): NamedPath {
  const given = slashed(p)
  const start = splitAbsolute(given)
  if (start === null) return { path: given, link: null }
  const roots = writableSpellings(writable, look)
  const join = (root: string, parts: readonly string[]): string => root + parts.join('/')
  // A folder with no link left on it, by its canonical spelling (CI fix, run 40809399938): a Windows 8.3 short name is no
  // link, so the walk alone kept GitHub's runner's C:/Users/RUNNER~1, while every sandbox resolves the path and a writable
  // folder may be spelled long. A root, or a folder that cannot be looked at, keeps its spelling
  const canonical = (root: string, parts: readonly string[]): string => {
    if (parts.length === 0) return root
    try {
      return slashed(look.realpath(join(root, parts)))
    } catch {
      return join(root, parts)
    }
  }
  const withRest = (folder: string, rest: readonly string[]): string => (rest.length === 0 ? folder : `${folder.endsWith('/') ? folder : `${folder}/`}${rest.join('/')}`)
  let root = start.root
  let done: string[] = []
  const queue = [...start.parts]
  let hops = 0
  while (queue.length > 0) {
    const part = queue.shift()!
    if (part === '..') {
      done.pop()
      continue
    }
    const next = join(root, [...done, part])
    let stat: { isSymbolicLink(): boolean } | null
    try {
      stat = look.lstat(next)
    } catch {
      return { path: given, link: null }
    }
    if (stat === null) return { path: withRest(canonical(root, done), [part, ...queue]), link: null }
    if (!stat.isSymbolicLink()) {
      done.push(part)
      continue
    }
    // Judged by the folder that holds the link, which is what replacing it needs to write: a link that is a writable
    // folder itself (a home-folder session whose home is a symlink) lies in that folder's parent (re-review 2, Minor 1)
    if (inWritable(canonical(root, done), roots, platform)) return { path: given, link: next }
    if (++hops > MAX_LINKS) return { path: given, link: null }
    let target: string
    try {
      target = look.readlink(next)
    } catch {
      return { path: given, link: null }
    }
    // A network share (`\\server\share`, `\\?\UNC\server\share`) is no folder the walk can follow: as given (re-review 2,
    // Minor 4). A drive behind the long-path prefix (`\\?\D:\x`) is followed as a drive path
    if (isNetworkPath(target)) return { path: given, link: null }
    const absolute = splitAbsolute(target)
    if (absolute !== null) {
      root = absolute.root
      done = []
      queue.unshift(...absolute.parts)
    } else queue.unshift(...target.replace(/\\/g, '/').split('/').filter((c) => c !== '' && c !== '.'))
  }
  return { path: canonical(root, done), link: null }
}

/** namedPathFor over a list: each entry where it is named, once, and the links that left an entry as given, once. */
export function namedPaths(paths: readonly string[], writable: readonly string[], platform: NodeJS.Platform, look: LinkLook = nodeLinkLook): { paths: string[]; links: string[] } {
  const named = paths.map((p) => namedPathFor(p, writable, platform, look))
  return {
    paths: [...new Set(named.map((n) => n.path))],
    links: [...new Set(named.flatMap((n) => (n.link === null ? [] : [n.link])))]
  }
}

/** A D-Bus address value with its `%xx` escapes decoded (the D-Bus specification, "Server Addresses": any byte may be
 *  escaped so, and a path holding a space or a non-ASCII letter is), so the path denied is the file's own (final fix pass,
 *  minor 8). Bytes, decoded as UTF-8. */
function dbusUnescape(value: string): string {
  if (!value.includes('%')) return value
  const bytes: number[] = []
  for (let i = 0; i < value.length; i++) {
    const hex = value[i] === '%' ? /^[0-9A-Fa-f]{2}$/.exec(value.slice(i + 1, i + 3)) : null
    if (hex) {
      bytes.push(parseInt(hex[0], 16))
      i += 2
    } else bytes.push(...Buffer.from(value[i], 'utf8'))
  }
  return Buffer.from(bytes).toString('utf8')
}

/** The session bus socket a Linux desktop's secret service listens on, or null when the environment names none. Only a
 *  filesystem socket can be denied; an abstract one (`unix:abstract=`) is not a path. */
export function busSocketOf(env: Record<string, string | undefined>): string | null {
  const address = env.DBUS_SESSION_BUS_ADDRESS
  if (address) {
    const m = /(?:^|;)unix:(?:[^;]*,)?path=([^,;]+)/.exec(address)
    return m ? dbusUnescape(m[1]) : null
  }
  const runtime = env.XDG_RUNTIME_DIR
  return runtime ? `${slashed(runtime)}/bus` : null
}

/** The folder the Host's socket is in (`hostAddress`'s `dirToPrepare`, macOS and Linux), which a sandboxed Codex session
 *  may not open, so it reaches the Host only through the loopback with its workload token (final fix pass, C2), and
 *  every other Host's folder found beside it (`others`, otherHostFolders: another profile's Host, such as the dev app's;
 *  final fix pass, part 2, B). Whole folders, not the socket files: the Host key the loopback's proof needs is kept in
 *  the profile folder (`<profile>/host/host.key`), not here, and the folder holds nothing else a session needs. macOS
 *  keeps `/var` and `/tmp` as links into `/private`, so a folder under either is named in both spellings. Each once.
 *  None on Windows, where the Host listens on a named pipe, or when `dir` is not known. */
export function hostSocketDenies(platform: NodeJS.Platform, dir: string | null, others: readonly string[] = []): string[] {
  if (platform === 'win32' || !dir) return []
  const spellings = (folder: string): string[] => {
    const d = slashed(folder)
    return platform === 'darwin' && /^\/(?:var|tmp)\//.test(d) ? [d, `/private${d}`] : [d]
  }
  return [...new Set([dir, ...others].flatMap(spellings))]
}

/** How every Host's socket folder is named (packages/client/src/address.ts hostAddress): `astera-host-<key>`, with
 *  `-v<protocol>` after it from protocol 2 on. */
const HOST_FOLDER = /^astera-host-/

/** Every other Host's socket folder in the folder this profile's (`dir`) is in that this user owns: each `astera-host-*`
 *  folder there but `dir` itself, such as the dev app's Host beside the installed app's, or an older protocol's (final
 *  fix pass, part 2, B). Only this user's (`lstat` uid equal to `uid`, part 3): Linux's `/tmp` is every user's, and
 *  another user's Host folder (mode 0700) is closed to this user anyway, so it is neither named nor lets anyone lengthen
 *  the command line; a folder that cannot be looked at (gone since the listing) is left out. With no uid to compare
 *  (a process without `getuid`), every Host folder is kept. Only a folder that holds something (mac check): a Host that
 *  ended leaves its folder empty, and test runs left 504 of them on a developer's Mac, which grew a sandboxed Codex's
 *  seatbelt profile until each command spun for minutes before it started. An empty folder holds no Host to reach, and
 *  the session could make any unused Host folder there anyway, so leaving it out opens nothing; one that cannot be listed
 *  is left out as one that cannot be looked at is. A sandboxed Codex start reads this once, at its prepare, and its spawn
 *  denies what was there then (hostSocketDenies), so a Host started after that is not denied to the session. Absolute,
 *  forward slashes, sorted. None on Windows (named pipes), without `dir`, or when the folder cannot be listed. `uid`,
 *  `lstat` and `entries` are test seams. */
export async function otherHostFolders(
  platform: NodeJS.Platform,
  dir: string | null,
  o: { uid?: number; lstat?: (p: string) => Promise<{ uid: number }>; entries?: (p: string) => Promise<string[]> } = {}
): Promise<string[]> {
  if (platform === 'win32' || !dir) return []
  const own = slashed(dir)
  const cut = own.lastIndexOf('/')
  if (cut < 0) return []
  const parent = own.slice(0, cut)
  const name = own.slice(cut + 1)
  let folders: string[]
  try {
    const entries = await readdir(parent === '' ? '/' : parent, { withFileTypes: true })
    folders = entries
      .filter((e) => e.isDirectory() && HOST_FOLDER.test(e.name) && e.name !== name)
      .map((e) => `${parent}/${e.name}`)
      .sort()
  } catch {
    return []
  }
  const uid = 'uid' in o ? o.uid : process.getuid?.()
  let owned = folders
  if (uid !== undefined) {
    const look = o.lstat ?? lstat
    const owners = await Promise.all(folders.map((f) => look(f).then((st) => st.uid, () => null)))
    owned = folders.filter((_, i) => owners[i] === uid)
  }
  const list = o.entries ?? ((p: string) => readdir(p))
  const held = await Promise.all(owned.map((f) => list(f).then((names) => names.length > 0, () => false)))
  return owned.filter((_, i) => held[i])
}

/** What a sandbox cannot be trusted to keep closed: the macOS keychain folder and the Linux session bus socket (a process
 *  that reaches it can ask the secret service for any stored login). Windows has no file to name. */
export function credentialStoreDenies(platform: NodeJS.Platform, env: Record<string, string | undefined>, home: string): string[] {
  return credentialStoreEntries(platform, env, home).map((e) => e.path)
}

/** The OS credential store as deny entries: the macOS keychains folder, the Linux session bus socket (not a folder). */
export function credentialStoreEntries(platform: NodeJS.Platform, env: Record<string, string | undefined>, home: string): DenyEntry[] {
  if (platform === 'darwin') return [{ path: `${slashed(home)}/Library/Keychains`, kind: 'folder' }]
  if (platform === 'linux') {
    const bus = busSocketOf(env)
    return bus ? [{ path: bus, kind: 'file' }] : []
  }
  return []
}
