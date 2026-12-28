import { describe, it, expect } from 'vitest'
import { asteraMcpServer, asteraShuttleWarm } from './mcpServer'

const ENV = [
  { name: 'ASTERA_SESSION', value: 'acp_1' },
  { name: 'ASTERA_GATEWAY_TOKEN', value: 'tok' },
  { name: 'ASTERA_PROFILE_DIR', value: 'C:\\p' }
]
const WIN = { platform: 'win32' as const, shuttlePath: 'C:\\Users\\A B\\astera\\bin\\astera.cmd', comSpec: 'C:\\Windows\\System32\\cmd.exe', sessionId: 'acp_1', token: 'tok', profileDir: 'C:\\p' }
const POSIX = { platform: 'linux' as const, shuttlePath: '/Users/a/astera/bin/astera', comSpec: undefined, sessionId: 'acp_1', token: 'tok', profileDir: 'C:\\p' }

describe('asteraMcpServer', () => {
  it('on win32 runs the shuttle through the absolute ComSpec with call, mcp serve, and exactly three env entries', () => {
    expect(asteraMcpServer(WIN)).toEqual({
      name: 'astera',
      command: 'C:\\Windows\\System32\\cmd.exe',
      args: ['/d', '/s', '/c', 'call', 'C:\\Users\\A B\\astera\\bin\\astera.cmd', 'mcp', 'serve'],
      env: ENV
    })
  })

  it('on darwin and linux runs the shuttle itself', () => {
    for (const platform of ['darwin', 'linux'] as const) {
      expect(asteraMcpServer({ ...POSIX, platform })).toEqual({ name: 'astera', command: '/Users/a/astera/bin/astera', args: ['mcp', 'serve'], env: ENV })
    }
  })

  it('refuses what could start anything else', () => {
    expect(asteraMcpServer({ ...WIN, shuttlePath: null })).toBeNull()
    expect(asteraMcpServer({ ...POSIX, shuttlePath: null })).toBeNull()
    expect(asteraMcpServer({ ...POSIX, shuttlePath: 'bin/astera' })).toBeNull()
    expect(asteraMcpServer({ ...WIN, comSpec: undefined })).toBeNull()
    expect(asteraMcpServer({ ...WIN, comSpec: 'cmd.exe' })).toBeNull()
    for (const bad of ['C:\\a&b\\astera.cmd', 'C:\\100%\\astera.cmd', 'C:\\a"b\\astera.cmd', 'astera.cmd']) {
      expect(asteraMcpServer({ ...WIN, shuttlePath: bad })).toBeNull()
    }
  })

  it('never names the app binary', () => {
    for (const a of [WIN, POSIX]) {
      const e = asteraMcpServer(a)!
      expect(e.command).not.toBe(process.execPath)
      for (const arg of e.args) {
        expect(arg.endsWith('.asar')).toBe(false)
        expect(arg.endsWith('index.js')).toBe(false)
      }
    }
  })
})

// Hermes gives a chat's MCP servers 5 s to answer and the shuttle's first start took longer while Hermes started on the same
// disk (measured 2026-12-19): the Host runs it once as such an agent starts, printing its help and touching no Host
describe('asteraShuttleWarm', () => {
  it('runs the shuttle for its help, through the absolute ComSpec on win32 and by itself elsewhere', () => {
    expect(asteraShuttleWarm(WIN)).toEqual({ command: 'C:\\Windows\\System32\\cmd.exe', args: ['/d', '/s', '/c', 'call', 'C:\\Users\\A B\\astera\\bin\\astera.cmd', '--help'] })
    expect(asteraShuttleWarm(POSIX)).toEqual({ command: '/Users/a/astera/bin/astera', args: ['--help'] })
  })
  it('refuses what the MCP entry refuses', () => {
    for (const a of [{ ...WIN, shuttlePath: null }, { ...POSIX, shuttlePath: 'bin/astera' }, { ...WIN, comSpec: 'cmd.exe' }, { ...WIN, shuttlePath: 'C:\\a&b\\astera.cmd' }]) {
      expect(asteraShuttleWarm(a)).toBeNull()
    }
  })
})
