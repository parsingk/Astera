import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { t as translate, type MessageKey } from '../../../core/i18n'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string) => key, tm: (m: unknown) => String(m) })
}))

const { contextTargetItems, contextTargetName } = await import('./ContextPreview')

// The preview needs a DOM; its wiring is pinned by its text, as the palette's is. What it shows is decided in
// core/context/contextRef.ts (the text, its masking and cut) and App (which sessions fit, what attaching does).
const src = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'ContextPreview.tsx'), 'utf8')
const ko = (key: MessageKey): string => translate('ko', key)

describe('ContextPreview', () => {
  it('shows the exact text that will be pasted, and offers only the sessions it was given', () => {
    expect(src).toMatch(/<pre className="context-preview-text">\{text\}<\/pre>/)
    expect(src).toMatch(/items=\{contextTargetItems\(sessions, t\)\}/)
  })

  // Screen check: two sessions in one folder are both named after it; the account tells them apart. The person's rule
  // (release step 7): with no agent tab open the list is exactly what it was, row for row.
  it('names a Claude or Codex session as it always did, and adds nothing to its row', () => {
    const before = (s: { title: string; account: string; chat: boolean; agent: boolean }): string =>
      `${s.title} · ${s.account}${s.chat ? ` · ${ko('context.preview.chatSession')}` : ''}${s.agent ? ` · ${ko('context.preview.agentSession')}` : ''}`
    const rows = [
      { id: 's1', title: 'api', account: 'Work', chat: false, agent: false },
      { id: 's2', title: 'api', account: 'Home', chat: true, agent: false },
      { id: 's3', title: 'worker', account: 'Work', chat: false, agent: true },
      { id: 's4', title: '', account: 'Work', chat: true, agent: true }
    ]
    expect(contextTargetItems(rows, ko)).toEqual(rows.map((s) => ({ value: s.id, label: before(s) })))
    expect(contextTargetName(rows[3])).toBe('')
  })

  it('offers an Antigravity or OpenCode tab after them in the same form, and not one showing a prompt', () => {
    const rows = [
      { id: 's1', title: 'api', account: 'Work', chat: false, agent: false },
      { id: 'agt_0123456789ab', title: 'Fix the build', account: 'OpenCode 계정', chat: false, agent: false, agentTab: { prompt: false } },
      { id: 'acp_0123456789ab', title: 'Review', account: 'OpenCode 계정', chat: true, agent: false, agentTab: { prompt: false } },
      // No name and no title: the registration label alone, never with a leading " · "
      { id: 'agt_ffffffffffff', title: '', account: 'Antigravity 계정', chat: false, agent: false, agentTab: { prompt: false } },
      { id: 'acp_ffffffffffff', title: '', account: 'OpenCode 계정', chat: true, agent: false, agentTab: { prompt: true } }
    ]
    expect(contextTargetItems(rows, ko)).toEqual([
      { value: 's1', label: 'api · Work' },
      { value: 'agt_0123456789ab', label: 'Fix the build · OpenCode 계정' },
      { value: 'acp_0123456789ab', label: 'Review · OpenCode 계정 · 대화창' },
      { value: 'agt_ffffffffffff', label: 'Antigravity 계정' },
      { value: 'acp_ffffffffffff', label: 'OpenCode 계정 · 대화창', disabled: true, meta: '확인 창이 떠 있음' }
    ])
    expect(contextTargetName(rows[1])).toBe('Fix the build')
    expect(contextTargetName(rows[3])).toBe('Antigravity 계정')
  })

  it('starts on the first row that can be picked', () => {
    expect(src).toMatch(/useState\(sessions\.find\(\(s\) => s\.agentTab\?\.prompt !== true\)\?\.id \?\? ''\)/)
    expect(src).toMatch(/const name = contextTargetName\(sessions\.find\(\(s\) => s\.id === target\)\)/)
  })

  it('says what was masked or cut, and warns of unsaved edits', () => {
    expect(src).toMatch(/masked > 0 && <span className="modal-hint">\{t\('context\.preview\.masked', \{ count: masked \}\)\}/)
    // Final review I4: a log keeps its end, and says so
    expect(src).toMatch(/cut === 'start' && <span className="modal-hint">\{t\('context\.preview\.cut'\)\}/)
    expect(src).toMatch(/cut === 'end' && <span className="modal-hint">\{t\('context\.preview\.cutEnd'\)\}/)
    // Final review C2 and M8: what was taken out, and that only the main selection goes
    expect(src).toMatch(/stripped > 0 && <span className="modal-hint">\{t\('context\.preview\.stripped', \{ count: stripped \}\)\}/)
    expect(src).toMatch(/mainOnly && <span className="modal-hint">\{t\('context\.preview\.mainOnly'\)\}/)
    expect(src).toMatch(/dirty && <span className="modal-hint warn">\{t\('context\.preview\.dirty'\)\}/)
  })

  // Spec W4: an old revision is warned about and selected again; the button cannot paste it.
  it('stops attaching once the file changed, and says why a session refused', () => {
    // Final review I3: attaching reads the file again, so it waits, and the button waits with it
    expect(src).toMatch(/const outcome = await onAttach\(target\)/)
    expect(src).toMatch(/disabled=\{target === '' \|\| changed \|\| busy\}/)
    expect(src).toMatch(/outcome === 'changed'/)
    expect(src).toMatch(/t\('preview\.design\.sendWaiting', \{ name \}\)/)
    expect(src).toMatch(/t\('context\.preview\.notReady'\)/)
  })

  it('says it only puts the text in the input, and closes on Escape', () => {
    expect(src).toContain("t('context.preview.hint')")
    // Final review M4: Escape with the session list open closes the list (Select takes it first), not the preview
    expect(src).toMatch(/if \(e\.key !== 'Escape' \|\| e\.defaultPrevented\) return/)
    expect(src).toMatch(/window\.addEventListener\('keydown', onKey\)\n/)
  })
})
