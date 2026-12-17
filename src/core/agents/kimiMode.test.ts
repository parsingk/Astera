import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { kimiModeOf } from './kimiMode'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'kimi-mode-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const ID = 'session_381be8c9-33f9-4389-bc04-d7fffdb777b3'
const config = (text: string): void => writeFileSync(path.join(dir, 'config.toml'), text)
function conversation(modes: string[], extra = ''): void {
  const at = path.join(dir, 'sessions', 'wd_work_4ab5e59e3762', ID, 'agents', 'main')
  mkdirSync(at, { recursive: true })
  writeFileSync(path.join(at, 'wire.jsonl'), modes.map((mode) => `${JSON.stringify({ type: 'permission.set_mode', agentId: 'main', mode, time: 1 })}\n{"type":"turn.prompt"}\n`).join('') + extra)
}

describe('the mode a terminal of Kimi Code opens in', () => {
  it('is asking where nothing says otherwise, and what its settings say where they do', async () => {
    expect(await kimiModeOf(dir)).toBe('manual')
    config('default_model = "x"\n')
    expect(await kimiModeOf(dir)).toBe('manual')
    for (const mode of ['auto', 'yolo', 'manual']) {
      config(`default_permission_mode = "${mode}"\n[providers.local]\ntype = "openai"\n`)
      expect(await kimiModeOf(dir)).toBe(mode)
    }
  })
  it('is the one a conversation was left in', async () => {
    config('default_permission_mode = "auto"\n')
    conversation(['auto', 'manual'])
    expect(await kimiModeOf(dir, ID)).toBe('manual')
    config('')
    conversation(['manual', 'yolo'], '{"type":"permission.set_mode","mo')
    expect(await kimiModeOf(dir, ID)).toBe('yolo')
  })
  it('is what the settings say for a conversation that says nothing', async () => {
    config('default_permission_mode = "yolo"\n')
    conversation([])
    expect(await kimiModeOf(dir, ID)).toBe('yolo')
    expect(await kimiModeOf(dir, 'session_no-such-one')).toBe('yolo')
  })
  it('is not known for settings that cannot be read', async () => {
    config('default_permission_mode = "au')
    expect(await kimiModeOf(dir)).toBeNull()
  })
})
