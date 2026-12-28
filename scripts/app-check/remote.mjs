// The remotes of the app check (remote verification design §5.2), each reached through a link.mjs of its own by a Host entry
// of this computer's ssh configuration, as a person has one. A remote is:
//
//   { alias, home, project, account, link, node, system, sh, ask, hostKey(), remoteCommand?, logs(), close() }
//
// `ask` is the remote's own `astera`, over an ssh that does not go through the link, so that what is asked of the remote
// while the app cannot reach it is answered all the same.
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { computer, is, packageIn } from '../release-check/computer.mjs'
import { PERSON, dockerMachine, execute, quoted, retry, wslMachine } from '../release-check/machine.mjs'
import { HOME, PROJECT, logsOf, onDuty } from '../release-check/person.mjs'
import { startLink } from './link.mjs'

/** A key of this computer for the check, and a Host entry that uses it. */
export async function sshKey() {
  const ssh = join(homedir(), '.ssh')
  mkdirSync(ssh, { recursive: true, mode: 0o700 })
  const key = join(ssh, 'app-check')
  if (!existsSync(key)) await execute('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key])
  return key
}
export const sshEntry = ({ alias, port, user, key }) =>
  appendFileSync(join(homedir(), '.ssh', 'config'), `\nHost ${alias}\n  HostName 127.0.0.1\n  Port ${port}\n  User ${user}\n  IdentityFile "${key.replace(/\\/g, '/')}"\n  IdentitiesOnly yes\n`, { mode: 0o600 })

/** A remote whose computer is up and at work already. `port` is where its sshd listens on this computer. */
export async function reached(c, { alias, account, port, key, user = PERSON, project = PROJECT, home = HOME, profile = `${HOME}/.config/astera`, ...more }) {
  const link = await startLink({ to: { host: '127.0.0.1', port } })
  sshEntry({ alias, port: link.port, user, key })
  return {
    alias,
    home,
    project,
    account,
    profile,
    link,
    c,
    node: `${home}/release-check/node`,
    system: { os: 'linux', cpu: 'x64', libc: 'glibc' },
    sh: c.sh,
    ask: c.ask,
    hostKey: async () => (await c.root('ssh-keygen -l -E sha256 -f /etc/ssh/ssh_host_ed25519_key.pub')).split(/\s+/)[1],
    logs: () => logsOf(c),
    async close() {
      await link.close()
      await more.down?.()
      await c.close()
    },
    ...more
  }
}

/** What a person who renders there has on it. */
export const withFfmpeg = (c) => retry(3, () => c.root('apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ffmpeg > /dev/null'), 'apt install of ffmpeg')

/** An Ubuntu that boots systemd, in a container, with the Host package under its service. */
export async function ubuntu({ dir, image, alias, port, renders = true }) {
  const now = packageIn(dir)
  const key = await sshKey()
  const c = computer(await dockerMachine({ image, name: alias, keyFile: key, port }))
  if (renders) await withFfmpeg(c)
  return reached(c, { alias, account: await onDuty(c, now), port, key })
}

/** The Ubuntu that windows.mjs leaves up (`--keep`), with nothing of the person who paired with it before: its Runtime off,
 *  its profile, project and stand-in gone, and all of it set up again. */
export async function wslUbuntu({ dir, alias }) {
  const { ALIAS, DISTRO, KEY, SSH_PORT } = await import('../release-check/windows.mjs')
  const c = computer(wslMachine({ distro: DISTRO, alias: ALIAS, knownHosts: join(mkdtempSync(join(tmpdir(), 'app-check-')), 'known_hosts') }))
  await c.on()
  await c.up()
  await c.sh('systemctl --user disable --now astera-runtime')
  await c.ssh('astera host stop')
  is(await c.processes(), '', 'what still runs of the Host package')
  await c.sh(`rm -rf ~/.config/astera ~/release-check ~/stand-in-account ${quoted(dirname(PROJECT))}`)
  await withFfmpeg(c)
  return reached(c, { alias, account: await onDuty(c, packageIn(dir)), port: SSH_PORT, key: KEY })
}

const here = dirname(fileURLToPath(import.meta.url))
const viteVersion = () => JSON.parse(readFileSync(join(here, '..', '..', 'package-lock.json'), 'utf8')).packages['node_modules/vite'].version

/** What the scenarios from A4 on need in the remote's project: a page with this repository's Vite, whose packages are
 *  fetched here for the remote's system and taken over, and the run configurations a person would have made. */
export async function furnish(r) {
  const dir = mkdtempSync(join(tmpdir(), 'app-check-page-'))
  cpSync(join(here, 'page'), join(dir, 'page'), { recursive: true })
  const { os, cpu, libc } = r.system
  const npm = process.platform === 'win32' ? ['cmd', ['/c', 'npm']] : ['npm', []]
  await retry(
    3,
    async () => {
      const i = await execute(npm[0], [...npm[1], 'install', '--prefix', join(dir, 'page'), '--no-audit', '--no-fund', '--ignore-scripts', `--os=${os}`, `--cpu=${cpu}`, ...(libc ? [`--libc=${libc}`] : []), `vite@${viteVersion()}`], { ms: 180_000 })
      if (i.code !== 0) throw new Error(i.stderr.slice(-600))
    },
    'fetching Vite'
  )
  // By its bare name: some tars on Windows take `C:` for the name of a computer
  const t = await execute('tar', ['-cf', 'page.tar', 'page'], { cwd: dir })
  if (t.code !== 0) throw new Error(`tar: ${t.stderr}`)
  await r.c.copy(join(dir, 'page.tar'), `${r.home}/release-check/page.tar`)
  // Packed on Windows, a program is no program there until it is told so
  await r.sh(`cd ${quoted(r.project)} && tar -xf ~/release-check/page.tar && find page/node_modules -path '*/bin/*' -type f -exec chmod +x {} + && printf 'page/node_modules\\nout\\n' > .gitignore`)
  const shell = (name, command, more = {}) => ({ id: `user:${name}`, name, type: 'shell', command, ...more })
  // 6 seconds of a test picture with a tone, as a render makes its file: written whole, and with its index in front
  const video = (more, seconds, file) => `mkdir -p out && exec ffmpeg -hide_banner -y ${more}-f lavfi -i testsrc2=size=640x360:rate=30 -f lavfi -i sine=frequency=440 -t ${seconds} -c:v libx264 -preset veryfast -pix_fmt yuv420p -c:a aac ${file}`
  const configs = [
    shell('page', `cd page && exec ${quoted(r.node)} node_modules/vite/bin/vite.js`, { previewUrl: 'http://127.0.0.1:5179/' }),
    shell('render', video('', 6, '-movflags +faststart out/clip.mp4')),
    shell('render slowly', video('-re ', 60, 'out/half.mp4'))
  ]
  const file = join(dir, 'run-configs.json')
  writeFileSync(file, JSON.stringify({ [r.project]: configs }, null, 2))
  await r.c.copy(file, `${r.profile}/run-configs.json`)
}
