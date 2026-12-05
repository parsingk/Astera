// What Docker Explorer masks (PE-04: "raw inspect에서 환경변수 등 비밀을 제거한다"): every environment value, label
// values and command arguments named like a secret, in inspect and in a listed container's command.
import { describe, it, expect } from 'vitest'

const { MASK, isSecretName, maskInspect, maskCommandLine, maskArgs } = await import('../lib/mask.mjs')

const inspected = () => [
  {
    Id: '0b06a13e5c56',
    Path: 'redis-server',
    Args: ['--requirepass', 'x2', '--api-token=x3', '--appendonly', 'yes'],
    Config: {
      Env: ['POSTGRES_PASSWORD=x', 'PATH=/usr/bin', 'EMPTY=', 'JUSTANAME'],
      Labels: { 'traefik.http.middlewares.auth.basicauth.users': 'u:h', app: 'web' },
      Cmd: ['redis-server', '--requirepass', 'x2', '--api-token=x3'],
      Entrypoint: null,
      Healthcheck: { Test: ['CMD', 'mysqladmin', 'ping', '--password=x4'] }
    }
  }
]

describe('masking', () => {
  it('knows the secret-looking names', () => {
    for (const n of ['POSTGRES_PASSWORD', 'passwd', 'requirepass', 'MYSQL_PWD', 'client_secret', 'api-token', 'apikey', 'Authorization', 'aws_credentials'])
      expect(isSecretName(n), n).toBe(true)
    for (const n of ['app', 'PATH', 'appendonly', 'com.docker.compose.project']) expect(isSecretName(n), n).toBe(false)
  })

  it('masks what inspect would show of a secret', () => {
    const text = JSON.stringify(maskInspect(inspected()))
    for (const leak of ['=x"', 'u:h', '"x2"', 'x3', 'x4', '/usr/bin']) expect(text, leak).not.toContain(leak)
    for (const kept of [`POSTGRES_PASSWORD=${MASK}`, `PATH=${MASK}`, `EMPTY=${MASK}`, '"JUSTANAME"', '"app":"web"', '"--requirepass"', `--api-token=${MASK}`, '"--appendonly","yes"', `--password=${MASK}`])
      expect(text, kept).toContain(kept)
  })

  // Final review I1: shell form puts the whole command in one argument (a Dockerfile `CMD redis-server --requirepass x`,
  // a Compose health check's CMD-SHELL), and a log driver's options can hold a token
  it('masks a secret inside a shell-form command, a CMD-SHELL health check and log driver options', () => {
    const v = [
      {
        Path: '/bin/sh',
        Args: ['-c', 'redis-server --requirepass hunter2'],
        Config: { Cmd: ['/bin/sh', '-c', 'redis-server --requirepass hunter2'], Healthcheck: { Test: ['CMD-SHELL', 'mysqladmin ping --password=hunter3'] } },
        HostConfig: { LogConfig: { Type: 'splunk', Config: { 'splunk-token': 'tok-1', 'splunk-url': 'https://splunk.example' } } }
      }
    ]
    const text = JSON.stringify(maskInspect(v))
    for (const leak of ['hunter2', 'hunter3', 'tok-1']) expect(text, leak).not.toContain(leak)
    expect(text).toContain(`"redis-server --requirepass ${MASK}"`)
    expect(text).toContain(`"mysqladmin ping --password=${MASK}"`)
    expect(text).toContain('"splunk-url":"https://splunk.example"')
    expect(maskArgs(['-c', 'echo --token abc && run'])).toEqual(['-c', `echo --token ${MASK} && run`])
  })

  it('masks a listed command', () => {
    const s = maskCommandLine('"redis-server --requirepass x2 --api-token=x3 --appendonly yes"')
    expect(s).not.toContain('x2')
    expect(s).not.toContain('x3')
    expect(s).toBe(`"redis-server --requirepass ${MASK} --api-token=${MASK} --appendonly yes"`)
    expect(maskCommandLine('"redis-server --requirepass x2"')).toBe(`"redis-server --requirepass ${MASK}"`)
  })

  it('masks the argument after a bare secret flag, not a flag that follows it', () => {
    expect(maskArgs(['--token', 'abc', '--verbose'])).toEqual(['--token', MASK, '--verbose'])
    expect(maskArgs(['--token', '--verbose'])).toEqual(['--token', '--verbose'])
    expect(maskArgs(['-p=x', 'run'])).toEqual(['-p=x', 'run'])
  })

  it('leaves what it does not know alone', () => {
    expect(maskInspect('x')).toBe('x')
    const plain = [{ Id: 'a' }]
    const out = maskInspect(plain)
    expect(out).toEqual(plain)
    expect(out).not.toBe(plain)
    // The input is never changed
    const input = inspected()
    maskInspect(input)
    expect(input[0].Config.Env[0]).toBe('POSTGRES_PASSWORD=x')
  })
})
