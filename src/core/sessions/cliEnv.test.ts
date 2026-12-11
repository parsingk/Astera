import { describe, it, expect } from 'vitest'
import { cliEnvFor, MANAGED_ENV_KEYS } from './cliEnv'
import { makeDescriptors } from '../providers/descriptor'
import type { Account } from '../types'

const descriptors = makeDescriptors('win32')
const account = (configDir: string): Account =>
  ({ id: 'acc', label: 'x', configDir, color: '#fff', createdAt: '2026-07-20T00:00:00Z', provider: 'codex' }) as Account

describe('cliEnvFor', () => {
  it('sets CODEX_HOME to a managed dir and drops the app-managed keys', () => {
    const env = cliEnvFor({
      base: { PATH: 'p', ASTERA_SESSION: 's', CODEX_HOME: 'old' },
      account: account('C:/accounts/a1'),
      descriptor: descriptors.codex,
      homeDir: 'C:/Users/me'
    })
    expect(env.CODEX_HOME).toBe('C:/accounts/a1')
    expect(env.PATH).toBe('p')
    for (const k of MANAGED_ENV_KEYS) expect(k in env).toBe(false)
  })
  it('leaves the ambient dir to the CLI by deleting the variable', () => {
    const env = cliEnvFor({
      base: { CODEX_HOME: 'stale' },
      account: account('C:/Users/me/.codex'),
      descriptor: descriptors.codex,
      homeDir: 'C:/Users/me'
    })
    expect('CODEX_HOME' in env).toBe(false)
  })
})

// Agent Control Plane release 2 (final review M1): an app started from inside a session must not hand that session's
// Gateway token on to every session it starts
describe('cliEnvFor, the Gateway variables', () => {
  it('drops an inherited Gateway token and grant', () => {
    expect(MANAGED_ENV_KEYS).toEqual(expect.arrayContaining(['ASTERA_GATEWAY_TOKEN', 'ASTERA_GATEWAY_GRANT', 'ASTERA_LOOPBACK']))
  })
})

// S5b Task 4 (ruling R4): an agent terminal's status file is Astera's own, so no session inherits it; the agents' own
// variables a terminal session sets for itself (AGY_CLI_OSC7501, OPENCODE_CONFIG_DIR, OPENCODE_PERMISSION) are a person's
// to set too, so every other session keeps the value it inherits
describe('cliEnvFor, the agent terminal variables', () => {
  it("drops an inherited agent status path and keeps the agents' own variables", () => {
    const env = cliEnvFor({
      base: { PATH: 'p', ASTERA_AGENT_STATUS_OUT: '/parent/status.json', AGY_CLI_OSC7501: 'on', OPENCODE_CONFIG_DIR: '/home/me/oc', OPENCODE_PERMISSION: '{}' },
      account: account('C:/accounts/a1'),
      descriptor: descriptors.codex,
      homeDir: 'C:/Users/me'
    })
    expect(env).not.toHaveProperty('ASTERA_AGENT_STATUS_OUT')
    expect(env).toMatchObject({ AGY_CLI_OSC7501: 'on', OPENCODE_CONFIG_DIR: '/home/me/oc', OPENCODE_PERMISSION: '{}' })
  })

  // S5b Task 11 fix B: on Windows an agy session's statusLine finds its capture script and node through these two, which
  // are Astera's own as the status path is
  it("drops an inherited agy capture script and node folder", () => {
    const env = cliEnvFor({
      base: { PATH: 'p', ASTERA_AGY_CAPTURE: 'C:/parent/astera-agy-status.cjs', ASTERA_AGY_NODE_DIR: 'C:/parent/node' },
      account: account('C:/accounts/a1'),
      descriptor: descriptors.codex,
      homeDir: 'C:/Users/me'
    })
    expect(env).not.toHaveProperty('ASTERA_AGY_CAPTURE')
    expect(env).not.toHaveProperty('ASTERA_AGY_NODE_DIR')
    expect(env.PATH).toBe('p')
  })
})
