// A spawn's continueFrom (release step 7, Task 5; fix round 1): spawnSession takes it first, through continueSpawn
// (continueBrief.ts, whose own tests hold what it strips, refuses and gives), before any guard, copy, prepare or spawn,
// so a refusal starts nothing; then a chat is spawned with the memo's text and a terminal with its pointer, the prompt
// continueSpawn gave. registerIpc cannot run without Electron, so the wiring is held by its text, as
// agentSessions.wiring.test.ts holds the agent marks.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const src = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'ipc.ts'), 'utf8')
const between = (from: string, to: string): string => {
  const start = src.indexOf(from)
  const end = src.indexOf(to, start)
  if (start < 0 || end < 0) throw new Error(`not found: ${from} … ${to}`)
  return src.slice(start, end)
}
const body = between('  async function spawnSession(opts: any)', "ipcMain.handle('sessions.spawn'")
const at = (needle: string): number => {
  const i = body.indexOf(needle)
  if (i < 0) throw new Error(`not in spawnSession: ${needle}`)
  return i
}

describe('spawnSession takes continueFrom first', () => {
  it('asks continueSpawn before any guard, record, copy, prepare or spawn, and goes on with what it gives', () => {
    const step = at('await continueSpawn(opts, {')
    for (const later of [
      'opts = await claudeResumeOpts(opts)',
      'rolling.findLiveByClaudeSession(',
      'liveChatOnThread(',
      'core.schedulerConfig.set(',
      'appProfileSpawn(',
      'core.profileConversations.record(',
      'ensureOnWindowsPath(',
      'buildTabResumeText(',
      'copyTranscript(',
      'core.chat.prepare(',
      'core.chat.spawn(',
      'core.sessions.prepare(',
      'core.sessions.spawn('
    ])
      expect(at(later), later).toBeGreaterThan(step)
    // The options it stripped replace the caller's, and its prompt is kept for the spawn
    expect(body.slice(step - 120, step + 400)).toMatch(/const continued = await continueSpawn\(opts, \{[\s\S]*?\}\)\s*opts = continued\.opts\s*continuePrompt = continued\.prompt/)
  })

  it("the memo is built by the history entry's continue brief, with the account's provider", () => {
    expect(body).toMatch(/continueSpawn\(opts, \{\s*provider: providerOf\(core\.accounts\.get\(opts\.accountId\)\),\s*brief: continueBriefFor,\s*log: orchLog\s*\}\)/)
  })

  it("a chat is spawned with the memo's text and a terminal with its pointer: continueSpawn's prompt, last, over any other", () => {
    const chat = between('      const chatInfo = core.chat.spawn({', '      })\n')
    expect(chat).toContain('...(continuePrompt !== undefined ? { initialPrompt: continuePrompt } : {})')
    const terminal = between('    const info = core.sessions.spawn({', '    })\n')
    const blank = terminal.indexOf('initialPrompt: blankSlatePrompt')
    const cont = terminal.indexOf('...(continuePrompt !== undefined ? { initialPrompt: continuePrompt } : {})')
    expect(blank).toBeGreaterThan(-1)
    expect(cont).toBeGreaterThan(blank)
  })

  it('history.continueBrief answers from the same continue brief, without the path', () => {
    const handler = between("ipcMain.handle('history.continueBrief'", '\n  })\n')
    expect(handler).toContain('await continueBriefFor(entryId, cwd)')
    expect(handler).toContain("'error' in r ? { error: r.error } : { pointer: r.pointer, text: r.text }")
  })

  // Fix round 2: the history index's accounts (core.ts), so a row whose account was deleted is read with the provider of
  // its folder's ghost, and that folder is named too
  it('the continue brief is told the history index’s accounts, the deleted ones’ ghosts with the registered ones', () => {
    const helper = between('  const continueBriefFor = ', '  async function spawnSession(')
    expect(helper).toMatch(/accounts: \[\.\.\.core\.accounts\.list\(\), \.\.\.core\.ghostAccounts\(\)\]/)
    expect(helper).not.toContain('core.accounts.get(')
    expect(helper).toMatch(/homedir: os\.homedir\(\)/)
  })
})
