import { describe, it, expect } from 'vitest'
import {
  classifySsh,
  destinationError,
  knownHostsLine,
  parseKeyscan,
  parseSshG,
  quoteSh,
  remoteLine,
  SSH_REASON_CODE,
  sshForwardOptions,
  sshOptions,
  sshProgram
} from './sshRoute'

// One generated key each (ssh-keygen -t ed25519 / -t ecdsa), with what `ssh-keygen -lf` says of it.
const ED = 'AAAAC3NzaC1lZDI1NTE5AAAAINDrlqDOMrLWriT3/Oo3ItU+y25NB4MFwl6BR5+V739M'
const ED_FP = 'SHA256:gUvS73naWf3p4Jty+GiqqrdVJBhG7k2ZkbjUWeSAszY'
const EC = 'AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBBEUPSFRW1K7UJrMT9Xcs6s0WKBeWcE3MWEQnXgDvCJc7AQ855HGDCDIxyuBp9cKpNufQ7baO/nDPctAKYeuRwGQ='
const EC_FP = 'SHA256:N0P+qjRRyxrW4PMBUJyseQ087GJNJ++p/HY8ARwnvkw'

describe('sshOptions (managed SSH design §1)', () => {
  const opts = sshOptions({ knownHostsFiles: ['/home/u/.ssh/known_hosts', '/p/runtimes/ssh_known_hosts'], connectTimeoutS: 10 })
  it('sshOptions carries every required option', () => {
    for (const flag of ['-T', '-a', '-x']) expect(opts.filter((o) => o === flag)).toHaveLength(1)
    const o = opts.filter((_, i) => opts[i - 1] === '-o')
    for (const want of [
      'ClearAllForwardings=yes',
      'PermitLocalCommand=no',
      'BatchMode=yes',
      'StrictHostKeyChecking=yes',
      'UpdateHostKeys=no',
      'RemoteCommand=none',
      'ControlMaster=no',
      'ControlPath=none',
      'ServerAliveInterval=15',
      'ServerAliveCountMax=3',
      'ConnectTimeout=10',
      // Before OpenSSH 8.5 it is on by default and writes the server's address into the first known_hosts file, the
      // person's own (final review I-1)
      'CheckHostIP=no',
      'UserKnownHostsFile="/home/u/.ssh/known_hosts" "/p/runtimes/ssh_known_hosts"'
    ])
      expect(o.filter((x) => x === want), want).toHaveLength(1)
    expect(opts.length).toBe(3 + 2 * 13)
  })
  it('a known_hosts path with a space stays one file', () => {
    const o = sshOptions({ knownHostsFiles: ['~/.ssh/known_hosts', 'C:/Users/Jane Doe/AppData/Roaming/astera/runtimes/ssh_known_hosts'], connectTimeoutS: 10 })
    expect(o).toContain('UserKnownHostsFile="~/.ssh/known_hosts" "C:/Users/Jane Doe/AppData/Roaming/astera/runtimes/ssh_known_hosts"')
  })
  it("a backslash or a quote in a path is escaped as ssh's own option parser reads it", () => {
    const o = sshOptions({ knownHostsFiles: ['C:\\Users\\q r\\k', 'a"b'], connectTimeoutS: 10 })
    expect(o).toContain('UserKnownHostsFile="C:\\\\Users\\\\q r\\\\k" "a\\"b"')
  })
})

describe('quoting a remote command for a POSIX shell (managed SSH design §1)', () => {
  it('quoteSh makes every word inert', () => {
    expect(quoteSh("it's $(rm -rf ~) a b")).toBe(`'it'\\''s $(rm -rf ~) a b'`)
    expect(quoteSh('')).toBe(`''`)
    expect(quoteSh('`x` ; y | z & $HOME')).toBe("'`x` ; y | z & $HOME'")
  })
  // Final review I2: the app's command line on Linux is ~/.local/bin/astera, and a quoted ~ is never the home folder.
  it('a program under ~/ starts at the home folder, the rest still inert', () => {
    expect(remoteLine('~/.local/bin/astera', ['version', '--json'])).toBe(`"$HOME"/'.local/bin/astera' 'version' '--json'`)
    expect(remoteLine("~/it's $(x)", [])).toBe(`"$HOME"/'it'\\''s $(x)'`)
    expect(remoteLine('~other/astera', [])).toBe(`'~other/astera'`)
  })
  it('remoteLine quotes the program and every argument', () => {
    expect(remoteLine('/opt/my tools/astera', ['runtime', 'pair', '--name', "Jane's PC"])).toBe(
      `'/opt/my tools/astera' 'runtime' 'pair' '--name' 'Jane'\\''s PC'`
    )
  })
})

describe('destinationError (managed SSH design §1)', () => {
  it('a destination that could be read as an option is refused', () => {
    for (const bad of ['-oProxyCommand=x', '-', 'a b', 'a\nb', 'a\tb', '', 'a\u0000b', 'a\u007fb'])
      expect(destinationError(bad), JSON.stringify(bad)).toMatch(/./)
    for (const ok of ['build-box', 'u@h', 'ssh://u@h:2222', 'u@10.0.0.2', 'h.example.com'])
      expect(destinationError(ok), ok).toBeNull()
  })
})

describe('parseSshG', () => {
  it('ssh -G is read for the host, the user, the port, ProxyJump and the known_hosts files', () => {
    const out = ['user bob', 'hostname build-box', 'port 2222', 'proxyjump jump@j1:2200', 'userknownhostsfile /home/bob/.ssh/known_hosts /home/bob/.ssh/known_hosts2', 'batchmode no', ''].join('\n')
    expect(parseSshG(out)).toEqual({
      hostname: 'build-box',
      user: 'bob',
      port: 2222,
      proxyJump: 'jump@j1:2200',
      proxyCommand: null,
      hostKeyAlias: null,
      knownHostsFiles: ['/home/bob/.ssh/known_hosts', '/home/bob/.ssh/known_hosts2']
    })
  })
  it('reads CRLF output, no ProxyJump, and paths with spaces, which ssh -G prints unquoted', () => {
    const out = ['user u', 'hostname 10.0.0.2', 'port 22', 'proxyjump none', 'userknownhostsfile C:/Users/Jane Doe/.ssh/known_hosts C:/Users/Jane Doe/.ssh/known_hosts2', ''].join('\r\n')
    expect(parseSshG(out)).toEqual({
      hostname: '10.0.0.2',
      user: 'u',
      port: 22,
      proxyJump: null,
      proxyCommand: null,
      hostKeyAlias: null,
      knownHostsFiles: ['C:/Users/Jane Doe/.ssh/known_hosts', 'C:/Users/Jane Doe/.ssh/known_hosts2']
    })
    expect(parseSshG('hostname h\nport 22\nuserknownhostsfile /tmp/a b/known /tmp/c ~/k').knownHostsFiles).toEqual(['/tmp/a b/known', '/tmp/c', '~/k'])
    expect(parseSshG('hostname h\nport 22\nuserknownhostsfile C:\\Users\\q r\\.ssh/known_hosts').knownHostsFiles).toEqual(['C:\\Users\\q r\\.ssh/known_hosts'])
    expect(parseSshG('hostname h\nport 22').proxyJump).toBeNull()
  })
  // Final review I-3 and M-5: a host reached through a ProxyCommand, a key looked up under HostKeyAlias, and no known_hosts
  // of the person's own
  it('reads a ProxyCommand, a HostKeyAlias and UserKnownHostsFile none', () => {
    const g = parseSshG(['hostname 10.1.2.3', 'port 22', 'proxycommand ssh -W %h:%p bastion', 'hostkeyalias box-alias', 'userknownhostsfile none', ''].join('\n'))
    expect(g).toMatchObject({ proxyCommand: 'ssh -W %h:%p bastion', hostKeyAlias: 'box-alias', knownHostsFiles: [] })
    expect(parseSshG('hostname h\nport 22\nproxycommand none\nhostkeyalias none')).toMatchObject({ proxyCommand: null, hostKeyAlias: null })
    expect(parseSshG('hostname h\nport 22')).toMatchObject({ proxyCommand: null, hostKeyAlias: null })
  })
})

// Remote verification design F7: a ProxyCommand of the person's own prints what it likes on ssh's stderr
describe('classifySsh: a secret in what ssh printed', () => {
  const PLANTED = ['ghp_abcdefghijklmnopqrstuvwxyz0123456789', 'sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789', 'hunter2hunter2']
  const lines = [`proxy: token=${PLANTED[0]}`, `proxy: Authorization: Bearer ${PLANTED[1]}`, `proxy: through http://me:${PLANTED[2]}@proxy.corp:8080`]
  it('is hidden in a failure Astera does not know, whose first line is shown', () => {
    for (const [i, line] of lines.entries()) {
      const r = classifySsh({ exitCode: 255, stderr: `${line}\nkex_exchange_identification: Connection closed by remote host\n`, destination: 'build-box' })
      expect(r?.reason, line).toBe('ssh-network')
      expect(r?.message, line).not.toContain(PLANTED[i])
      expect(r?.message, line).toMatch(/^could not reach build-box over SSH: proxy: /)
    }
  })
  it('is nowhere in one it knows', () => {
    const r = classifySsh({ exitCode: 255, stderr: `${lines.join('\n')}\nu@build-box: Permission denied (publickey).\n`, destination: 'build-box' })
    expect(r?.reason).toBe('ssh-auth')
    for (const p of PLANTED) expect(JSON.stringify(r)).not.toContain(p)
  })
  it('leaves what ssh itself says as it is', () => {
    const r = classifySsh({ exitCode: 255, stderr: 'kex_exchange_identification: Connection closed by remote host\n', destination: 'build-box' })
    expect(r?.message).toBe('could not reach build-box over SSH: kex_exchange_identification: Connection closed by remote host')
  })
})

describe('classifySsh: real OpenSSH lines (Ubuntu 22.04 OpenSSH 8.9, Windows OpenSSH 9.5)', () => {
  const at = (stderr: string, exitCode = 255) => classifySsh({ exitCode, stderr, destination: 'build-box' })?.reason ?? null
  it('tells each failure apart', () => {
    expect(at('ssh: Could not resolve hostname nope: Name or service not known\r\n')).toBe('ssh-dns')
    expect(at('ssh: Could not resolve hostname nope: Temporary failure in name resolution\n')).toBe('ssh-dns')
    // Windows says the rest in the system's language; only ssh's own words are read
    expect(at('ssh: Could not resolve hostname nope.invalid: \xbe\xcb\xb7\xc1\xc1\xf8 \xc8\xa3\xbd\xba\xc6\xae\xb0\xa1 \xbe\xf8\xbd\xc0\xb4\xcf\xb4\xd9.\r\n')).toBe('ssh-dns')
    expect(at('ssh: connect to host 10.0.0.9 port 22: Connection refused\n')).toBe('ssh-network')
    expect(at('ssh: connect to host 10.0.0.9 port 22: Connection timed out\n')).toBe('ssh-network')
    expect(at('ssh: connect to host 10.0.0.9 port 22: No route to host\n')).toBe('ssh-network')
    expect(at('ssh: connect to host 10.0.0.9 port 22: Network is unreachable\n')).toBe('ssh-network')
    expect(at('kex_exchange_identification: Connection closed by remote host\nConnection closed by 10.0.0.9 port 22\n')).toBe('ssh-network')
    expect(at('Timeout, server 10.0.0.9 not responding.\n')).toBe('ssh-network')
    expect(at('No ED25519 host key is known for [127.0.0.1]:47822 and you have requested strict checking.\nHost key verification failed.\n')).toBe('ssh-host-key-unknown')
    expect(
      at(
        '@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@\n@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @\n@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@\nIT IS POSSIBLE THAT SOMEONE IS DOING SOMETHING NASTY!\nOffending ED25519 key in /p/runtimes/ssh_known_hosts:1\nHost key for [127.0.0.1]:47822 has changed and you have requested strict checking.\nHost key verification failed.\n'
      )
    ).toBe('ssh-host-key-changed')
    expect(at('u@build-box: Permission denied (publickey,password).\r\n')).toBe('ssh-auth')
    expect(at('Received disconnect from 10.0.0.9 port 22:2: Too many authentication failures\nDisconnected from 10.0.0.9 port 22\n')).toBe('ssh-auth')
    expect(at('channel 0: open failed: administratively prohibited: open failed\nstdio forwarding failed\n')).toBe('ssh-forwarding-refused')
    expect(at('channel 0: open failed: connect failed: Connection refused\nstdio forwarding failed\n')).toBe('gateway-closed')
    expect(at('sh: 1: astera: not found\n', 127)).toBe('not-installed')
    expect(at('bash: line 1: astera: command not found\n', 127)).toBe('not-installed')
    expect(at('bash: line 1: /opt/x/astera: No such file or directory\n', 127)).toBe('not-installed')
    expect(at('', 0)).toBeNull()
    // The program's own failure is its answer to read, not ssh's
    expect(at('{"error":{"code":"FAILED"}}', 1)).toBeNull()
    expect(at('something ssh never said\n')).toBe('ssh-network')
  })
  it('every reason has the code its exit needs', () => {
    expect(SSH_REASON_CODE).toEqual({
      'ssh-missing': 'RUNTIME_OFFLINE',
      'ssh-dns': 'RUNTIME_OFFLINE',
      'ssh-network': 'RUNTIME_OFFLINE',
      'ssh-host-key-unknown': 'RUNTIME_AUTH_FAILED',
      'ssh-host-key-changed': 'RUNTIME_IDENTITY_CHANGED',
      'ssh-auth': 'RUNTIME_AUTH_FAILED',
      'ssh-forwarding-refused': 'RUNTIME_PERMISSION_DENIED',
      'gateway-closed': 'RUNTIME_OFFLINE',
      'not-installed': 'RUNTIME_NOT_FOUND',
      'remote-off': 'RUNTIME_OFFLINE',
      'cli-protocol': 'RUNTIME_PROTOCOL_MISMATCH',
      sandboxed: 'RUNTIME_PERMISSION_DENIED'
    })
  })
  it('a message names the destination, quotes no byte that is not plain text, and says what to do', () => {
    const dns = classifySsh({ exitCode: 255, stderr: 'ssh: Could not resolve hostname nope: \xbe\xcb\n', destination: 'nope' })
    expect(dns?.message).toContain('nope')
    expect(dns?.message).not.toMatch(/[^\x20-\x7e]/)
    expect(classifySsh({ exitCode: 255, stderr: 'u@h: Permission denied (publickey).\n', destination: 'h' })?.message).toMatch(/ssh-agent/)
    expect(classifySsh({ exitCode: 127, stderr: 'sh: 1: astera: not found\n', destination: 'h' })?.message).toMatch(/--remote-command/)
  })
})

describe('host keys from ssh-keyscan (managed SSH design §2)', () => {
  it('keyscan output gives each key and its SHA256 fingerprint', () => {
    const out = `# build-box:22 SSH-2.0-OpenSSH_8.9p1 Ubuntu-3ubuntu0.16\nbuild-box ssh-ed25519 ${ED}\n[build-box]:2222 ecdsa-sha2-nistp256 ${EC}\n\n`
    expect(parseKeyscan(out)).toEqual([
      { type: 'ssh-ed25519', key: ED, fingerprint: ED_FP },
      { type: 'ecdsa-sha2-nistp256', key: EC, fingerprint: EC_FP }
    ])
    expect(parseKeyscan('garbage\nh ssh-ed25519 not*base64\n')).toEqual([])
  })
  it('knownHostsLine writes the host as ssh looks it up', () => {
    expect(knownHostsLine('h', 22, { type: 'ssh-ed25519', key: ED })).toBe(`h ssh-ed25519 ${ED}`)
    expect(knownHostsLine('h', 2222, { type: 'ssh-ed25519', key: ED })).toBe(`[h]:2222 ssh-ed25519 ${ED}`)
  })
})

describe('sshProgram (managed SSH design, constraints)', () => {
  it("Windows' own OpenSSH first, then the name on PATH", () => {
    expect(sshProgram('win32', { SystemRoot: 'C:\\Windows' }, (p) => p === 'C:\\Windows\\System32\\OpenSSH\\ssh.exe', 'ssh')).toBe('C:\\Windows\\System32\\OpenSSH\\ssh.exe')
    expect(sshProgram('win32', { SystemRoot: 'C:\\Windows' }, (p) => p.endsWith('ssh-keyscan.exe'), 'ssh-keyscan')).toBe('C:\\Windows\\System32\\OpenSSH\\ssh-keyscan.exe')
    expect(sshProgram('win32', { SystemRoot: 'C:\\Windows' }, () => false, 'ssh')).toBe('ssh')
    expect(sshProgram('linux', {}, () => true, 'ssh')).toBe('ssh')
    expect(sshProgram('darwin', {}, () => true, 'ssh-keyscan')).toBe('ssh-keyscan')
  })
})

// Remote preview design §7.4: a preview's connection carries one forward, so it cannot clear them; the link's own set
// is not touched (A5)
describe('sshForwardOptions (remote preview design §7.4)', () => {
  const o = { knownHostsFiles: ['/home/u/.ssh/known_hosts', '/p/runtimes/ssh_known_hosts'], connectTimeoutS: 10 }
  const pairs = (argv: string[]): string[] => argv.flatMap((a, i) => (a === '-o' ? [argv[i + 1]] : []))
  it('is the link’s set without the clearing of forwards, plus loopback-only listeners', () => {
    const link = pairs(sshOptions(o))
    const fwd = pairs(sshForwardOptions(o))
    expect(fwd).not.toContain('ClearAllForwardings=yes')
    expect(fwd.some((x) => x.startsWith('ClearAllForwardings'))).toBe(false)
    expect(fwd).toContain('GatewayPorts=no')
    const own = ['GatewayPorts=no', 'ExitOnForwardFailure=no', 'LogLevel=INFO']
    expect(fwd.filter((x) => !own.includes(x))).toEqual(link.filter((x) => x !== 'ClearAllForwardings=yes'))
  })
  it('a forward of the person’s config that cannot bind does not end it, whatever their config says (final review 4)', () => {
    // With `ExitOnForwardFailure yes` in the config and one of their forwards held by their own session, ssh would
    // exit, and the preview would reconnect for ever
    expect(pairs(sshForwardOptions(o))).toContain('ExitOnForwardFailure=no')
  })
  it('says a refused channel and a failed bind whatever log level their config sets (final review 8)', () => {
    // Under `LogLevel QUIET` or `FATAL` the lines the registry reads would never arrive
    expect(pairs(sshForwardOptions(o))).toContain('LogLevel=INFO')
  })
  it('keeps the flags: no terminal, no agent or X11 forwarding', () => {
    expect(sshForwardOptions(o).slice(0, 3)).toEqual(['-T', '-a', '-x'])
  })
  it('leaves the link’s own set as it was', () => {
    expect(pairs(sshOptions(o))).toContain('ClearAllForwardings=yes')
    expect(pairs(sshOptions(o))).not.toContain('GatewayPorts=no')
  })
})
