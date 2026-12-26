#!/usr/bin/env node
// The Host package's life on a computer with systemd, and the last release's records in this one (release checks design
// §5.4, §5.5). Run by .github/workflows/linux-package.yml's `service` job on a machine with Docker:
//
//   node scripts/release-check/service.mjs --this <folder> --next <folder> --image <image> [--on <its system>] [--only L1,L2] [--logs <folder>]
//
// `this` holds the release's own packages, `next` the same commit built one patch higher. The commands are the ones
// docs/remote-runtime.md gives, in its order, so that the page is tried as well.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dataOf, until } from './answers.mjs'
import { computer, has, is, packageIn, wait } from './computer.mjs'
import { PERSON, dockerMachine, execute, quoted } from './machine.mjs'
import { HOME, PORT, PROJECT, addAccount, atWork, finished, holdAgain, letGo, logsOf, settle, startJob, tasksOf } from './person.mjs'
import { records, refused } from './records.mjs'
import { runScenarios } from './runner.mjs'

export const declared = ['L1', 'L2', 'L2b', 'L3', 'L4', 'L5', 'L6', 'L7', 'L8', 'L9', 'L10', 'L11', 'M1', 'M2', 'M3']

/** A paired computer's place, played by another profile on the same machine: enough to see that a pairing is kept. */
const pairedOn = (c) => (args, o) => c.ssh(['env', `ASTERA_PROFILE_DIR=${HOME}/paired`, 'astera', ...args].map(quoted).join(' '), o)

const HANDED_OVER = 'systemctl --user daemon-reload && systemctl --user enable --now astera-runtime'

/** The deb on a server, from its install to its removal. L7 follows L9: a change at once needs an older version to
 *  change from, which the restore leaves. */
function theDeb({ now, next, box, dump }) {
  const s = { account: '', upgrade: '' }
  const start = (c, name, tasks) => startJob(c.ask, { name, account: s.account, tasks }).then((j) => j.run)
  return {
    name: 'the deb and its service',
    open: () => box('deb'),
    close: (c) => c?.close(),
    dump: dump('deb'),
    scenarios: [
      {
        id: 'L1',
        name: 'the deb installs and starts nothing',
        run: async (c) => {
          await c.install(now.deb)
          is(await c.sh('readlink -f /usr/bin/astera'), '/opt/astera-host/bin/astera', 'the command')
          is([(await c.ssh('systemctl --user is-enabled astera-runtime')).stdout.trim(), await c.unit('ActiveState')], ['disabled', 'inactive'], 'the unit')
          const { install } = await c.status()
          is([install.kind, install.version], ['host-package', now.version], 'the install')
          is((await c.ssh('pgrep -af /opt/astera-host/')).stdout, '', 'what of Astera runs')
        }
      },
      {
        id: 'L2',
        name: 'the service is turned on, then the Runtime, and the Host is the service’s',
        run: async (c) => {
          await settle(c, now)
          s.account = await addAccount(c.ask)
          is((await c.check('service')).code, 'service.notEnabled', 'the service check before')
          await c.sh(HANDED_OVER)
          is((await c.check('service')).code, 'service.noLinger', 'the service check with no lingering')
          await c.sh('loginctl enable-linger $USER')
          is((await c.ask(['runtime', 'start'], { ms: 60_000 })).startedByService, true, 'whether the service started the Host')
          await c.running(now.version)
          await c.owned()
          await c.ask(['projects', 'add', '--path', PROJECT])
          const odd = (await c.status()).checks.filter((k) => ['terminal', 'settings', 'accounts', 'agents', 'service', 'port', 'version'].includes(k.id) && k.status !== 'ok')
          is(odd, [], 'the checks that are not ok')
          const { pairing } = await c.ask(['runtime', 'pair', '--full-control', '--name', 'desk'])
          dataOf(await pairedOn(c)(['runtimes', 'add', '--pair', '-', '--name', 'here', '--json'], { input: pairing }), 'pairing')
        }
      },
      {
        id: 'L3',
        name: 'it stays after the last logout',
        run: async (c) => {
          const pid = await c.hostPid()
          const sessions = () => c.root(`loginctl show-user ${PERSON} -p State --value`)
          await until(
            async () => {
              const state = await sessions()
              return state === 'lingering' ? { value: true } : { seen: state }
            },
            { what: 'the last session ending', ms: 30_000 }
          )
          // logind ends what a user left running ten seconds after the last logout (UserStopDelaySec), unless they linger
          await wait(15_000)
          is(await sessions(), 'lingering', 'the person with nobody logged in')
          has(await c.root('ss -Hltn'), `:${PORT}`, 'what listens with nobody logged in')
          is(await c.hostPid(), pid, 'the Host after a logout')
        }
      },
      {
        id: 'L4',
        name: 'a Host and a serve that are killed come back, and the Job at work ends',
        run: async (c) => {
          const run = await start(c, 'crash', [{ held: 'crash' }])
          await atWork(c, c.ask, run, 'crash 1')
          const first = await c.hostPid()
          await c.sh(`kill -9 ${first}`)
          const second = await c.running(now.version, first)
          await c.owned()
          await atWork(c, c.ask, run, 'crash 1', 2)
          await c.sh(`kill -9 ${await c.unit('MainPID')}`)
          await c.running(now.version, second)
          await c.owned()
          await atWork(c, c.ask, run, 'crash 1', 3)
          await letGo(c, 'crash')
          await finished(c, c.ask, run, 'crash', 1)
        }
      },
      {
        id: 'L5',
        name: 'a reboot, and a power cut, in the middle of a Job',
        run: async (c) => {
          const before = await c.identity()
          const withNobody = () =>
            until(
              async () => {
                const t = await c.root('ss -Hltn')
                return t.includes(`:${PORT}`) ? { value: true } : { seen: t }
              },
              { what: 'the Runtime with nobody logged in', ms: 120_000 }
            )
          for (const how of ['reboot', 'powerCut']) {
            const run = await start(c, how, [{ held: how }, {}])
            await atWork(c, c.ask, run, `${how} 1`)
            await c[how](withNobody)
            await c.running(now.version)
            await c.owned()
            is(await c.identity(), before, `who the Runtime is after a ${how}`)
            await atWork(c, c.ask, run, `${how} 1`, 2)
            await letGo(c, how)
            await finished(c, c.ask, run, how, 2)
          }
          dataOf(await pairedOn(c)(['--runtime', 'here', 'projects', 'list', '--json']), 'the paired computer')
        }
      },
      {
        id: 'L6',
        name: 'a newer deb, changed to when the work is done',
        run: async (c) => {
          const run = (s.upgrade = await start(c, 'upgrade', [{ held: 'up-1' }, { held: 'up-2' }]))
          await atWork(c, c.ask, run, 'upgrade 1')
          const old = await c.hostPid()
          await c.install(next.deb)
          is([await c.hostPid(), (await c.status()).hostVersion], [old, now.version], 'the Host after the install')
          const w = await c.ask(['runtime', 'update'])
          is(w.state, 'waiting', 'the change')
          has(JSON.stringify(w.working), 'upgrade', 'what it waits for')
          await letGo(c, 'up-1')
          await c.running(next.version, old)
          await c.owned()
          is([await c.unit('ActiveState'), (await c.check('version')).status], ['active', 'ok'], 'the service and the version check')
          await atWork(c, c.ask, run, 'upgrade 2')
          const [one, two] = await tasksOf(c.ask, run)
          is([one.status, two.status], ['completed', 'dispatched'], 'the Tasks')
          is(await c.sh(`grep -c ' ${one.id} started ' ~/release-check/agent.log`), '1', 'the starts of the Task that was waited for')
          await letGo(c, 'up-2')
          await finished(c, c.ask, run, 'upgrade', 2)
        }
      },
      { id: 'L8', name: 'the older deb over it does not start, and the service stays down', run: (c) => refused(c, { older: now, newer: next }) },
      {
        id: 'L9',
        name: 'the copy from before is put back',
        run: async (c) => {
          await holdAgain(c, 'up-2')
          const { copies } = await c.ask(['runtime', 'restore'])
          const copy = copies.find((x) => x.writtenBy === now.version)
          if (!copy) throw new Error(`no copy of what ${now.version} wrote: ${JSON.stringify(copies)}`)
          is((await c.ask(['runtime', 'restore', '--copy', copy.name])).restored, copy.name, 'the copy')
          await c.sh('systemctl --user start astera-runtime')
          await c.running(now.version)
          await c.owned()
          // The copy is of the moment the newer version first started: the first Task had ended, the second had not
          const [one, two] = await tasksOf(c.ask, s.upgrade)
          if (one.status !== 'completed' || two.status === 'completed') throw new Error(`the Tasks after the restore: ${one.status}, ${two.status}`)
          await letGo(c, 'up-2')
          await finished(c, c.ask, s.upgrade, 'upgrade', 2)
        }
      },
      {
        id: 'L7',
        name: 'a newer deb, changed to at once',
        run: async (c) => {
          const run = await start(c, 'at-once', [{ held: 'at-once' }])
          await atWork(c, c.ask, run, 'at-once 1')
          const old = await c.hostPid()
          await c.install(next.deb)
          is((await c.ask(['runtime', 'update', '--now'], { ms: 180_000 })).state, 'changed', 'the change')
          await c.running(next.version, old)
          await c.owned()
          await atWork(c, c.ask, run, 'at-once 1', 2)
          await letGo(c, 'at-once')
          await finished(c, c.ask, run, 'at-once', 1)
        }
      },
      {
        id: 'L10',
        name: 'removed as the page says, and installed again',
        run: async (c) => {
          const before = await c.identity()
          // The person's: the project, its worktrees and the profile's own files. A Host writes its logs as it leaves
          const kept = () =>
            c.sh(
              `cd ~ && { git -C ${quoted(PROJECT)} log --all --format=%H; git -C ${quoted(PROJECT)} worktree list; find .config/astera -type f \\( -name 'accounts.json' -o -name 'app-settings.json' -o -name 'orchestration.json' -o -name 'remote-*.json' \\) -exec sha256sum {} +; }`
            )
          const running = async () => (await c.ssh('pgrep -af /opt/astera-host/')).stdout
          has(await running(), 'out/main/host.js', 'what of Astera runs before')
          await c.sh('systemctl --user disable --now astera-runtime')
          await c.sh('astera host stop')
          is(await running(), '', 'what of Astera runs')
          const there = await kept()
          await c.root('DEBIAN_FRONTEND=noninteractive apt-get remove -y astera-host')
          is(await c.root('ls -d /opt/astera-host /usr/bin/astera /usr/lib/systemd/user/astera-runtime.service 2>/dev/null || true'), '', 'what the package left')
          is(await kept(), there, 'the person’s files')
          await c.install(next.deb)
          await c.sh(HANDED_OVER)
          await c.running(next.version)
          await c.owned()
          is(await c.identity(), before, 'who the Runtime is')
        }
      }
    ]
  }
}

/** What `runtimes add --ssh --start` leaves on a server whose service is off. */
const theSshCommand = ({ now, box, dump }) => ({
  name: 'a Host an ssh command started',
  open: () => box('ssh'),
  close: (c) => c?.close(),
  dump: dump('ssh'),
  scenarios: [
    {
      id: 'L2b',
      name: 'the next steps of `runtimes add --ssh --start` hand its Host to the service',
      run: async (c) => {
        await c.install(now.deb)
        await settle(c, now)
        await addAccount(c.ask)
        const started = dataOf(await c.ssh('astera runtime start --json --listen 127.0.0.1', { login: false }), 'runtime start')
        is(started.startedByService, undefined, 'whether the service started the Host')
        const first = await c.hostPid()
        if ((await c.pathOf(first)).includes('.local/bin')) throw new Error('the ssh command had the login PATH, so this would show nothing')
        is((await c.check('agents')).code, 'agents.hidden', 'the agents check')
        // The two lines src/cli/runtimesSsh.ts gives
        await c.sh('astera host stop')
        await c.sh('systemctl --user enable --now astera-runtime')
        await c.running(now.version, first)
        await c.owned()
        is((await c.check('agents')).status, 'ok', 'the agents check after')
      }
    }
  ]
})

const theTarball = ({ now, next, box, dump }) => ({
  name: 'the tarball, with no root',
  open: () => box('tarball'),
  close: (c) => c?.close(),
  dump: dump('tarball'),
  scenarios: [
    {
      id: 'L11',
      name: 'the tarball in a home folder: its unit, a reboot, a newer one beside it',
      run: async (c) => {
        await settle(c, now)
        const unpack = async (p) => {
          await c.copy(p.tarball, `${HOME}/release-check/p.tar.gz`)
          await c.sh(`mkdir -p ~/.local/opt && tar -xzf ~/release-check/p.tar.gz -C ~/.local/opt && ln -sfn ~/.local/opt/${p.folder}/bin/astera ~/.local/bin/astera`)
        }
        await unpack(now)
        await addAccount(c.ask)
        await c.sh(`mkdir -p ~/.config/systemd/user && cp ~/.local/opt/${now.folder}/share/systemd/astera-runtime.service ~/.config/systemd/user/`)
        await c.sh(`${HANDED_OVER} && loginctl enable-linger $USER`)
        is((await c.ask(['runtime', 'start'], { ms: 60_000 })).startedByService, true, 'whether the service started the Host')
        await c.running(now.version)
        await c.owned()
        await c.reboot()
        const pid = await c.running(now.version)
        await c.owned()
        await unpack(next)
        is((await c.ask(['runtime', 'update'], { ms: 180_000 })).state, 'changed', 'the change')
        await c.running(next.version, pid)
        await c.owned()
      }
    }
  ]
})

if (process.argv[1]?.endsWith('service.mjs')) {
  const opt = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined)
  const work = mkdtempSync(join(tmpdir(), 'release-check-'))
  const keyFile = join(work, 'key')
  await execute('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', keyFile])
  let port = 2300
  const d = {
    now: packageIn(opt('--this')),
    next: packageIn(opt('--next')),
    work,
    box: async (name) => computer(await dockerMachine({ image: opt('--image'), name: `release-check-${name}`, keyFile, port: ++port })),
    dump: (name) => async (c) => {
      const text = await logsOf(c)
      if (opt('--logs')) {
        mkdirSync(opt('--logs'), { recursive: true })
        writeFileSync(join(opt('--logs'), `${name}.txt`), text)
      }
      console.log(text)
    }
  }
  const groups = [theDeb(d), theSshCommand(d), theTarball(d), records(d)]
  const only = opt('--only')?.split(',')
  const chosen = only ? groups.map((g) => ({ ...g, scenarios: g.scenarios.filter((x) => only.includes(x.id)) })).filter((g) => g.scenarios.length > 0) : groups
  process.exit(await runScenarios({ title: `The Host package on ${opt('--on') ?? opt('--image')}`, declared: only ?? declared, groups: chosen, summary: process.env.GITHUB_STEP_SUMMARY }))
}
