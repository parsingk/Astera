#!/usr/bin/env node
// A real Windows that pairs with a real Ubuntu over SSH and works on it (release checks design §5.6). Run by
// .github/workflows/linux-package.yml's `windows-client` job on a Windows runner, in a checkout with this commit built:
//
//   node scripts/release-check/windows.mjs --this <folder with the Host package> [--only W1,W2] [--logs <folder>]
//
// The Ubuntu is a WSL2 distribution with systemd: another kernel and another disk, reached at 127.0.0.1:2222 by Windows'
// own ssh through a Host entry in the runner's ~/.ssh/config. Not at 22: the runner has an sshd of its own there, which
// would answer whenever Ubuntu's does not. The controller is this commit's command line, run on Electron as
// node as the installed `astera` is, on the runner's own profile. The runner is thrown away after.
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { dataOf, errorOf, until } from './answers.mjs'
import { computer, has, is, packageIn } from './computer.mjs'
import { PERSON, execute, quoted, retry, wslMachine } from './machine.mjs'
import { HOME, PROJECT, addAccount, asking, atWork, finished, letGo, logsOf, settle, startJob } from './person.mjs'
import { runScenarios } from './runner.mjs'

export const declared = ['W1', 'W2', 'W3', 'W4', 'W5', 'W6', 'W7', 'W8', 'W9']

const DISTRO = 'Ubuntu-24.04'
const ALIAS = 'release-box'
const NAME = 'ubuntu'
const SSH_PORT = 2222
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

/** This commit's `astera` on this computer. */
function local() {
  const electron = createRequire(import.meta.url)('electron')
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
  return (args, o) => execute(electron, [join('out', 'main', 'cli.js'), ...args], { env, ...o })
}

/** The Ubuntu, with a person, sshd and the Host package under its service. */
async function ubuntu(now) {
  await retry(
    3,
    async () => {
      const r = await execute('wsl', ['--install', '-d', DISTRO, '--no-launch'], { ms: 600_000 })
      if (r.code !== 0 && !(await execute('wsl', ['--list', '--quiet'], { env: { ...process.env, WSL_UTF8: '1' } })).stdout.includes(DISTRO)) throw new Error(`exit ${r.code}: ${r.stdout}${r.stderr}`)
    },
    'the installation of Ubuntu'
  )
  const ssh = join(homedir(), '.ssh')
  mkdirSync(ssh, { recursive: true })
  const key = join(ssh, 'release-check')
  if (!existsSync(key)) await execute('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key])
  appendFileSync(join(ssh, 'config'), `\nHost ${ALIAS}\n  HostName 127.0.0.1\n  Port ${SSH_PORT}\n  User ${PERSON}\n  IdentityFile ~/.ssh/release-check\n`)
  // The check's own logins keep the server's key to themselves: whether Astera knows it is what W1 looks at
  const m = wslMachine({ distro: DISTRO, alias: ALIAS, knownHosts: join(mkdtempSync(join(tmpdir(), 'release-check-')), 'known_hosts') })
  await m.on()
  const pub = await execute('ssh-keygen', ['-y', '-f', key])
  await m.root(`systemctl is-system-running --wait || true
useradd -m -s /bin/bash ${PERSON}
install -d -o ${PERSON} -g ${PERSON} -m 700 ~${PERSON}/.ssh
echo '${pub.stdout.trim()}' > ~${PERSON}/.ssh/authorized_keys
chown ${PERSON}:${PERSON} ~${PERSON}/.ssh/authorized_keys && chmod 600 ~${PERSON}/.ssh/authorized_keys`)
  await retry(3, () => m.root('apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends openssh-server git'), 'apt install of sshd')
  // As a service that is there or not: by default Ubuntu's socket would bring a stopped sshd back at the next knock
  await m.root(`echo 'Port ${SSH_PORT}' > /etc/ssh/sshd_config.d/port.conf
systemctl daemon-reload
systemctl disable --now ssh.socket || true
systemctl enable ssh.service
systemctl restart ssh.service`)
  await m.up()
  const c = computer(m)
  await c.install(now.deb)
  await settle(c, now)
  c.account = await addAccount(c.ask)
  await c.sh('systemctl --user daemon-reload && systemctl --user enable --now astera-runtime && loginctl enable-linger $USER')
  await c.ask(['runtime', 'start'], { ms: 60_000 })
  await c.running(now.version)
  await c.ask(['projects', 'add', '--path', PROJECT])
  return c
}

/** Everything this computer keeps under Astera's profile, by name. */
const onThisDisk = () => {
  const names = []
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      names.push(e.name)
      if (e.isDirectory()) walk(join(dir, e.name))
    }
  }
  const profile = join(process.env.APPDATA, 'astera')
  if (existsSync(profile)) walk(profile)
  return names
}

function scenarios({ now, logs }) {
  const cli = local()
  const far = (args, o) => cli(['--runtime', NAME, ...args], o)
  const ask = asking(far)
  const add = (more) => cli(['runtimes', 'add', '--ssh', ALIAS, '--name', NAME, ...more, '--json'], { ms: 180_000 })
  const hostKeyOf = async (c) => (await c.root('ssh-keygen -l -E sha256 -f /etc/ssh/ssh_host_ed25519_key.pub')).split(/\s+/)[1]
  const files = (verb, ...rest) => ['files', verb, '--root', 'proj', ...rest]
  const git = (verb, ...rest) => ['git', verb, '--root', 'proj', ...rest]
  const there = `cd ${quoted(PROJECT)}`
  const start = (c, name, tasks) => startJob(ask, { name, account: c.account, tasks }).then((j) => j.run)

  return [
    {
      name: `Windows, and ${DISTRO} in WSL2`,
      open: () => ubuntu(now),
      close: (c) => c?.close(),
      dump: async (c) => {
        const text = await logsOf(c)
        if (logs) {
          mkdirSync(logs, { recursive: true })
          writeFileSync(join(logs, 'windows.txt'), text)
        }
        console.log(text)
      },
      scenarios: [
        {
          id: 'W1',
          name: 'a host key nobody knows is refused with its fingerprint, then confirmed and paired',
          run: async (c) => {
            const key = await hostKeyOf(c)
            const e = errorOf(await add(['--full-control']), 'a server with a key nobody confirmed')
            is([e.code, e.exit, e.details?.reason], ['RUNTIME_AUTH_FAILED', 5, 'ssh-host-key-unknown'], 'the refusal')
            has(JSON.stringify(e.details), key, 'the fingerprints offered')
            const r = await add(['--full-control', '--host-key', key])
            const d = dataOf(r, 'runtimes add')
            is([d.name, d.permission], [NAME, 'full-control'], 'the pairing')
            if (/astera-pair:/.test(r.stdout + r.stderr)) throw new Error('the pairing code was printed')
            is((await ask(['projects', 'list'])).projects.map((p) => p.path), [PROJECT], 'the projects')
          }
        },
        {
          id: 'W2',
          name: 'files: read, written, kept from a lost change, renamed by case, deleted and put back',
          run: async (c) => {
            const read = await ask(files('read', '--path', 'README.md'))
            is(read.content, 'first\n', 'README.md')
            // Windows' line ends and a name in Hangul arrive as they were sent
            const text = '하나\r\n둘 "셋" $HOME\r\n'
            await ask(files('write', '--path', '가나 다.txt', '--create', '--text', '-'), { input: text })
            is((await c.sh(`${there} && sha256sum '가나 다.txt'`)).split(' ')[0], sha256(text), 'the bytes on Ubuntu')
            await ask(files('write', '--path', 'README.md', '--expect', read.revision, '--text', '-'), { input: 'second\n' })
            const late = errorOf(await far([...files('write', '--path', 'README.md', '--expect', read.revision, '--text', '-'), '--json'], { input: 'a lost change\n' }), 'a write over a newer file')
            is(late.exit, 6, 'the refusal of a write over a newer file')
            is(await c.sh(`${there} && cat README.md`), 'second', 'README.md on Ubuntu')
            await ask(files('mkdir', '--path', 'Docs'))
            await ask(files('rename', '--path', 'Docs', '--to', 'docs'))
            is(await c.sh(`${there} && ls -d [Dd]ocs`), 'docs', 'the renamed folder')
            const { history } = await ask(files('rm', '--path', '가나 다.txt'))
            is(await c.sh(`${there} && ls '가나 다.txt' 2>/dev/null || true`), '', 'the deleted file')
            await ask(files('restore', '--id', history.id))
            is((await c.sh(`${there} && sha256sum '가나 다.txt'`)).split(' ')[0], sha256(text), 'the file that was put back')
            await c.sh(`${there} && ln -s /etc/passwd out`)
            for (const [path, exit] of [['../../.bashrc', 2], ['/etc/passwd', 2], ['out', 5], ['.git/config', 5]])
              is(errorOf(await far([...files('read', '--path', path), '--json']), `reading ${path}`).exit, exit, `the refusal of ${path}`)
            await c.sh(`${there} && rm out`)
          }
        },
        {
          id: 'W3',
          name: 'Git: the change is seen, staged and committed on Ubuntu, and Windows has no copy',
          run: async (c) => {
            has(JSON.stringify(await ask(git('status'))), 'README.md', 'the changes')
            has(JSON.stringify(await ask(git('diff', '--path', 'README.md', '--side', 'working'))), 'second', 'the diff')
            await ask(git('stage', '--paths', '["README.md"]'))
            await ask(git('commit', '--message', '윈도에서 "고침"'))
            is(await c.sh(`${there} && git log -1 --format='%an|%s' && git show --stat --format= | head -1 | cut -d' ' -f2`), 'Box Person|윈도에서 "고침"\nREADME.md', 'the commit on Ubuntu')
            is(onThisDisk().filter((n) => /README\.md|가나 다/.test(n)), [], 'copies of the project on Windows')
          }
        },
        {
          id: 'W4',
          name: 'a Job made and followed from Windows is done on Ubuntu',
          run: async (c) => {
            const run = await start(c, 'from-windows', [{}, {}])
            await finished(c, ask, run, 'from-windows', 2)
            is(onThisDisk().filter((n) => /from-windows-\d\.txt/.test(n)), [], 'the Job’s files on Windows')
          }
        },
        {
          id: 'W5',
          name: 'the link is lost in the middle of a Job, and nothing else is',
          run: async (c) => {
            const run = await start(c, 'cut', [{ held: 'cut' }])
            await atWork(c, ask, run, 'cut 1')
            await c.root('systemctl stop ssh.service; pkill -KILL -x sshd || true')
            const e = errorOf(await far(['runs', 'get', '--id', run, '--json'], { ms: 180_000 }), 'an ask over a cut link')
            is([e.code, e.exit], ['RUNTIME_OFFLINE', 3], 'the ask over a cut link')
            // This computer does none of it instead: it has no Host of its own, and no file of the Job
            is(errorOf(await cli(['host', 'status', '--json']), 'a Host on Windows').code, 'HOST_NOT_RUNNING', 'the Host on Windows')
            is(onThisDisk().filter((n) => /cut-1\.txt/.test(n)), [], 'the Job’s files on Windows')
            // The work goes on with nobody watching
            await c.root(`touch ${HOME}/release-check/go/cut`)
            await until(
              async () => {
                const log = await c.root(`git -c safe.directory='*' -C ${quoted(PROJECT)} log --all --format=%s`)
                return log.includes('add cut-1.txt') ? { value: true } : { seen: log }
              },
              { what: 'the commit made behind the cut link', ms: 60_000 }
            )
            await c.root('systemctl start ssh.service')
            await c.up()
            await finished(c, ask, run, 'cut', 1)
            const followed = await far(['runs', 'follow', '--id', run], { ms: 60_000 })
            const events = followed.stdout.split('\n').filter((l) => l !== '')
            is([followed.code, new Set(events).size], [0, events.length], 'how the follow ended, and its lines without repeats')
            has(followed.stdout, 'worker_done', 'the followed events')
            // An answer that was lost is asked for again under the same id, and makes nothing twice
            const make = () => ask(['jobs', 'create', '--objective', 'once', '--cwd', PROJECT, '--request-id', 'req_release_check_1'])
            is((await make()).id, (await make()).id, 'the Job of one request asked twice')
            is((await ask(['jobs', 'list'])).jobs.filter((j) => j.objective === 'once').length, 1, 'the Jobs of one request')
          }
        },
        {
          id: 'W6',
          name: 'Ubuntu reboots in the middle of a Job, and the pairing holds',
          run: async (c) => {
            const run = await start(c, 'reboot', [{ held: 'reboot' }, {}])
            await atWork(c, ask, run, 'reboot 1')
            await c.reboot()
            await until(
              async () => {
                const r = await far(['projects', 'list', '--json'], { ms: 60_000 })
                return r.code === 0 ? { value: true } : { seen: r.stdout.slice(0, 300) }
              },
              { what: 'the Runtime after its reboot', ms: 150_000 }
            )
            await atWork(c, ask, run, 'reboot 1', 2)
            await letGo(c, 'reboot')
            await finished(c, ask, run, 'reboot', 2)
          }
        },
        {
          id: 'W7',
          name: 'another host key is refused before anybody signs in',
          run: async (c) => {
            await c.root('rm /etc/ssh/ssh_host_* && ssh-keygen -A > /dev/null && systemctl restart ssh.service')
            const signedIn = () => c.root("journalctl -u ssh --no-pager | grep -c 'Accepted ' || true")
            const before = await signedIn()
            if (!(Number(before) > 0)) throw new Error(`sshd's log names no login at all (${before}), so it would not show one`)
            const e = errorOf(await far(['projects', 'list', '--json'], { ms: 120_000 }), 'a server with another key')
            is([e.code, e.exit, e.details?.reason], ['RUNTIME_IDENTITY_CHANGED', 5, 'ssh-host-key-changed'], 'the refusal')
            is(await signedIn(), before, 'the logins the server took')
          }
        },
        {
          id: 'W8',
          name: 'a read-only pairing reads, and changes nothing',
          run: async (c) => {
            const d = dataOf(await add(['--replace', '--host-key', await hostKeyOf(c)]), 'runtimes add --replace')
            is(d.permission, 'read-only', 'the pairing')
            is((await ask(files('read', '--path', 'README.md'))).content, 'second\n', 'README.md')
            const jobs = (await ask(['jobs', 'list'])).jobs.length
            for (const [what, args] of [
              ['a write', files('write', '--path', 'no.txt', '--create', '--text', 'no')],
              ['a commit', git('commit', '--message', 'no')],
              ['a Job', ['jobs', 'create', '--objective', 'no', '--cwd', PROJECT]]
            ])
              is(errorOf(await far([...args, '--json']), `${what} by a read-only computer`).code, 'RUNTIME_PERMISSION_DENIED', `the refusal of ${what}`)
            is((await ask(['jobs', 'list'])).jobs.length, jobs, 'the Jobs')
            is(await c.sh(`${there} && ls no.txt 2>/dev/null || true`), '', 'the file nobody may write')
          }
        },
        {
          id: 'W9',
          name: 'unpaired on Ubuntu, the next ask is refused',
          run: async (c) => {
            const { clients } = await c.ask(['runtime', 'clients'])
            for (const x of clients) await c.ask(['runtime', 'revoke', '--id', x.clientId])
            is(errorOf(await far(['projects', 'list', '--json']), 'an unpaired computer').code, 'RUNTIME_AUTH_FAILED', 'the refusal')
          }
        }
      ]
    }
  ]
}

if (process.argv[1]?.endsWith('windows.mjs')) {
  // It writes ~/.ssh/config, replaces the host keys of the Ubuntu it finds and pairs from the profile that is there
  if (!process.env.CI) {
    console.error('windows.mjs changes this computer (its ssh configuration, its Ubuntu-24.04, its Astera profile): it runs on a CI runner that is thrown away')
    process.exit(2)
  }
  const opt = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined)
  const groups = scenarios({ now: packageIn(opt('--this')), logs: opt('--logs') })
  const only = opt('--only')?.split(',')
  const chosen = only ? groups.map((g) => ({ ...g, scenarios: g.scenarios.filter((x) => only.includes(x.id)) })) : groups
  process.exit(await runScenarios({ title: 'From Windows to Ubuntu over SSH', declared: only ?? declared, groups: chosen, summary: process.env.GITHUB_STEP_SUMMARY }))
}
