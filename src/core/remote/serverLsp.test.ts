import { describe, expect, it } from 'vitest'
import { SERVER_LSP_CAPABILITY, SERVER_LSP_CONTROLS, SERVER_LSP_READS } from './serverLsp'
import { CONTROLLER_CONTROL_COMMANDS, CONTROLLER_READ_COMMANDS } from '../host/controllerGate'

describe('server language-server commands', () => {
  it('are named remote.lsp and sit in the gate as reads and controls', () => {
    expect(SERVER_LSP_CAPABILITY).toBe('remote.lsp')
    for (const cmd of SERVER_LSP_READS) expect(CONTROLLER_READ_COMMANDS).toContain(cmd)
    for (const cmd of SERVER_LSP_CONTROLS) expect(CONTROLLER_CONTROL_COMMANDS).toContain(cmd)
  })
})
