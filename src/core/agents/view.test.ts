import { afterEach, describe, it, expect } from 'vitest'
import { agentDetail, agentRows, findAgent } from './view'
import { BUILTIN_CATALOG } from './catalog'
import { ROLES } from './types'
import type { ExternalReviewer } from '../settings/externalReviewers'
import { declaredAgentsOf, setDeclaredAgents } from './declared'

const AGY: ExternalReviewer = { id: 'ext_0a1b2c3d', name: 'Antigravity', command: 'agy', args: ['acp'], preset: 'antigravity' }
const CUSTOM: ExternalReviewer = { id: 'ext_00c0ffee', name: 'My agent', command: '/opt/x', args: ['--acp'] }
const rows = (accounts: { id: string; provider: 'claude' | 'codex' }[] = [], registrations: ExternalReviewer[] = []) =>
  agentRows({ accounts, registrations, platform: 'win32', trusted: new Set() })

describe('agentRows', () => {
  it('lists every catalog entry in catalog order with no instances when nothing is added', () => {
    const r = rows()
    expect(r.map((x) => x.agentId)).toEqual(BUILTIN_CATALOG.map((e) => e.id))
    expect(r).toHaveLength(12)
    for (const row of r) expect(row.instances, row.agentId).toEqual([])
  })

  it('says why a row with no instance can take no role: no account for a native agent, no registration for an ACP one', () => {
    const r = rows()
    for (const row of r)
      for (const role of ROLES) {
        const a = row.roles[role]
        expect(a.eligible, `${row.agentId} ${role}`).toBe(false)
        expect(a.reason, `${row.agentId} ${role}`).toContain(row.kind === 'native' ? 'AUTH_REQUIRED' : 'NOT_REGISTERED')
      }
    // The statuses stay the catalog's: an unknown is never shown as supported
    const claude = r.find((x) => x.agentId === 'claude')!
    expect(claude.roles.worker.status).toBe('supported')
    const agy = r.find((x) => x.agentId === 'google-antigravity')!
    expect(agy.roles.worker.status).toBe('supported')
    // It runs `astera run create` from its own terminal session: unverified, contract tests only (its app-started run waits for its quota reset)
    expect(agy.roles.coordinator.status).toBe('unverified')
  })

  it('gives claude one account instance for one Claude account, and its roles from the resolver', () => {
    const r = rows([{ id: 'acc_1', provider: 'claude' }])
    const claude = r.find((x) => x.agentId === 'claude')!
    expect(claude.instances).toEqual([{ kind: 'account', provider: 'claude', accountIds: ['acc_1'] }])
    for (const role of ROLES) expect(claude.roles[role]).toEqual({ role, eligible: true, status: 'supported' })
    expect(r.find((x) => x.agentId === 'codex')!.instances).toEqual([])
  })

  it('holds every account of a provider in its one instance', () => {
    const r = rows([
      { id: 'acc_1', provider: 'codex' },
      { id: 'acc_2', provider: 'claude' },
      { id: 'acc_3', provider: 'codex' }
    ])
    expect(r.find((x) => x.agentId === 'codex')!.instances).toEqual([{ kind: 'account', provider: 'codex', accountIds: ['acc_1', 'acc_3'] }])
  })

  it("puts a registration of agy acp under google-antigravity, carrying its command and arguments", () => {
    const r = rows([], [{ id: 'ext_0a1b2c3d', name: 'Antigravity', command: 'agy', args: ['acp'] }])
    const agy = r.find((x) => x.agentId === 'google-antigravity')!
    expect(agy.instances).toEqual([{ kind: 'external', id: 'ext_0a1b2c3d', name: 'Antigravity', command: 'agy', args: ['acp'], preset: 'antigravity', trusted: false, env: [] }])
    expect(agy.roles.worker).toEqual({ role: 'worker', eligible: true, status: 'supported' })
    expect(agy.roles.reviewer).toEqual({ role: 'reviewer', eligible: true, status: 'unverified' })
    expect(agy.roles.coordinator).toMatchObject({ role: 'coordinator', eligible: true, status: 'unverified' })
    expect(r.filter((x) => x.agentId.startsWith('custom.'))).toEqual([])
  })

  it('gives an entry with two registrations two external instances', () => {
    const second = { ...AGY, id: 'ext_11111111', name: 'Antigravity 2' }
    const agy = rows([], [AGY, second]).find((x) => x.agentId === 'google-antigravity')!
    expect(agy.instances.map((i) => (i.kind === 'external' ? i.id : null))).toEqual(['ext_0a1b2c3d', 'ext_11111111'])
  })

  it('lists a registration that matches no preset as custom.<ext id> after the catalog, every role unverified but coordinator', () => {
    const r = rows([], [CUSTOM])
    expect(r).toHaveLength(13)
    const custom = r[12]
    expect(custom).toMatchObject({ agentId: 'custom.ext_00c0ffee', name: 'My agent', kind: 'acp', source: 'custom', stage: 'preview' })
    expect(custom.instances).toEqual([{ kind: 'external', id: 'ext_00c0ffee', name: 'My agent', command: '/opt/x', args: ['--acp'], trusted: false, env: [] }])
    expect(custom.roles.worker.status).toBe('unverified')
    expect(custom.roles.reviewer.status).toBe('unverified')
    expect(custom.roles.coordinator.status).toBe('unsupported')
    expect(custom.roles.interactive.status).toBe('unverified')
  })

  it('an ACP row carries its chat coordinator admission, a native row none', () => {
    const r = agentRows({ accounts: [{ id: 'acc_c1', provider: 'claude' }], registrations: [{ id: 'ext_0123abcd', name: 'Gemini', command: 'gemini', args: ['--acp'], preset: 'gemini' }], platform: 'win32', trusted: new Set(['ext_0123abcd']) })
    expect(r.find((x) => x.agentId === 'gemini-cli')!.chatCoordinator).toEqual({ role: 'coordinator', eligible: true, status: 'unverified' })
    expect(r.find((x) => x.agentId === 'opencode')!.chatCoordinator).toMatchObject({ role: 'coordinator', eligible: false, status: 'unverified', reason: expect.stringContaining('NOT_REGISTERED') })
    expect(r.find((x) => x.agentId === 'claude')).not.toHaveProperty('chatCoordinator')
  })

  it('carries the catalog notice of a preview or legacy agent', () => {
    const r = rows()
    expect(r.find((x) => x.agentId === 'gemini-cli')!.notice).toContain('Antigravity CLI is the successor')
    expect('notice' in r.find((x) => x.agentId === 'claude')!).toBe(false)
  })

  it('never carries a variable value: an instance holds only the names and whether each is secret', () => {
    const withEnv: ExternalReviewer = { ...CUSTOM, env: [{ name: 'SECRET', secret: false, value: 'x-value-1' }] }
    const custom = rows([], [withEnv]).at(-1)!
    expect(JSON.stringify(custom)).not.toContain('x-value-1')
  })
})

// Provider plugin SDK §7: the agents plugins declare are rows after the built-in ones, before the custom ones
describe('agentRows, declared agents', () => {
  const mock = { id: 'mock', name: 'Mock Agent', publisher: 'Acme', command: 'mock-agent', roles: ['interactive', 'worker'], acp: { args: ['acp'] } }
  const echo = { id: 'echo', name: 'Echo', publisher: 'Acme', script: 'dist/echo.mjs', roles: ['interactive'], acp: { args: [] } }
  const plugin = (over: Record<string, unknown> = {}) => ({
    id: '@acme/mock-agents', displayName: 'Mock Agents', enabled: true, status: 'ready', dir: '/p/m', installedAt: 1,
    permissions: ['agents.register'], contributes: { commands: [], panels: [], agents: [mock] }, ...over
  })
  const MOCK_REG: ExternalReviewer = { id: 'ext_0000beef', name: 'Mock (work)', command: '', args: [], plugin: '@acme/mock-agents:mock' }
  const GONE_REG: ExternalReviewer = { id: 'ext_0000dead', name: 'Gone one', command: '', args: [], plugin: '@acme/gone:mock' }
  afterEach(() => setDeclaredAgents({ agents: [], plugins: [], read: false }))

  it('lists a live declared agent after the built-in rows and before the custom ones, its registrations its instances', () => {
    setDeclaredAgents(declaredAgentsOf({ plugins: [plugin()] }))
    const r = rows([], [CUSTOM, MOCK_REG])
    expect(r.map((x) => x.agentId).slice(BUILTIN_CATALOG.length)).toEqual(['@acme/mock-agents:mock', `custom.${CUSTOM.id}`])
    const row = findAgent(r, '@acme/mock-agents:mock')!
    expect(row).toMatchObject({ name: 'Mock Agent', kind: 'plugin', source: 'plugin' })
    expect(row.instances.map((i) => (i.kind === 'external' ? i.id : ''))).toEqual([MOCK_REG.id])
    expect(row.roles.worker.status).toBe('unverified')
    expect(findAgent(r, MOCK_REG.id)?.agentId).toBe('@acme/mock-agents:mock')
    expect(agentDetail(row).capabilities.roles.worker.status).toBe('unverified')
  })

  it('lists one with no registration too, as an agent nobody added yet', () => {
    setDeclaredAgents(declaredAgentsOf({ plugins: [plugin()] }))
    expect(findAgent(rows(), '@acme/mock-agents:mock')?.roles.interactive.reason).toContain('NOT_REGISTERED')
  })

  it('lists an asleep one only when it has a registration, and then refuses its roles with the reason', () => {
    setDeclaredAgents(declaredAgentsOf({ plugins: [plugin({ enabled: false, contributes: { commands: [], panels: [], agents: [mock, echo] } })] }))
    const r = rows([], [MOCK_REG])
    expect(findAgent(r, '@acme/mock-agents:echo')).toBeUndefined()
    const row = findAgent(r, '@acme/mock-agents:mock')!
    expect(row.notice).toBe('Mock Agents is turned off')
    for (const role of ROLES) expect(row.roles[role].eligible, role).toBe(false)
  })

  it('lists a registration whose plugin is gone as its own row, every role refused with why', () => {
    setDeclaredAgents(declaredAgentsOf({ plugins: [plugin()] }))
    const r = rows([], [GONE_REG, CUSTOM])
    expect(r.map((x) => x.agentId).slice(BUILTIN_CATALOG.length)).toEqual(['@acme/mock-agents:mock', '@acme/gone:mock', `custom.${CUSTOM.id}`])
    const row = findAgent(r, '@acme/gone:mock')!
    expect(row).toMatchObject({ name: 'Gone one', kind: 'plugin', notice: 'the plugin that adds it is not installed' })
    for (const role of ROLES) expect(row.roles[role].eligible, role).toBe(false)
    expect(agentDetail(row).evidence.length).toBeGreaterThan(0)
    // A plugin still there that no longer declares it, and a list not read here, are said as such
    setDeclaredAgents(declaredAgentsOf({ plugins: [plugin({ contributes: { commands: [], panels: [] } })] }))
    expect(findAgent(rows([], [MOCK_REG]), '@acme/mock-agents:mock')?.notice).toBe('Mock Agents no longer adds it')
    setDeclaredAgents({ agents: [], plugins: [], read: false })
    expect(findAgent(rows([], [MOCK_REG]), '@acme/mock-agents:mock')?.notice).toBe("the plugins' list was not read here")
  })
})

describe('findAgent and agentDetail', () => {
  const r = rows([{ id: 'acc_1', provider: 'claude' }], [AGY, CUSTOM])

  it('finds a row by its catalog id, by custom.<ext id> and by a bare ext id', () => {
    expect(findAgent(r, 'opencode')?.agentId).toBe('opencode')
    expect(findAgent(r, 'custom.ext_00c0ffee')?.agentId).toBe('custom.ext_00c0ffee')
    expect(findAgent(r, 'ext_00c0ffee')?.agentId).toBe('custom.ext_00c0ffee')
    // A bare ext id of a preset's registration is that preset's row
    expect(findAgent(r, 'ext_0a1b2c3d')?.agentId).toBe('google-antigravity')
    // custom.<ext id> names a registration that matches no preset
    expect(findAgent(r, 'custom.ext_0a1b2c3d')).toBeUndefined()
    expect(findAgent(r, 'nope')).toBeUndefined()
    expect(findAgent(r, 'ext_99999999')).toBeUndefined()
  })

  it('gives the row, every capability and the evidence its statuses rest on', () => {
    const claude = agentDetail(findAgent(r, 'claude')!)
    expect(claude.agentId).toBe('claude')
    expect(claude.capabilities).toEqual(BUILTIN_CATALOG[0].capabilities)
    expect(claude.evidence.length).toBeGreaterThan(0)
    expect(claude.evidence.every((e) => e.evidence.kind === 'real-account' || e.evidence.kind === 'contract')).toBe(true)
    expect(claude.evidence.some((e) => e.capability === 'role:worker')).toBe(true)
    const custom = agentDetail(findAgent(r, 'custom.ext_00c0ffee')!)
    // A custom agent rests on the generic ACP contract tests only
    expect(custom.evidence.map((e) => e.evidence.kind)).toEqual(custom.evidence.map(() => 'contract'))
    expect(custom.evidence.map((e) => e.capability)).toContain('role:worker')
    expect(custom.capabilities.roles.worker.status).toBe('unverified')
  })
})

describe('agentRows, a registration with variables', () => {
  const R: ExternalReviewer = {
    id: 'ext_00c0ffee',
    name: 'Mine',
    command: '/opt/x',
    args: ['--acp'],
    env: [
      { name: 'MY_REGION', secret: false, value: 'ap-northeast-2' },
      { name: 'MY_API_KEY', secret: true }
    ]
  }

  it('shows trust and variable names, never a value, plain ones included', () => {
    const [row] = agentRows({ accounts: [], registrations: [R], platform: 'win32', trusted: new Set() }).filter((r) => r.agentId === 'custom.ext_00c0ffee')
    expect(row.instances[0]).toMatchObject({ kind: 'external', trusted: false, env: [{ name: 'MY_REGION', secret: false }, { name: 'MY_API_KEY', secret: true }] })
    expect(JSON.stringify(row)).not.toContain('ap-northeast-2')
  })

  it('omits trusted when trust is unknown (null), and still shows the names', () => {
    const [row] = agentRows({ accounts: [], registrations: [R], platform: 'win32', trusted: null }).filter((r) => r.agentId === 'custom.ext_00c0ffee')
    expect('trusted' in row.instances[0]).toBe(false)
    expect(row.instances[0]).toMatchObject({ env: [{ name: 'MY_REGION', secret: false }, { name: 'MY_API_KEY', secret: true }] })
  })

  it('says trusted for the ids it is given', () => {
    const [row] = agentRows({ accounts: [], registrations: [R], platform: 'win32', trusted: new Set([R.id]) }).filter((r) => r.agentId === 'custom.ext_00c0ffee')
    expect(row.instances[0]).toMatchObject({ trusted: true })
  })
})

// The output of agentRows before the state fields existed, for this input, stored as it was (generated from the code of the commit before Task 4)
const TODAYS_ROWS = [
  {
    "agentId": "claude",
    "name": "Claude Code",
    "kind": "native",
    "stage": "stable",
    "source": "builtin",
    "instances": [],
    "roles": {
      "interactive": {
        "role": "interactive",
        "eligible": false,
        "status": "supported",
        "reason": "AUTH_REQUIRED: no account of this provider is in Astera; add one in Settings › Accounts"
      },
      "coordinator": {
        "role": "coordinator",
        "eligible": false,
        "status": "supported",
        "reason": "AUTH_REQUIRED: no account of this provider is in Astera; add one in Settings › Accounts"
      },
      "worker": {
        "role": "worker",
        "eligible": false,
        "status": "supported",
        "reason": "AUTH_REQUIRED: no account of this provider is in Astera; add one in Settings › Accounts"
      },
      "reviewer": {
        "role": "reviewer",
        "eligible": false,
        "status": "supported",
        "reason": "AUTH_REQUIRED: no account of this provider is in Astera; add one in Settings › Accounts"
      }
    }
  },
  {
    "agentId": "codex",
    "name": "Codex",
    "kind": "native",
    "stage": "stable",
    "source": "builtin",
    "instances": [
      {
        "kind": "account",
        "provider": "codex",
        "accountIds": [
          "acc1"
        ]
      }
    ],
    "roles": {
      "interactive": {
        "role": "interactive",
        "eligible": true,
        "status": "supported"
      },
      "coordinator": {
        "role": "coordinator",
        "eligible": true,
        "status": "supported"
      },
      "worker": {
        "role": "worker",
        "eligible": true,
        "status": "supported"
      },
      "reviewer": {
        "role": "reviewer",
        "eligible": true,
        "status": "supported"
      }
    }
  },
  {
    "agentId": "google-antigravity",
    "name": "Google Antigravity",
    "kind": "acp",
    "stage": "stable",
    "source": "builtin",
    "instances": [],
    "chatCoordinator": {
      "role": "coordinator",
      "eligible": false,
      "status": "unverified",
      "reason": "NOT_REGISTERED: this agent is not registered in Astera; add it in Settings › Agents"
    },
    "roles": {
      "interactive": {
        "role": "interactive",
        "eligible": false,
        "status": "supported",
        "reason": "NOT_REGISTERED: this agent is not registered in Astera; add it in Settings › Agents"
      },
      "coordinator": {
        "role": "coordinator",
        "eligible": false,
        "status": "unverified",
        "reason": "NOT_REGISTERED: this agent is not registered in Astera; add it in Settings › Agents"
      },
      "worker": {
        "role": "worker",
        "eligible": false,
        "status": "supported",
        "reason": "NOT_REGISTERED: this agent is not registered in Astera; add it in Settings › Agents"
      },
      "reviewer": {
        "role": "reviewer",
        "eligible": false,
        "status": "unverified",
        "reason": "NOT_REGISTERED: this agent is not registered in Astera; add it in Settings › Agents"
      }
    }
  },
  {
    "agentId": "deepseek-harness",
    "name": "DeepSeek Harness",
    "kind": "acp",
    "stage": "preview",
    "source": "builtin",
    "instances": [],
    "chatCoordinator": {
      "role": "coordinator",
      "eligible": false,
      "status": "unverified",
      "reason": "NOT_REGISTERED: this agent is not registered in Astera; add it in Settings › Agents"
    },
    "roles": {
      "interactive": {
        "role": "interactive",
        "eligible": false,
        "status": "unverified",
        "reason": "NOT_REGISTERED: this agent is not registered in Astera; add it in Settings › Agents"
      },
      "coordinator": {
        "role": "coordinator",
        "eligible": false,
        "status": "unverified",
        "reason": "NOT_REGISTERED: this agent is not registered in Astera; add it in Settings › Agents"
      },
      "worker": {
        "role": "worker",
        "eligible": false,
        "status": "unverified",
        "reason": "NOT_REGISTERED: this agent is not registered in Astera; add it in Settings › Agents"
      },
      "reviewer": {
        "role": "reviewer",
        "eligible": false,
        "status": "unverified",
        "reason": "NOT_REGISTERED: this agent is not registered in Astera; add it in Settings › Agents"
      }
    },
    "notice": "Developer preview (npm @deepseek-ai/dsh 0.3.0)."
  },
  {
    "agentId": "hermes-agent",
    "name": "Hermes Agent",
    "kind": "acp",
    "stage": "stable",
    "source": "builtin",
    "instances": [],
    "roles": {
      "interactive": {
        "role": "interactive",
        "eligible": false,
        "status": "unverified",
        "reason": "NOT_REGISTERED: this agent is not registered in Astera; add it in Settings › Agents"
      },
      "coordinator": {
        "role": "coordinator",
        "eligible": false,
        "status": "unsupported",
        "reason": "NOT_REGISTERED: this agent is not registered in Astera; add it in Settings › Agents"
      },
      "worker": {
        "role": "worker",
        "eligible": false,
        "status": "unverified",
        "reason": "NOT_REGISTERED: this agent is not registered in Astera; add it in Settings › Agents"
      },
      "reviewer": {
        "role": "reviewer",
        "eligible": false,
        "status": "unsupported",
        "reason": "NOT_REGISTERED: this agent is not registered in Astera; add it in Settings › Agents"
      }
    },
    "chatCoordinator": {
      "role": "coordinator",
      "eligible": false,
      "status": "unverified",
      "reason": "NOT_REGISTERED: this agent is not registered in Astera; add it in Settings › Agents"
    }
  },
  {
    "agentId": "opencode",
    "name": "OpenCode",
    "kind": "acp",
    "stage": "stable",
    "source": "builtin",
    "instances": [],
    "chatCoordinator": {
      "role": "coordinator",
      "eligible": false,
      "status": "unverified",
      "reason": "NOT_REGISTERED: this agent is not registered in Astera; add it in Settings › Agents"
    },
    "roles": {
      "interactive": {
        "role": "interactive",
        "eligible": false,
        "status": "supported",
        "reason": "NOT_REGISTERED: this agent is not registered in Astera; add it in Settings › Agents"
      },
      "coordinator": {
        "role": "coordinator",
        "eligible": false,
        "status": "supported",
        "reason": "NOT_REGISTERED: this agent is not registered in Astera; add it in Settings › Agents"
      },
      "worker": {
        "role": "worker",
        "eligible": false,
        "status": "supported",
        "reason": "NOT_REGISTERED: this agent is not registered in Astera; add it in Settings › Agents"
      },
      "reviewer": {
        "role": "reviewer",
        "eligible": false,
        "status": "supported",
        "reason": "NOT_REGISTERED: this agent is not registered in Astera; add it in Settings › Agents"
      }
    }
  },
  {
    "agentId": "gemini-cli",
    "name": "Gemini CLI",
    "kind": "acp",
    "stage": "legacy",
    "source": "builtin",
    "instances": [],
    "chatCoordinator": {
      "role": "coordinator",
      "eligible": false,
      "status": "unverified",
      "reason": "NOT_REGISTERED: this agent is not registered in Astera; add it in Settings › Agents"
    },
    "roles": {
      "interactive": {
        "role": "interactive",
        "eligible": false,
        "status": "unverified",
        "reason": "NOT_REGISTERED: this agent is not registered in Astera; add it in Settings › Agents"
      },
      "coordinator": {
        "role": "coordinator",
        "eligible": false,
        "status": "unsupported",
        "reason": "NOT_REGISTERED: this agent is not registered in Astera; add it in Settings › Agents"
      },
      "worker": {
        "role": "worker",
        "eligible": false,
        "status": "unverified",
        "reason": "NOT_REGISTERED: this agent is not registered in Astera; add it in Settings › Agents"
      },
      "reviewer": {
        "role": "reviewer",
        "eligible": false,
        "status": "unverified",
        "reason": "NOT_REGISTERED: this agent is not registered in Astera; add it in Settings › Agents"
      }
    },
    "notice": "Personal Google sign-in for Gemini CLI stopped on 2026-06-18; Antigravity CLI is the successor."
  },
  {
    "agentId": "github-copilot-cli",
    "name": "GitHub Copilot CLI",
    "kind": "acp",
    "stage": "preview",
    "source": "builtin",
    "instances": [],
    "chatCoordinator": {
      "role": "coordinator",
      "eligible": false,
      "status": "unverified",
      "reason": "NOT_REGISTERED: this agent is not registered in Astera; add it in Settings › Agents"
    },
    "roles": {
      "interactive": {
        "role": "interactive",
        "eligible": false,
        "status": "supported",
        "reason": "NOT_REGISTERED: this agent is not registered in Astera; add it in Settings › Agents"
      },
      "coordinator": {
        "role": "coordinator",
        "eligible": false,
        "status": "unverified",
        "reason": "NOT_REGISTERED: this agent is not registered in Astera; add it in Settings › Agents"
      },
      "worker": {
        "role": "worker",
        "eligible": false,
        "status": "unverified",
        "reason": "NOT_REGISTERED: this agent is not registered in Astera; add it in Settings › Agents"
      },
      "reviewer": {
        "role": "reviewer",
        "eligible": false,
        "status": "unverified",
        "reason": "NOT_REGISTERED: this agent is not registered in Astera; add it in Settings › Agents"
      }
    },
    "notice": "ACP is in public preview."
  },
  {
    "agentId": "grok-build",
    "name": "Grok Build",
    "kind": "acp",
    "stage": "stable",
    "source": "builtin",
    "instances": [],
    "chatCoordinator": {
      "role": "coordinator",
      "eligible": false,
      "status": "unverified",
      "reason": "NOT_REGISTERED: this agent is not registered in Astera; add it in Settings › Agents"
    },
    "roles": {
      "interactive": {
        "role": "interactive",
        "eligible": false,
        "status": "unverified",
        "reason": "NOT_REGISTERED: this agent is not registered in Astera; add it in Settings › Agents"
      },
      "coordinator": {
        "role": "coordinator",
        "eligible": false,
        "status": "unverified",
        "reason": "NOT_REGISTERED: this agent is not registered in Astera; add it in Settings › Agents"
      },
      "worker": {
        "role": "worker",
        "eligible": false,
        "status": "unverified",
        "reason": "NOT_REGISTERED: this agent is not registered in Astera; add it in Settings › Agents"
      },
      "reviewer": {
        "role": "reviewer",
        "eligible": false,
        "status": "unverified",
        "reason": "NOT_REGISTERED: this agent is not registered in Astera; add it in Settings › Agents"
      }
    }
  },
  {
    "agentId": "kimi-code",
    "name": "Kimi Code",
    "kind": "acp",
    "stage": "stable",
    "source": "builtin",
    "instances": [],
    "chatCoordinator": {
      "role": "coordinator",
      "eligible": false,
      "status": "unverified",
      "reason": "NOT_REGISTERED: this agent is not registered in Astera; add it in Settings › Agents"
    },
    "roles": {
      "interactive": {
        "role": "interactive",
        "eligible": false,
        "status": "unverified",
        "reason": "NOT_REGISTERED: this agent is not registered in Astera; add it in Settings › Agents"
      },
      "coordinator": {
        "role": "coordinator",
        "eligible": false,
        "status": "unverified",
        "reason": "NOT_REGISTERED: this agent is not registered in Astera; add it in Settings › Agents"
      },
      "worker": {
        "role": "worker",
        "eligible": false,
        "status": "unverified",
        "reason": "NOT_REGISTERED: this agent is not registered in Astera; add it in Settings › Agents"
      },
      "reviewer": {
        "role": "reviewer",
        "eligible": false,
        "status": "unverified",
        "reason": "NOT_REGISTERED: this agent is not registered in Astera; add it in Settings › Agents"
      }
    }
  },
  {
    "agentId": "qwen-code",
    "name": "Qwen Code",
    "kind": "acp",
    "stage": "stable",
    "source": "builtin",
    "instances": [],
    "chatCoordinator": {
      "role": "coordinator",
      "eligible": false,
      "status": "unverified",
      "reason": "NOT_REGISTERED: this agent is not registered in Astera; add it in Settings › Agents"
    },
    "roles": {
      "interactive": {
        "role": "interactive",
        "eligible": false,
        "status": "unverified",
        "reason": "NOT_REGISTERED: this agent is not registered in Astera; add it in Settings › Agents"
      },
      "coordinator": {
        "role": "coordinator",
        "eligible": false,
        "status": "unverified",
        "reason": "NOT_REGISTERED: this agent is not registered in Astera; add it in Settings › Agents"
      },
      "worker": {
        "role": "worker",
        "eligible": false,
        "status": "unverified",
        "reason": "NOT_REGISTERED: this agent is not registered in Astera; add it in Settings › Agents"
      },
      "reviewer": {
        "role": "reviewer",
        "eligible": false,
        "status": "unverified",
        "reason": "NOT_REGISTERED: this agent is not registered in Astera; add it in Settings › Agents"
      }
    }
  },
  {
    "agentId": "pi",
    "name": "Pi",
    "kind": "acp",
    "stage": "stable",
    "source": "builtin",
    "instances": [],
    "roles": {
      "interactive": {
        "role": "interactive",
        "eligible": false,
        "status": "unverified",
        "reason": "NOT_REGISTERED: this agent is not registered in Astera; add it in Settings › Agents"
      },
      "coordinator": {
        "role": "coordinator",
        "eligible": false,
        "status": "unverified",
        "reason": "NOT_REGISTERED: this agent is not registered in Astera; add it in Settings › Agents"
      },
      "worker": {
        "role": "worker",
        "eligible": false,
        "status": "unverified",
        "reason": "NOT_REGISTERED: this agent is not registered in Astera; add it in Settings › Agents"
      },
      "reviewer": {
        "role": "reviewer",
        "eligible": false,
        "status": "unverified",
        "reason": "NOT_REGISTERED: this agent is not registered in Astera; add it in Settings › Agents"
      }
    }
  },
  {
    "agentId": "custom.ext_00c0ffee",
    "name": "Mine",
    "kind": "acp",
    "stage": "preview",
    "source": "custom",
    "instances": [
      {
        "kind": "external",
        "id": "ext_00c0ffee",
        "name": "Mine",
        "command": "/opt/x",
        "args": [
          "--acp"
        ],
        "trusted": false,
        "env": []
      }
    ],
    "chatCoordinator": {
      "role": "coordinator",
      "eligible": true,
      "status": "unverified"
    },
    "roles": {
      "interactive": {
        "role": "interactive",
        "eligible": true,
        "status": "unverified"
      },
      "coordinator": {
        "role": "coordinator",
        "eligible": false,
        "status": "unsupported",
        "reason": "no terminal session: this agent coordinates from a chat session"
      },
      "worker": {
        "role": "worker",
        "eligible": true,
        "status": "unverified"
      },
      "reviewer": {
        "role": "reviewer",
        "eligible": true,
        "status": "unverified"
      }
    }
  }
]

describe('agentRows without state input', () => {
  it('gives exactly the rows it gave before the state fields: no state, found, foundAt, path or install anywhere', () => {
    const R: ExternalReviewer = { id: 'ext_00c0ffee', name: 'Mine', command: '/opt/x', args: ['--acp'] }
    const out = agentRows({ accounts: [{ id: 'acc1', provider: 'codex' }], registrations: [R], platform: 'win32', trusted: new Set() })
    expect(out).toEqual(TODAYS_ROWS)
    expect(JSON.parse(JSON.stringify(out))).toStrictEqual(TODAYS_ROWS)
  })
})
