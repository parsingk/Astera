import { describe, it, expect } from 'vitest'
import { controllerKind, controllerRefusal, CONTROLLER_FULL_READS, CONTROLLER_READ_COMMANDS, CONTROLLER_CONTROL_COMMANDS, UNSAID_CLI_NOTE } from './controllerGate'
import { SERVER_SHELL_COMMANDS } from '../remote/serverShells'
import { SERVER_GIT_READS, SERVER_GIT_WRITES } from '../remote/serverGit'
import type { ControllerKind } from './orchProtocol'
import type { ClientInfo } from '../remote/frames'
import { EXTENSION_COMMANDS } from '../../host/extensions/commands'
import { AGENT_PROFILE_COMMANDS } from '../../host/agentProfiles/commands'
import { CREDENTIAL_COMMANDS } from '../../host/credentials/commands'
import { LSP_COMMANDS } from '../../host/lsp/commands'

const p = (permission: string) => ({ clientId: 'cli_ab12', name: 'laptop', permission }) as never

describe('controllerRefusal (remote runtime design §3.4)', () => {
  it('lets every read through at both levels', () => {
    for (const cmd of CONTROLLER_READ_COMMANDS) {
      expect(controllerRefusal(cmd, p('read-only'))).toBeNull()
      expect(controllerRefusal(cmd, p('full-control'))).toBeNull()
    }
  })
  it('lets control through only at full-control', () => {
    for (const cmd of CONTROLLER_CONTROL_COMMANDS) {
      expect(controllerRefusal(cmd, p('full-control'))).toBeNull()
      expect(controllerRefusal(cmd, p('read-only'))).toMatchObject({ status: 403, body: { code: 'RUNTIME_PERMISSION_DENIED' } })
    }
  })
  // Headless runtime design §7: a paired person cleans up a Run where it ran
  it('a controller may send runs-delete at full control, not at read-only', () => {
    expect(controllerRefusal('runs-delete', p('full-control'))).toBeNull()
    expect(controllerRefusal('runs-delete', p('read-only'))).toMatchObject({ status: 403, body: { code: 'RUNTIME_PERMISSION_DENIED' } })
  })
  // Headless runtime design §6: what a Task came to is read where the Run ran
  it('a controller may send tasks-result at read-only', () => {
    expect(CONTROLLER_READ_COMMANDS).toContain('tasks-result')
    expect(controllerRefusal('tasks-result', p('read-only'))).toBeNull()
  })
  // Server terminal design 1.1: a shell on the server, its list included, is for full control only (a read-only pairing
  // does not learn what shells there are); who may use one at all is the command's to say
  it('the server terminal commands need full control', () => {
    for (const cmd of SERVER_SHELL_COMMANDS) {
      expect(CONTROLLER_CONTROL_COMMANDS).toContain(cmd)
      expect(CONTROLLER_READ_COMMANDS).not.toContain(cmd)
      expect(controllerRefusal(cmd, p('read-only'))).toMatchObject({ status: 403, body: { code: 'RUNTIME_PERMISSION_DENIED' } })
    }
  })
  // Server Git writes (design Part 2): a pairing that reads the project's files reads its Git; a write needs full
  // control, and who may write at all is the command's to say
  it('the server Git reads need a pairing and the writes full control', () => {
    for (const cmd of SERVER_GIT_READS) {
      expect(CONTROLLER_READ_COMMANDS).toContain(cmd)
      expect(controllerRefusal(cmd, p('read-only'))).toBeNull()
    }
    for (const cmd of SERVER_GIT_WRITES) {
      expect(CONTROLLER_CONTROL_COMMANDS).toContain(cmd)
      expect(CONTROLLER_READ_COMMANDS).not.toContain(cmd)
      expect(controllerRefusal(cmd, p('read-only'))).toMatchObject({ status: 403, body: { code: 'RUNTIME_PERMISSION_DENIED' } })
    }
  })
  // S5 Task 10: a paired person resumes an ACP agent session (or restarts it from its record) with control
  it('lets sessions-resume through at full-control only', () => {
    expect(CONTROLLER_CONTROL_COMMANDS).toContain('sessions-resume')
    expect(controllerRefusal('sessions-resume', p('full-control'))).toBeNull()
    expect(controllerRefusal('sessions-resume', p('read-only'))).toMatchObject({ status: 403, body: { code: 'RUNTIME_PERMISSION_DENIED' } })
  })
  // S5 Task 9: a paired person stops an ACP agent session's turn and sets its options with control, as they stop it
  it('lets sessions-cancel and sessions-option through at full-control only', () => {
    for (const cmd of ['sessions-cancel', 'sessions-option']) {
      expect(CONTROLLER_CONTROL_COMMANDS).toContain(cmd)
      expect(controllerRefusal(cmd, p('full-control'))).toBeNull()
      expect(controllerRefusal(cmd, p('read-only'))).toMatchObject({ status: 403, body: { code: 'RUNTIME_PERMISSION_DENIED' } })
    }
  })
  // GitHub lifecycle §6.4 (G5c): a controller carries a Runtime's Run through GitHub again with control; the raw writes stay off
  it('lets runs-reconverge through at full-control only', () => {
    expect(controllerRefusal('runs-reconverge', p('full-control'))).toBeNull()
    expect(controllerRefusal('runs-reconverge', p('read-only'))).toMatchObject({ status: 403, body: { code: 'RUNTIME_PERMISSION_DENIED' } })
  })
  it('refuses what a controller never reaches, at any level', () => {
    for (const cmd of ['state-put', 'reset', 'worktree-add', 'pair-create', 'clients-list', 'clients-revoke', 'projects-add', 'github-pr-create', 'understanding-list', 'app-js', 'slack-reload', 'journal-append', 'sources-list', 'sources-items', 'sources-show', 'jobs-create-from-source', 'a-command-added-later'])
      expect(controllerRefusal(cmd, p('full-control'))).toMatchObject({ status: 403, body: { code: 'RUNTIME_PERMISSION_DENIED' } })
  })
  // Plugin runtime design P5: a remote controller never manages this machine's plugins.
  it('refuses every plugins command at full control', () => {
    for (const cmd of ['plugins-inspect', 'plugins-install', 'plugins-list', 'plugins-get', 'plugins-enable', 'plugins-disable', 'plugins-remove'])
      expect(controllerRefusal(cmd, p('full-control'))).toMatchObject({ status: 403, body: { code: 'RUNTIME_PERMISSION_DENIED' } })
  })
  // Remote governance design §13: the report is the first Control Plane read a controller gets; the rest stays shut
  it('every extensions-*, agent-profiles-* (with the sandbox three), and credentials-* command is refused to a full-control controller', () => {
    const all = [...EXTENSION_COMMANDS, ...AGENT_PROFILE_COMMANDS, ...CREDENTIAL_COMMANDS]
    for (const cmd of ['agent-profiles-sandbox-setup', 'agent-profiles-sandbox-readiness', 'agent-profiles-sandbox-default-remove']) expect(all).toContain(cmd)
    for (const cmd of all) expect(controllerRefusal(cmd, p('full-control')), cmd).toMatchObject({ status: 403, body: { code: 'RUNTIME_PERMISSION_DENIED' } })
  })
  // Phase 3 Part 3 kept the language servers to this machine's app; server language servers (design §5.2) open every one
  // of the app's five to a full-control pairing, with the controller's own four beside them
  it('admits every lsp-* command the app sends to a full-control controller', () => {
    expect(LSP_COMMANDS.size).toBe(5)
    for (const cmd of LSP_COMMANDS) expect(controllerRefusal(cmd, p('full-control')), cmd).toBeNull()
  })
  // Observe mode design §3, §12: the audit log and the rules are this machine's app's and CLI's only
  it('never lists an audit or policies command, and refuses each at full control', () => {
    for (const cmd of [...CONTROLLER_READ_COMMANDS, ...CONTROLLER_CONTROL_COMMANDS]) expect(cmd).not.toMatch(/^(?:audit|policies)-/)
    // Phase 5 A1 final review M9: a person on a paired computer answers an external agent's permission request
    expect(CONTROLLER_CONTROL_COMMANDS).toContain('reply')
    for (const cmd of ['audit-list', 'audit-summary', 'policies-show', 'policies-set-mode', 'policies-set-otherwise', 'policies-rules-add', 'policies-rules-edit', 'policies-rules-remove', 'policies-rules-move', 'policies-rules-reset'])
      expect(controllerRefusal(cmd, p('full-control')), cmd).toMatchObject({ status: 403, body: { code: 'RUNTIME_PERMISSION_DENIED' } })
  })
  it('denies an unknown level, and a call with no principal at all', () => {
    expect(controllerRefusal('jobs-list', p('control'))).toMatchObject({ status: 403 })
    expect(controllerRefusal('jobs-list', undefined)).toMatchObject({ status: 401, body: { code: 'RUNTIME_AUTH_FAILED' } })
  })

  // G7a: a paired Runtime's New Job window asks that Runtime whether its folder can carry the lifecycle
  it('lets github-preflight through as a read', () => {
    expect(CONTROLLER_READ_COMMANDS).toContain('github-preflight')
    expect(controllerRefusal('github-preflight', p('read-only'))).toBeNull()
  })

  // Phase 4 ruling: the two waits are long-poll reads (§3.1 budgets them as in-flight calls).
  it('lets runs-wait and jobs-wait through as reads', () => {
    for (const cmd of ['runs-wait', 'jobs-wait'])
      expect(controllerRefusal(cmd, { clientId: 'c', name: 'n', permission: 'read-only' } as never), cmd).toBeNull()
  })

  // Remote files design, Permissions: a read-only pairing lists, reads, searches and reads git; a write needs full control
  it('opens the six file reads at read-only and files-write at full control only', () => {
    for (const cmd of ['files-list', 'files-read', 'files-search', 'files-find', 'files-changes', 'files-diff', 'files-image']) {
      expect(controllerRefusal(cmd, p('read-only')), cmd).toBeNull()
      expect(controllerRefusal(cmd, p('full-control')), cmd).toBeNull()
    }
    expect(controllerRefusal('files-write', p('read-only'))?.body.code).toBe('RUNTIME_PERMISSION_DENIED')
    expect(controllerRefusal('files-write', p('full-control'))).toBeNull()
  })

  // Server file operations design, Permissions
  it('a read-only controller may send files-history, files-watch and files-chunk, not files-mkdir, files-rename, files-rm or files-restore', () => {
    for (const cmd of ['files-history', 'files-watch', 'files-chunk']) expect(controllerRefusal(cmd, p('read-only')), cmd).toBeNull()
    for (const cmd of ['files-mkdir', 'files-rename', 'files-rm', 'files-restore']) {
      expect(controllerRefusal(cmd, p('read-only'))?.body.code, cmd).toBe('RUNTIME_PERMISSION_DENIED')
      expect(controllerRefusal(cmd, p('full-control')), cmd).toBeNull()
    }
  })

  // Server language servers (design §5.2): the open set, problems, states, a log and the settings are reads; an install,
  // a removal, a restart and a settings change need full control. That only a person may send any is the Host's check
  it('lists the five language-server reads and four controls as such', () => {
    for (const cmd of ['lsp-open', 'lsp-problems', 'lsp-status', 'lsp-log', 'lsp-settings']) {
      expect(CONTROLLER_READ_COMMANDS).toContain(cmd)
      expect(controllerRefusal(cmd, p('read-only'))).toBeNull()
    }
    for (const cmd of ['lsp-install', 'lsp-remove', 'lsp-restart', 'lsp-settings-set']) {
      expect(CONTROLLER_CONTROL_COMMANDS).toContain(cmd)
      expect(controllerRefusal(cmd, p('read-only'))?.status).toBe(403)
      expect(controllerRefusal(cmd, p('full-control'))).toBeNull()
    }
  })

  // Server runs design §5.3: the configurations, the runs, their output and a console link are reads; a save, a start, a
  // stop, a dismissal, a keystroke and a size need full control. That only a person may send any is the Host's check
  it('lists the five server run reads and six controls as such', () => {
    for (const cmd of ['run-configs-get', 'run-configs-helpers', 'consoles-watch', 'consoles-output', 'consoles-link']) {
      expect(CONTROLLER_READ_COMMANDS).toContain(cmd)
      expect(controllerRefusal(cmd, p('read-only'))).toBeNull()
    }
    for (const cmd of ['run-configs-set', 'consoles-start', 'consoles-stop', 'consoles-dismiss', 'consoles-input', 'consoles-resize']) {
      expect(CONTROLLER_CONTROL_COMMANDS).toContain(cmd)
      expect(controllerRefusal(cmd, p('read-only'))?.status).toBe(403)
      expect(controllerRefusal(cmd, p('full-control'))).toBeNull()
    }
  })

  // Remote render and outputs design §7.5: a media file's facts and the file a printed path names are reads
  it('lists media-probe and files-link as reads', () => {
    for (const cmd of ['media-probe', 'files-link']) {
      expect(CONTROLLER_READ_COMMANDS).toContain(cmd)
      expect(CONTROLLER_CONTROL_COMMANDS).not.toContain(cmd)
      expect(controllerRefusal(cmd, p('read-only'))).toBeNull()
      expect(controllerRefusal(cmd, p('full-control'))).toBeNull()
    }
  })

  // Server tests design §5.10: the results are a read, a rerun needs full control
  it('lists tests-list as a read and tests-rerun as a control', () => {
    expect(CONTROLLER_READ_COMMANDS).toContain('tests-list')
    expect(controllerRefusal('tests-list', p('read-only'))).toBeNull()
    expect(CONTROLLER_CONTROL_COMMANDS).toContain('tests-rerun')
    expect(controllerRefusal('tests-rerun', p('read-only'))?.status).toBe(403)
    expect(controllerRefusal('tests-rerun', p('full-control'))).toBeNull()
  })

  // Remote governance design §5.1: the Runtime report is a read; that it answers only a person is the Host's own check
  it('control-plane-report is open at read-only', () => {
    expect(CONTROLLER_READ_COMMANDS).toContain('control-plane-report')
    expect(controllerRefusal('control-plane-report', p('read-only'))).toBeNull()
  })

  // Remote status design §7.1: the overview is a read at either permission; what a read-only pairing is told less of
  // (terminals, the ways to end things) is the Host's own doing
  // Remote status design §7.9: stop-all ends things, so it is a change and a read-only pairing is refused it
  // Remote short resources design §5.5
  it('runtime-limits-set needs full control', () => {
    expect(CONTROLLER_CONTROL_COMMANDS).toContain('runtime-limits-set')
    expect(controllerRefusal('runtime-limits-set', p('read-only'))?.status).toBe(403)
    expect(controllerRefusal('runtime-limits-set', p('full-control'))).toBeNull()
    expect(CONTROLLER_CONTROL_COMMANDS).toContain('runtime-update')
    expect(controllerRefusal('runtime-update', p('read-only'))?.status).toBe(403)
    expect(controllerRefusal('runtime-update', p('full-control'))).toBeNull()
  })
  it('runtime-stop-all needs full control', () => {
    expect(CONTROLLER_CONTROL_COMMANDS).toContain('runtime-stop-all')
    expect(controllerRefusal('runtime-stop-all', p('read-only'))?.status).toBe(403)
    expect(controllerRefusal('runtime-stop-all', p('full-control'))).toBeNull()
  })

  // Remote logs and diagnosis design §5.3: a log names other people's work, so it needs full control, but reading one is no
  // change: a change carries a request id, and its receipt would keep a whole diagnostic file
  it('the logs and the diagnostic file need full control and are no change; the internet check is open at read-only', () => {
    expect(CONTROLLER_FULL_READS).toEqual(['runtime-logs', 'runtime-log', 'runtime-diagnose'])
    for (const cmd of CONTROLLER_FULL_READS) {
      expect(controllerRefusal(cmd, p('read-only')), cmd).toMatchObject({ status: 403, body: { code: 'RUNTIME_PERMISSION_DENIED' } })
      expect(controllerRefusal(cmd, p('full-control')), cmd).toBeNull()
      expect(CONTROLLER_CONTROL_COMMANDS as readonly string[], cmd).not.toContain(cmd)
      expect(CONTROLLER_READ_COMMANDS as readonly string[], cmd).not.toContain(cmd)
    }
    expect(controllerRefusal('runtime-network', p('read-only'))).toBeNull()
  })

  it('runtime-overview is open at read-only', () => {
    expect(CONTROLLER_READ_COMMANDS).toContain('runtime-overview')
    expect(controllerRefusal('runtime-overview', p('read-only'))).toBeNull()
    expect(controllerRefusal('runtime-overview', p('full-control'))).toBeNull()
  })
})

// Remote governance design §7.2: who a controller is, from the client its sign-in carried. Unsaid reads as an agent
// wherever it gates anything.
describe('controllerKind', () => {
  it('controllerKind reads desktop as a person, mcp as an agent, cli by its flag, and anything unsaid as unsaid', () => {
    const table: Array<[ClientInfo | undefined, ControllerKind]> = [
      [undefined, 'unsaid'],
      [{}, 'unsaid'],
      [{ surface: 'desktop', version: '1.5.0' }, 'person'],
      [{ surface: 'mcp', agent: false }, 'agent'],
      [{ surface: 'cli', agent: false }, 'person'],
      [{ surface: 'cli', agent: true }, 'agent'],
      [{ surface: 'cli', version: '1.4.8' }, 'unsaid']
    ]
    for (const [c, kind] of table) expect(controllerKind(c), JSON.stringify(c)).toBe(kind)
  })
  it('names the update in the note an unsaid CLI gets', () => {
    expect(UNSAID_CLI_NOTE).toBe(' An Astera CLI older than this release cannot say whether it runs in an agent session; update Astera on that computer.')
  })
})
