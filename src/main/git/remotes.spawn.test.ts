// The environment and flags every Git panel network call passes to git (design Constraints): git is never given a
// terminal to prompt on, ssh never waits on a hidden console, pull starts no editor, push speaks porcelain, and only a
// fetch carries a signal. A recording `run` answers.
import { afterEach, describe, it, expect, vi } from 'vitest'
import type { GitResult } from '../../core/worktrees/git'
import { addRemote, deleteRemoteRef, fetch, pull, push, removeRemote, renameRemote } from './remotes'

type Opts = { cwd?: string; timeoutMs?: number; env?: Record<string, string>; signal?: AbortSignal }
type Call = { args: string[]; opts?: Opts }
const NUL = String.fromCharCode(0)

function recorder(sshCommand = ''): { run: (args: string[], opts?: Opts) => Promise<GitResult>; calls: Call[] } {
  const calls: Call[] = []
  return {
    calls,
    run: async (args, opts) => {
      calls.push({ args, opts })
      if (args.includes('core.sshCommand')) return sshCommand === '' ? { ok: false, stdout: '', stderr: '', exitCode: 1 } : { ok: true, stdout: sshCommand + '\n', stderr: '' }
      if (args.includes('for-each-ref')) return { ok: true, stdout: ['refs/heads/main', 'origin', 'refs/heads/main'].join(NUL) + '\n', stderr: '' }
      return { ok: true, stdout: '', stderr: '' }
    },
  }
}

const network = (calls: Call[]): Call[] => calls.filter((c) => ['fetch', 'pull', 'push'].some((w) => c.args.includes(w)))

async function everyCall(sshCommand = ''): Promise<Call[]> {
  const r = recorder(sshCommand)
  await fetch('C:/repo', { prune: true }, new AbortController().signal, r.run)
  await pull('C:/repo', { remote: 'origin', branch: 'main', rebase: false }, r.run)
  await push('C:/repo', { remote: 'origin', branches: ['main'], tags: [], force: false }, r.run)
  await deleteRemoteRef('C:/repo', { remote: 'origin', kind: 'tag', name: 'v1' }, r.run)
  return network(r.calls)
}

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('the git the Git panel reaches remotes with', () => {
  it('every network call runs with GIT_TERMINAL_PROMPT=0', async () => {
    const calls = await everyCall()
    expect(calls).toHaveLength(4)
    for (const c of calls) expect(c.opts?.env?.GIT_TERMINAL_PROMPT, c.args.join(' ')).toBe('0')
  })

  it('GIT_SSH_COMMAND is ssh -o BatchMode=yes only when the person set no ssh command', async () => {
    vi.stubEnv('GIT_SSH_COMMAND', '')
    vi.stubEnv('GIT_SSH', '')
    for (const c of await everyCall()) expect(c.opts?.env?.GIT_SSH_COMMAND).toBe('ssh -o BatchMode=yes')
    for (const c of await everyCall('plink -batch')) expect(c.opts?.env?.GIT_SSH_COMMAND).toBeUndefined()
    vi.stubEnv('GIT_SSH_COMMAND', '')
    vi.stubEnv('GIT_SSH', 'C:/putty/plink.exe')
    for (const c of await everyCall()) expect(c.opts?.env?.GIT_SSH_COMMAND).toBeUndefined()
  })

  it('an ssh command the person set that runs OpenSSH gets -o BatchMode=yes added', async () => {
    vi.stubEnv('GIT_SSH', '')
    vi.stubEnv('GIT_SSH_COMMAND', '')
    for (const c of await everyCall('ssh -i ~/.ssh/work')) expect(c.opts?.env?.GIT_SSH_COMMAND).toBe('ssh -i ~/.ssh/work -o BatchMode=yes')
    const quoted = '"C:/Program Files/OpenSSH/ssh.exe" -i k'
    for (const c of await everyCall(quoted)) expect(c.opts?.env?.GIT_SSH_COMMAND).toBe(quoted + ' -o BatchMode=yes')
    for (const c of await everyCall('ssh -o BatchMode=no')) expect(c.opts?.env?.GIT_SSH_COMMAND).toBeUndefined()
    vi.stubEnv('GIT_SSH_COMMAND', 'ssh -i my-key')
    for (const c of await everyCall()) expect(c.opts?.env?.GIT_SSH_COMMAND).toBe('ssh -i my-key -o BatchMode=yes')
    vi.stubEnv('GIT_SSH_COMMAND', 'C:/tools/plink.exe -batch')
    for (const c of await everyCall()) expect(c.opts?.env?.GIT_SSH_COMMAND).toBeUndefined()
  })

  it('pull passes --no-edit, push passes --porcelain, fetch passes the signal', async () => {
    const r = recorder()
    const signal = new AbortController().signal
    await fetch('C:/repo', { prune: false }, signal, r.run)
    await pull('C:/repo', { remote: 'origin', branch: 'main', rebase: true }, r.run)
    await push('C:/repo', { remote: 'origin', branches: ['main'], tags: 'all', force: true }, r.run)
    const [f, p, u] = network(r.calls)
    expect(f.args.slice(f.args.indexOf('fetch'))).toEqual(['fetch', '--all'])
    expect(f.opts?.signal).toBe(signal)
    expect(p.args.slice(p.args.indexOf('pull'))).toEqual(['pull', '--no-edit', '--rebase', 'origin', 'refs/heads/main'])
    expect(p.opts?.signal).toBeUndefined()
    expect(u.args.slice(u.args.indexOf('push'))).toEqual(['push', '--porcelain', '--force-with-lease', '--force-if-includes', '--tags', 'origin', 'refs/heads/main:refs/heads/main'])
    expect(u.opts?.signal).toBeUndefined()
  })

  it('remote names and URLs follow --, and a named fetch takes that remote without --all, with no prompt', async () => {
    const r = recorder()
    await addRemote('C:/repo', { name: 'mirror', url: 'https://example.invalid/m.git' }, r.run)
    await renameRemote('C:/repo', 'mirror', 'home', r.run)
    await removeRemote('C:/repo', 'home', r.run)
    await fetch('C:/repo', { prune: true, remote: 'home' }, new AbortController().signal, r.run)
    const tail = (w: string): string[][] => r.calls.filter((c) => c.args.includes(w)).map((c) => c.args.slice(c.args.indexOf(w)))
    expect(tail('remote')).toEqual([
      ['remote', 'add', '--', 'mirror', 'https://example.invalid/m.git'],
      ['remote', 'rename', '--', 'mirror', 'home'],
      ['remote', 'remove', '--', 'home'],
    ])
    expect(tail('fetch')).toEqual([['fetch', '--prune', '--', 'home']])
    expect(r.calls.find((c) => c.args.includes('fetch'))!.opts?.env?.GIT_TERMINAL_PROMPT).toBe('0')
  })
})
