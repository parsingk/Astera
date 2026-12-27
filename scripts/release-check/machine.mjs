// The computers the release checks work on (release checks design §5.3): a Docker container or a WSL distribution with
// systemd as PID 1 and sshd, reached as a person reaches a server, by ssh. Only `root` and the switching off and on go
// around ssh.
import { spawn } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { until } from './answers.mjs'

export const PERSON = 'box'

/** One word for the shell at the other end. */
export const quoted = (s) => `'${s.replace(/'/g, `'\\''`)}'`

/** Runs a program to its end. `input` is text, or `{ file }` for a file's bytes. */
export const execute = (file, args, { input, ms = 120_000, env, cwd } = {}) =>
  new Promise((resolve, reject) => {
    const child = spawn(file, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, ...(env ? { env } : {}), ...(cwd ? { cwd } : {}) })
    const out = []
    const err = []
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error(`${file} ${args.slice(-1)[0]?.slice(0, 200)} did not end within ${ms / 1000} s: ${Buffer.concat(out).toString().slice(-400)}${Buffer.concat(err).toString().slice(-400)}`))
    }, ms)
    child.stdout.on('data', (d) => out.push(d))
    child.stderr.on('data', (d) => err.push(d))
    child.on('error', (e) => (clearTimeout(timer), reject(e)))
    child.on('close', (code) => (clearTimeout(timer), resolve({ code, stdout: Buffer.concat(out).toString(), stderr: Buffer.concat(err).toString() })))
    // A program that ends before it read its input is judged by how it ended
    child.stdin.on('error', () => {})
    if (input && typeof input === 'object') createReadStream(input.file).pipe(child.stdin)
    else child.stdin.end(input ?? '')
  })

const must = async (ran, what) => {
  const r = await ran
  if (r.code !== 0) throw new Error(`${what}: exit ${r.code}: ${r.stdout.slice(-800)}${r.stderr.slice(-800)}`)
  return r.stdout.trim()
}

/** Tries a step that crosses the network again before it counts as failed, and names it as that. */
export async function retry(times, step, what) {
  for (let i = 1; ; i++) {
    try {
      return await step()
    } catch (e) {
      if (i >= times) throw new Error(`the network step "${what}" failed ${times} times: ${e.message}`)
      await new Promise((r) => setTimeout(r, 5_000 * i))
    }
  }
}

/** `asPerson` makes a command one of the person's own login; a computer whose person is not its account has another. */
export const sshMachine = ({ target, root, off, on, asPerson = (command) => `bash -lc ${quoted(command)}` }) => {
  /** As the person, in a login of its own. `login: false`: a bare `ssh host command`, with the short PATH that gets. */
  const ssh = (command, { login = true, ...o } = {}) => execute('ssh', [...target, login ? asPerson(command) : command], o)
  const up = () => until(async () => ((await ssh('true', { ms: 20_000 })).code === 0 ? { value: true } : { seen: 'no login' }), { what: 'an ssh login', ms: 90_000 })
  return {
    ssh,
    sh: (command, o) => must(ssh(command, o), command),
    /** A script for root's shell, which ends at its first failure. `o` is `{ ms }`: neither kind of machine gives it input. */
    root: (command, o = {}) => must(root(command, o), `as root: ${command}`),
    /** A file of this computer into the person's home there. */
    copy: (from, to) => must(ssh(`mkdir -p "$(dirname ${quoted(to)})" && cat > ${quoted(to)}`, { input: { file: from }, ms: 300_000 }), `copying ${to}`),
    up,
    /** `first` runs once it is on again and before anybody logs in, as root sees it. */
    async reboot(first) {
      await off('clean')
      await on()
      await first?.()
      await up()
    },
    async powerCut(first) {
      await off('cut')
      await on()
      await first?.()
      await up()
    }
  }
}

/** A container of `image` (machine.Dockerfile) that boots systemd. `keyFile`: the private key whose public half it takes. */
export async function dockerMachine({ image, name, keyFile, port }) {
  const docker = (args, o) => must(execute('docker', args, o), `docker ${args[0]}`)
  await docker(['run', '-d', '--name', name, '--hostname', name, '--privileged', '--cgroupns=private', '--tmpfs', '/run', '--tmpfs', '/run/lock', '-p', `127.0.0.1:${port}:22`, image])
  const m = sshMachine({
    target: ['-i', keyFile, '-p', String(port), '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=/dev/null', '-o', 'LogLevel=ERROR', '-o', 'ConnectTimeout=10', `${PERSON}@127.0.0.1`],
    root: (command, { ms = 600_000 } = {}) => execute('docker', ['exec', '-i', name, 'bash', '-euc', command], { ms }),
    // SIGRTMIN+3 (the image's stop signal) is systemd's own shutdown; a kill is the plug pulled
    off: (how) => docker(how === 'clean' ? ['stop', '-t', '60', name] : ['kill', name], { ms: 90_000 }),
    on: () => docker(['start', name])
  })
  await must(execute('docker', ['exec', '-i', name, 'bash', '-euc', `install -d -o ${PERSON} -g ${PERSON} -m 700 ~${PERSON}/.ssh && cat > ~${PERSON}/.ssh/authorized_keys && chown ${PERSON}:${PERSON} ~${PERSON}/.ssh/authorized_keys && chmod 600 ~${PERSON}/.ssh/authorized_keys`], { input: { file: `${keyFile}.pub` } }), 'the key')
  await m.up()
  return { ...m, close: () => docker(['rm', '-f', name]) }
}

/** An installed WSL distribution, reached through a Host entry of ssh's own configuration, as a person on Windows has. A
 *  distribution stops when no `wsl` runs in it, systemd or not, so one is held open while the computer is to be on.
 *  `knownHosts` is where these logins keep the server's key, apart from the person's own file. */
export function wslMachine({ distro, alias, knownHosts }) {
  let held = null
  const on = async () => void (held = spawn('wsl', ['-d', distro, '-u', 'root', '--', 'sleep', 'infinity'], { stdio: 'ignore', windowsHide: true }))
  const off = async () => {
    held?.kill()
    await must(execute('wsl', ['--terminate', distro]), 'wsl --terminate')
  }
  const m = sshMachine({
    target: ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'StrictHostKeyChecking=no', '-o', `UserKnownHostsFile=${knownHosts.replace(/\\/g, '/')}`, '-o', 'LogLevel=ERROR', alias],
    // Through stdin: wsl.exe reads its arguments' $ and quotes itself
    root: (command, { ms = 600_000 } = {}) => execute('wsl', ['-d', distro, '-u', 'root', '--', 'bash', '-eu', '-s'], { ms, input: `${command}\n` }),
    off,
    on
  })
  return { ...m, on, close: off }
}
