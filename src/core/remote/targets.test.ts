import { describe, it, expect } from 'vitest'
import { remoteFileCommand, remoteMutation, remoteTarget } from './targets'
import { SERVER_GIT_READS, SERVER_GIT_WRITES } from './serverGit'

describe('remoteTarget (remote runtime design §3.4, X1-14)', () => {
  it('is yes exactly for what the controller gate lets through', () => {
    for (const cmd of ['projects-list', 'accounts-list', 'jobs-list', 'jobs-create', 'jobs-run', 'runs-stop', 'runs-wait', 'jobs-wait', 'runs-follow', 'sessions-create', 'questions-answer', 'runs-reconverge', 'tasks-result'])
      expect(remoteTarget(cmd), cmd).toBe('yes')
  })
  it('is no for what runs on this machine only, and for what a controller never reaches', () => {
    for (const cmd of ['host-start', 'host-status', 'skills-list', 'higgsfield-use', 'mcp-serve', 'mcp-status', 'runtime-pair', 'runtime-start', 'runtimes-add', 'settings-get', 'settings-set', 'accounts-add', 'accounts-remove', 'projects-add', 'browser-js', 'app-js', 'state-put', 'github-pr-create', 'help', 'version'])
      expect(remoteTarget(cmd), cmd).toBe('no')
  })
  // Observe mode design §3, §12: `--runtime` never reads another machine's audit log or changes its rules
  it('is no for every audit and policies command', () => {
    for (const cmd of ['audit-list', 'audit-summary', 'policies-show', 'policies-set-mode', 'policies-set-otherwise', 'policies-rules-add', 'policies-rules-edit', 'policies-rules-remove', 'policies-rules-move', 'policies-rules-reset'])
      expect(remoteTarget(cmd), cmd).toBe('no')
  })
  // Remote governance design §5.1: the Runtime report is the one Control Plane read a controller asks; every command that
  // reads or changes a Control Plane store still runs on this machine only
  // Remote status design §7.1: a read, so it carries no request id
  it('runtime-overview has a remote form and changes nothing', () => {
    expect(remoteTarget('runtime-overview')).toBe('yes')
    expect(remoteMutation('runtime-overview')).toBe(false)
  })
  // Remote logs and diagnosis design §5.3
  it('the logs, the diagnostic file and the internet check have a remote form and change nothing', () => {
    for (const cmd of ['runtime-logs', 'runtime-log', 'runtime-diagnose', 'runtime-network']) {
      expect(remoteTarget(cmd), cmd).toBe('yes')
      expect(remoteMutation(cmd), cmd).toBe(false)
    }
  })
  // Remote status design §7.9: a change, so it carries a request id and a resend replays its answer
  it('runtime-stop-all has a remote form and is a change', () => {
    expect(remoteTarget('runtime-stop-all')).toBe('yes')
    expect(remoteMutation('runtime-stop-all')).toBe(true)
  })
  // Remote short resources design §5.5: a change, so a resend never sets the limits twice
  it('runtime-limits-set has a remote form and is a change', () => {
    expect(remoteTarget('runtime-limits-set')).toBe('yes')
    expect(remoteMutation('runtime-limits-set')).toBe(true)
    expect(remoteTarget('runtime-update')).toBe('yes')
    expect(remoteMutation('runtime-update')).toBe(true)
  })
  it('control-plane-report has a remote form', () => {
    expect(remoteTarget('control-plane-report')).toBe('yes')
    for (const cmd of ['extensions-list', 'extensions-import', 'agent-profiles-list', 'agent-profiles-create', 'agent-profiles-audit', 'credentials-list', 'credentials-show', 'policies-show', 'audit-list'])
      expect(remoteTarget(cmd), cmd).toBe('no')
  })
})

// Server Git writes (design Part 2): a sandboxed session sends no git command, read or write, as with the files commands;
// a write carries a request id
describe('the server Git commands', () => {
  it('the git commands are file commands', () => {
    for (const cmd of [...SERVER_GIT_READS, ...SERVER_GIT_WRITES]) {
      expect(remoteFileCommand(cmd), cmd).toBe(true)
      expect(remoteTarget(cmd), cmd).toBe('yes')
    }
    for (const cmd of SERVER_GIT_WRITES) expect(remoteMutation(cmd), cmd).toBe(true)
    for (const cmd of SERVER_GIT_READS) expect(remoteMutation(cmd), cmd).toBe(false)
  })
})
