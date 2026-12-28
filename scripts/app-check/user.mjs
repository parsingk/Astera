// A remote that is somebody's own computer (remote verification design §5.2): a user's sshd, and this commit's command line
// on a profile and in a home of its own, started by hand and by no service. The macOS runner is one to itself, since it has
// no Linux beside it; what is looked at there is the app.
import { mkdtempSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir, userInfo } from 'node:os'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { computer } from '../release-check/computer.mjs'
import { execute, quoted, sshMachine } from '../release-check/machine.mjs'
import { addAccount, projectOf, settle } from '../release-check/person.mjs'
import { reached, sshKey } from './remote.mjs'

/** `target`: how ssh reaches it. `home`: the person's home there. `cli`: what runs `astera` there, as shell words. */
export async function userRemote({ target, home, cli, node, path, hostKeyFile, alias, port, key, user, system }) {
  const env = `${home}/env.sh`
  const m = {
    ...sshMachine({ target, asPerson: (command) => `. ${quoted(env)} && cd ~ && bash -c ${quoted(command)}` }),
    home,
    astera: `${home}/bin/astera`,
    close: async () => {}
  }
  const bare = async (command) => {
    const r = await execute('ssh', [...target, command])
    if (r.code !== 0) throw new Error(`${command}: ${r.stderr}`)
    return r.stdout.trim()
  }
  await bare(`rm -rf ${quoted(home)} && mkdir -p ${quoted(`${home}/bin`)}
cat > ${quoted(env)} <<'END'
for v in $(env | grep -o '^\\(ASTERA\\|CLAUDE\\|CODEX\\|ELECTRON\\)_[A-Z_]*'); do unset "$v"; done
unset DISPLAY WAYLAND_DISPLAY WSLENV
export HOME=${quoted(home)} ASTERA_PROFILE_DIR=${quoted(`${home}/profile`)} PATH=${quoted(`${home}/.local/bin:${path}`)}
END
printf '#!/bin/bash\\n. %s\\nexec %s "$@"\\n' ${quoted(quoted(env))} ${quoted(cli)} > ${quoted(m.astera)}
chmod +x ${quoted(m.astera)}`)
  const c = computer(m)
  await settle(m, { node })
  const account = await addAccount(c.ask, home)
  await c.ask(['runtime', 'start'], { ms: 60_000 })
  await c.ask(['projects', 'add', '--path', projectOf(m)])
  return reached(c, {
    alias,
    account,
    port,
    key,
    user,
    home,
    project: projectOf(m),
    remoteCommand: m.astera,
    profile: `${home}/profile`,
    ...(system ? { system } : {}),
    hostKey: async () => (await bare(`ssh-keygen -l -E sha256 -f ${quoted(hostKeyFile)}`)).split(/\s+/)[1],
    logs: async () =>
      (await m.ssh('for f in host/host.log host/host-stderr.log; do echo "== $f"; tail -n 200 "$ASTERA_PROFILE_DIR/$f" 2>&1; done; echo "== agent.log"; tail -n 80 ~/release-check/agent.log 2>&1; ps -u "$(id -u)" -o pid,ppid,etime,args | cut -c1-180')).stdout,
    async down() {
      await c.ask(['runtime', 'stop']).catch(() => {})
      await c.ask(['host', 'stop']).catch(() => {})
    }
  })
}

/** This Mac, to itself. */
export async function thisMac({ alias, port }) {
  const key = await sshKey()
  const dir = mkdtempSync(join(tmpdir(), 'app-check-sshd-'))
  await execute('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', join(dir, 'host')])
  writeFileSync(
    join(dir, 'config'),
    `Port ${port}\nListenAddress 127.0.0.1\nHostKey ${dir}/host\nPidFile ${dir}/pid\nAuthorizedKeysFile ${key}.pub\nPasswordAuthentication no\nKbdInteractiveAuthentication no\nUsePAM no\nStrictModes no\n`
  )
  const started = await execute('/usr/sbin/sshd', ['-f', join(dir, 'config'), '-E', join(dir, 'log')])
  if (started.code !== 0) throw new Error(`sshd: ${started.stderr}`)
  const electron = createRequire(join(process.cwd(), 'package.json'))('electron')
  const target = ['-i', key, '-p', String(port), '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=/dev/null', '-o', 'LogLevel=ERROR', '127.0.0.1']
  return userRemote({
    target,
    home: join(homedir(), 'app-check-remote'),
    cli: `env ELECTRON_RUN_AS_NODE=1 ${quoted(electron)} ${quoted(join(process.cwd(), 'out', 'main', 'cli.js'))}`,
    node: process.execPath,
    path: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin',
    hostKeyFile: join(dir, 'host.pub'),
    alias,
    port,
    key,
    user: userInfo().username,
    system: { os: 'darwin', cpu: process.arch }
  })
}
