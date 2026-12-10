import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { thrownWrite } from './gitWriteFailure'

const source = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')

describe('thrownWrite', () => {
  it('says the repository cannot be reached when main says so, with no English text', () => {
    const e = new Error("Error invoking remote method 'gitPanel.commit': Error: gitPanel: repository cannot be reached")
    expect(thrownWrite(e)).toEqual({ ok: false, reason: 'unreachable', output: '' })
  })
  it('is a plain refusal with no English text for anything else main refused', () => {
    expect(thrownWrite(new Error("Error invoking remote method 'gitPanel.stage': Error: gitPanel: paths must be a list"))).toEqual({ ok: false, reason: 'failed', output: '' })
    expect(thrownWrite('odd')).toEqual({ ok: false, reason: 'failed', output: '' })
  })
  it('is what every Git panel write turns a thrown error into', () => {
    for (const rel of ['../components/git/GitPanel.tsx', '../components/git/CommitBox.tsx', '../components/git/GitDiffTab.tsx']) {
      const text = source(rel)
      expect(text, rel).toContain('thrownWrite')
      expect(text, rel).not.toContain('e instanceof Error ? e.message')
    }
  })
})
