// Database Explorer's own text (PE-G design): English, Korean, Japanese and Spanish, chosen by the app's language from
// the panel's context, English when it names none or one the panel has no text for. No dash as sentence punctuation.
import { describe, it, expect } from 'vitest'
import { loadUi } from './loadUi'

const { text } = loadUi(['lib/text.js'])
const placeholders = (s: string): string[] => [...s.matchAll(/\{([a-zA-Z]+)\}/g)].map((m) => m[1]).sort()

describe('the panel’s text', () => {
  // HTTP Client agent tools final review: 'Asked by' in Korean, and a deadline that can be a date in Spanish
  it('says who asked and the deadline so they read well in Korean and Spanish', () => {
    expect(text.STRINGS.ko.agentBy).toBe('요청한 곳')
    expect(text.STRINGS.es.agentDeadline).not.toContain('antes de las')
  })

  it('has every key in all four languages and nothing else', () => {
    expect([...text.LANGS]).toEqual(['en', 'ko', 'ja', 'es'])
    const keys = Object.keys(text.STRINGS.en).sort()
    expect(keys.length).toBeGreaterThan(80)
    for (const lang of text.LANGS) {
      expect(Object.keys(text.STRINGS[lang]).sort(), lang).toEqual(keys)
      for (const k of keys) expect(String(text.STRINGS[lang][k]).trim(), `${lang}:${k}`).not.toBe('')
    }
  })

  it('says each problem, each way a job ends, and what read and write modes do', () => {
    for (const p of ['bad-message', 'unknown-type', 'bad-input', 'failed', 'timeout', 'production', 'no-plan', 'no-transaction', 'busy', 'no-result', 'cancelled', 'lease', 'read-mode'])
      expect(Object.keys(text.STRINGS.en), p).toContain(`problem.${p}`)
    expect(text.STRINGS.en['problem.read-mode']).toMatch(/commits before/)
    expect(text.STRINGS.en.readNote).toMatch(/read-only transaction/)
    expect(text.STRINGS.en.readNote).toMatch(/account that may only read/)
    expect(text.STRINGS.en.analyzeNote).toMatch(/runs the statement/)
    expect(text.STRINGS.en.autoCommitNote).toMatch(/cannot be rolled back/)
    expect(text.STRINGS.en.writeNote).toMatch(/2 minutes/)
  })

  // A particle after a placeholder depends on the word put there ("md를", not "md을"; "3으로", not "3로"): the Korean
  // text is written so none follows one
  // Plugin panel theme design: the connection picker, the row picks, the copy and its formats
  it('has the words of the picker, the row picks and the copy', () => {
    const keys = ['noProfilePicked', 'historyEmpty', 'resultTitle', 'pickAll', 'pickRow', 'rowsPicked', 'copy', 'copyFormat', 'copied', 'copyFailed', 'copyPressAgain', 'copyLoading', 'copyClipped', 'copyTooLarge', 'copyChanged', 'cellClipped', 'format.tsv', 'format.csv', 'format.json', 'format.insert']
    for (const k of keys) expect(Object.keys(text.STRINGS.en), k).toContain(k)
    expect(text.STRINGS.en['format.insert']).toContain('{table}')
    expect(Object.keys(text.STRINGS.en)).not.toContain('tablesIn')
  })

  // Mac check 2026-12-08: a press while Astera's file window was already open showed Astera's English sentence
  it('says a refusal for a question Astera already has open', () => {
    expect(Object.keys(text.STRINGS.en)).toContain('err.BUSY')
    expect(text.translator('ko')('err.BUSY')).not.toBe(text.STRINGS.en['err.BUSY'])
  })

  // Schema export and import design: the dialog, the approval card, each way an import ends, and the new problems
  it('has the words of saving a connection and reading a table', () => {
    expect(text.STRINGS.ko.profileSaved).toBe('{name} 연결을 저장했습니다. 접속을 누르면 연결됩니다.')
    for (const lang of text.LANGS) expect('savePassword' in text.STRINGS[lang], lang).toBe(false)
    expect(text.STRINGS.ko.menuRows).toBe('앞 100행 보기')
    expect(text.STRINGS.ko.menuSelect).toBe('SELECT 문 넣기')
    expect(text.STRINGS.ko.readOutsideTx).toBe('커밋하기 전 변경은 이 결과에 보이지 않습니다.')
  })

  it('has the words of export and import', () => {
    const keys = ['schemaExport', 'schemaImport', 'menuExport', 'exportScopeTables', 'exportCounts', 'exportSave', 'importRunOn', 'importDrops', 'dropRows', 'importSkipped', 'importDefiners', 'importRefused', 'importNoteMysql', 'importNotePostgres', 'importRunDrop', 'importProgress', 'importDone', 'importFailedMysql', 'importFailedPostgres', 'importStoppedMysql', 'importStoppedRunning', 'copyRest', 'saveRest', 'problem.import-busy', 'problem.no-upload', 'problem.no-rest', 'problem.too-large']
    for (const k of keys) expect(Object.keys(text.STRINGS.en), k).toContain(k)
    for (const w of ['grant', 'owner', 'default-privileges', 'gtid', 'binlog', 'meta', 'event']) expect(Object.keys(text.STRINGS.en)).toContain(`skip.${w}`)
    for (const w of ['data', 'database', 'use', 'users', 'lock', 'call', 'transaction', 'concurrently', 'not-in-transaction', 'global-set', 'unknown', 'meta', 'too-long', 'unclosed-string', 'unclosed-identifier', 'unclosed-comment', 'unclosed-dollar', 'string-mode', 'set-expression', 'owner-mixed'])
      expect(Object.keys(text.STRINGS.en)).toContain(`refused.${w}`)
    // Final review: the note named "the statement that failed" for an import cancelled or stopped too; a count of one
    // read "1 of 1 statements"
    expect(Object.keys(text.STRINGS.en)).toContain('importRestFrom')
    expect(Object.keys(text.STRINGS.en)).not.toContain('importRestNote')
    expect(text.STRINGS.en.importProgress).toBe('Ran {done} of {total}')
    for (const w of ['event', 'unreadable-routine', 'partitioned', 'partition', 'inherited', 'foreign', 'aggregate', 'range-type', 'base-type', 'policy', 'statistics', 'tablespace', 'event-trigger', 'publication'])
      expect(Object.keys(text.STRINGS.en)).toContain(`leftOut.${w}`)
    expect(text.STRINGS.ko.exportScopeTables).toBe('테이블 선택')
  })

  // Plugin agent tools design §3 to §5: the switch says where the data goes and to use an account that may only read
  it('has the words of agent tools', () => {
    const keys = [
      'agentsLabel',
      'agentsNote',
      'agentsProduction',
      'agentPill',
      'agentWriteTitle',
      'agentBy',
      'agentConn',
      'agentOwnTerminal',
      'agentNote',
      'agentDecline',
      'agentRun',
      'agentElsewhere',
      'agentElsewhereOne',
      'activityTitle',
      'activityScope',
      'activityEmpty',
      'activityRefresh',
      'outcome.done',
      'outcome.refused',
      'outcome.failed',
      'outcome.not-approved',
      'problem.no-request',
      'problem.not-allowed',
      'problem.profile-changed',
      'field.agents',
      'agentDeadline',
      'agentMore',
      'agentsNoProject'
    ]
    for (const k of keys) expect(Object.keys(text.STRINGS.en), k).toContain(k)
    expect(text.STRINGS.en.agentsNote).toMatch(/model provider/)
    expect(text.STRINGS.en.agentsNote).toMatch(/only read/)
    // Final review M4: a statement that commits at once shows its own note, beside the deadline every card shows
    expect(text.STRINGS.en.agentNote).not.toContain('{time}')
    expect(text.STRINGS.en.agentDeadline).toContain('{time}')
  })

  it('puts no Korean particle that depends on the word before right after a placeholder', () => {
    for (const [k, v] of Object.entries(text.STRINGS.ko)) expect(v as string, k).not.toMatch(/\}(?:을|를|이|가|은|는|과|와|으로|로)(?![가-힣])/)
  })

  it('has no dash as sentence punctuation', () => {
    for (const lang of text.LANGS) for (const [k, v] of Object.entries(text.STRINGS[lang])) expect(v as string, `${lang}:${k}`).not.toMatch(/[—–]/)
  })

  it('uses the same placeholders in every language', () => {
    for (const k of Object.keys(text.STRINGS.en)) {
      const want = placeholders(text.STRINGS.en[k])
      for (const lang of text.LANGS) expect(placeholders(text.STRINGS[lang][k]), `${lang}:${k}`).toEqual(want)
    }
  })

  it('translates by the app language, falls back to English, and reads a refusal’s code', () => {
    expect(text.translator('ko-KR')('run')).toBe(text.STRINGS.ko.run)
    expect(text.translator('fr')('run')).toBe(text.STRINGS.en.run)
    expect(text.translator('en')('saved', { name: 'a.md' })).toContain('a.md')
    expect(text.codeOf(new Error('NO_GESTURE: click'))).toBe('NO_GESTURE')
    expect(text.codeOf(new Error('boom'))).toBe('FAILED')
  })
})
