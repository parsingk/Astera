// The program line a declared agent runs on one side (provider plugin SDK design §7): its command, or Astera's own Node and
// the plugin's script by absolute path, which no shell reads.
import { describe, expect, it } from 'vitest'
import { declaredCommandOf } from './declaredStart'
import { declaredAgentsOf, type DeclaredAgent } from './declared'

const SPACED = 'C:\\Users\\\ud64d \uae38\ub3d9\\p\\installed\\@acme+echo'
const agentOf = (decl: Record<string, unknown>, dir = SPACED): DeclaredAgent =>
  declaredAgentsOf({ plugins: [{ id: '@acme/echo', displayName: 'Echo', enabled: true, status: 'ready', dir, permissions: ['agents.register'], contributes: { agents: [decl] } }] }).agents[0]

describe('declaredCommandOf', () => {
  it('runs a command with the side\'s arguments', () => {
    const a = agentOf({ id: 'mock', name: 'Mock', publisher: 'Acme', command: 'mock-agent', roles: ['interactive'], acp: { args: ['acp', '--quiet'] }, terminal: { args: ['--tui'], prompt: { args: ['{prompt}'] }, status: 'none' } })
    expect(declaredCommandOf(a, 'acp', 'win32')).toEqual({ command: 'mock-agent', args: ['acp', '--quiet'] })
    expect(declaredCommandOf(a, 'terminal', 'win32')).toEqual({ command: 'mock-agent', args: ['--tui'] })
  })

  it('runs a script on Astera\'s Node, by the absolute path in the installed folder, a spaced Korean one kept whole', () => {
    const a = agentOf({ id: 'echo', name: 'Echo', publisher: 'Acme', script: 'dist/echo.mjs', roles: ['interactive'], acp: { args: ['--x'] } })
    expect(declaredCommandOf(a, 'acp', 'win32')).toEqual({
      command: process.execPath,
      args: [SPACED + '\\dist\\echo.mjs', '--x'],
      env: { ELECTRON_RUN_AS_NODE: '1' }
    })
    expect(declaredCommandOf(agentOf({ id: 'echo', name: 'Echo', publisher: 'Acme', script: 'dist/echo.mjs', roles: ['interactive'], acp: { args: [] } }, '/home/u/p/installed/@acme+echo'), 'acp', 'linux').args).toEqual(['/home/u/p/installed/@acme+echo/dist/echo.mjs'])
  })
})
