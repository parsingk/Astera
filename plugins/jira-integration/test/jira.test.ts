// The panel's and the Host code's shared Jira helpers (ui/lib/jira.js, batch D design §2 to §5): sites, API bases, JQL built
// and quoted by the plugin (never typed), the dates JQL reads in the account's zone, and Atlassian Document Format.
import { describe, it, expect } from 'vitest'
import { loadUi } from './loadUi'

const jira = loadUi(['lib/jira.js'])

describe('quote', () => {
  it('makes one JQL string of anything, escaping backslashes and quotes and flattening line ends', () => {
    expect(jira.quote('a"b\\c')).toBe('"a\\"b\\\\c"')
    expect(jira.quote('x\ny')).toBe('"x y"')
    expect(jira.quote('x\r\n\ty\u0000z')).toBe('"x   y z"')
    expect(jira.quote('ORDER BY updated')).toBe('"ORDER BY updated"')
  })
})

describe('buildJql', () => {
  it('joins the structured filters, every value quoted, newest updated first', () => {
    expect(
      jira.buildJql({ project: 'ENG', labels: ['astera', 'needs "review"'], assignee: 'me', types: ['Bug'], statusCategories: ['To Do'] })
    ).toBe(
      'project = "ENG" AND labels in ("astera", "needs \\"review\\"") AND assignee = currentUser() AND issuetype in ("Bug") AND statusCategory in (2) ORDER BY updated DESC'
    )
  })
  it('says unassigned and anyone as JQL does', () => {
    expect(jira.buildJql({ project: 'ENG', assignee: 'unassigned' })).toBe('project = "ENG" AND assignee is EMPTY ORDER BY updated DESC')
    expect(jira.buildJql({ project: 'ENG', assignee: 'anyone' })).toBe('project = "ENG" ORDER BY updated DESC')
  })
  it('adds the checkpoint and a text search, each quoted', () => {
    expect(jira.buildJql({ project: 'ENG', updatedSince: '2026-12-07 10:00' })).toBe('project = "ENG" AND updated >= "2026-12-07 10:00" ORDER BY updated DESC')
    expect(jira.buildJql({ project: 'ENG', text: 'login "fails"' })).toBe('project = "ENG" AND text ~ "login fails" ORDER BY updated DESC')
  })
  // Final review M4: Jira reads the inside of a text search as Lucene, where these characters are syntax and answer 400
  it('takes the Lucene syntax characters out of a text search, and leaves out a search with nothing else', () => {
    expect(jira.buildJql({ project: 'ENG', text: 'login (fails' + '\\' })).toBe('project = "ENG" AND text ~ "login fails" ORDER BY updated DESC')
    expect(jira.buildJql({ project: 'ENG', text: 'a+b && c:d [x]~ ^y* /z!' })).toBe('project = "ENG" AND text ~ "a b c d x y z" ORDER BY updated DESC')
    expect(jira.buildJql({ project: 'ENG', text: '()?' })).toBe('project = "ENG" ORDER BY updated DESC')
  })
  it('writes status categories by their fixed ids, which a site in any language reads the same', () => {
    expect(jira.buildJql({ project: 'ENG', statusCategories: ['To Do', 'In Progress', 'Done'] })).toBe('project = "ENG" AND statusCategory in (2, 4, 3) ORDER BY updated DESC')
  })
  it('keeps a value that looks like JQL a value', () => {
    expect(jira.buildJql({ project: 'ENG', labels: ['x") OR project = "OPS'] })).toBe('project = "ENG" AND labels in ("x\\") OR project = \\"OPS") ORDER BY updated DESC')
  })
  it('narrows to issue ids, numbers only', () => {
    expect(jira.buildJql({ project: 'ENG', ids: ['10001', '10002'] })).toBe('project = "ENG" AND id in (10001, 10002) ORDER BY updated DESC')
    expect(() => jira.buildJql({ project: 'ENG', ids: ['1) OR (1=1'] })).toThrow()
  })
  it('leaves out empty lists', () => {
    expect(jira.buildJql({ project: 'ENG', labels: [], types: [], statusCategories: [] })).toBe('project = "ENG" ORDER BY updated DESC')
  })
})

describe('classify', () => {
  const T = Date.parse('2026-12-07T10:00:00Z')
  it('names what an answer means', () => {
    expect(jira.classify(200, {}, T)).toEqual({ kind: 'ok' })
    expect(jira.classify(401, {}, T)).toEqual({ kind: 'auth' })
    expect(jira.classify(403, {}, T)).toEqual({ kind: 'forbidden' })
    expect(jira.classify(404, {}, T)).toEqual({ kind: 'not-found' })
    expect(jira.classify(503, {}, T)).toEqual({ kind: 'server' })
    expect(jira.classify(400, {}, T)).toEqual({ kind: 'other' })
  })
  it('waits as long as a 429 asks, from Retry-After in seconds, 1 s to 10 minutes, a minute when it says nothing', () => {
    expect(jira.classify(429, { 'Retry-After': '30' }, T)).toEqual({ kind: 'rate', waitMs: 30_000 })
    expect(jira.classify(429, { 'retry-after': '99999' }, T)).toEqual({ kind: 'rate', waitMs: 600_000 })
    expect(jira.classify(429, {}, T)).toEqual({ kind: 'rate', waitMs: 60_000 })
  })
})

describe('jqlDate', () => {
  it('writes a time in the account’s zone to the minute, as JQL reads it', () => {
    expect(jira.jqlDate(Date.UTC(2026, 11, 7, 1, 5), 'Asia/Seoul')).toBe('2026-12-07 10:05')
    expect(jira.jqlDate(Date.UTC(2026, 11, 7, 1, 5), 'UTC')).toBe('2026-12-07 01:05')
    expect(jira.jqlDate(Date.UTC(2026, 0, 1, 3, 0), 'America/Los_Angeles')).toBe('2025-12-31 19:00')
  })
  it('falls back to UTC for a zone it does not know', () => {
    expect(jira.jqlDate(Date.UTC(2026, 11, 7, 1, 5), 'Not/AZone')).toBe('2026-12-07 01:05')
  })
  it('knows which zones it can write a date in', () => {
    expect(jira.knownZone('Asia/Seoul')).toBe(true)
    expect(jira.knownZone('Not/AZone')).toBe(false)
    expect(jira.knownZone('')).toBe(false)
  })
})

describe('goodProjectKey', () => {
  it('takes a Jira project key and nothing else', () => {
    expect(jira.goodProjectKey('ENG')).toBe(true)
    expect(jira.goodProjectKey('A1_B')).toBe(true)
    expect(jira.goodProjectKey('eng')).toBe(false)
    expect(jira.goodProjectKey('E')).toBe(false)
    expect(jira.goodProjectKey('1ENG')).toBe(false)
    expect(jira.goodProjectKey('ENG"')).toBe(false)
    expect(jira.goodProjectKey('A'.repeat(31))).toBe(false)
  })
})

describe('normalizeSite', () => {
  it('keeps the origin of a site address', () => {
    expect(jira.normalizeSite('https://acme.atlassian.net/jira/software/')).toEqual({ ok: true, site: 'https://acme.atlassian.net' })
    expect(jira.normalizeSite('  https://jira.acme.com  ')).toEqual({ ok: true, site: 'https://jira.acme.com' })
    expect(jira.normalizeSite('http://127.0.0.1:18940')).toEqual({ ok: true, site: 'http://127.0.0.1:18940' })
  })
  it('names what is wrong', () => {
    expect(jira.normalizeSite('http://acme.atlassian.net')).toEqual({ ok: false, problem: 'pNotHttps' })
    expect(jira.normalizeSite('https://u:p@acme.atlassian.net')).toEqual({ ok: false, problem: 'pCredentials' })
    expect(jira.normalizeSite('https://acme.atlassian.net/?a=1')).toEqual({ ok: false, problem: 'pQueryOrHash' })
    expect(jira.normalizeSite('acme')).toEqual({ ok: false, problem: 'pNotAUrl' })
  })
})

describe('apiBase', () => {
  it('is the site’s REST v3, or api.atlassian.com for a token with scopes', () => {
    expect(jira.apiBase({ site: 'https://acme.atlassian.net', scoped: false })).toBe('https://acme.atlassian.net/rest/api/3')
    expect(jira.apiBase({ site: 'https://acme.atlassian.net', scoped: true, cloudId: 'c0ffee-1' })).toBe('https://api.atlassian.com/ex/jira/c0ffee-1/rest/api/3')
  })
})

describe('adfToText', () => {
  const doc = {
    type: 'doc',
    version: 1,
    content: [
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Steps' }] },
      { type: 'bulletList', content: [
        { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Open the page' }] }] },
        { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Press ' }, { type: 'text', text: 'Reset', marks: [{ type: 'strong' }] }] }] }
      ] },
      { type: 'codeBlock', content: [{ type: 'text', text: 'npm test' }] },
      { type: 'paragraph', content: [
        { type: 'text', text: 'see ' },
        { type: 'text', text: 'the log', marks: [{ type: 'link', attrs: { href: 'https://x.y/log' } }] },
        { type: 'text', text: ' and ask ' },
        { type: 'mention', attrs: { id: 'a1', text: '@Kim' } }
      ] }
    ]
  }
  it('reads headings, lists, code, links and mentions as text lines', () => {
    expect(jira.adfToText(doc)).toBe('Steps\n- Open the page\n- Press Reset\nnpm test\nsee the log (https://x.y/log) and ask @Kim')
  })
  it('cuts at the limit', () => {
    expect(jira.adfToText(doc, 10)).toBe('Steps\n- Op')
  })
  it('answers an empty text for nothing it can read', () => {
    expect(jira.adfToText(null)).toBe('')
    expect(jira.adfToText({ type: 'doc' })).toBe('')
  })
})

describe('transitionLabel', () => {
  it('names a transition by its name, and the status it moves to only when that is another word', () => {
    expect(jira.transitionLabel({ name: 'Done', to: 'Done' })).toBe('Done')
    expect(jira.transitionLabel({ name: 'Start progress', to: 'In Progress' })).toBe('Start progress → In Progress')
    expect(jira.transitionLabel({ name: 'Reopen', to: '' })).toBe('Reopen')
  })
})

describe('textToAdf', () => {
  it('makes a paragraph per block and links of the addresses in it', () => {
    expect(jira.textToAdf('a\nb\n\nsee https://x.y/z now')).toEqual({
      type: 'doc',
      version: 1,
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'a' }, { type: 'hardBreak' }, { type: 'text', text: 'b' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'see ' }, { type: 'text', text: 'https://x.y/z', marks: [{ type: 'link', attrs: { href: 'https://x.y/z' } }] }, { type: 'text', text: ' now' }] }
      ]
    })
  })
  it('makes one empty paragraph of an empty text', () => {
    expect(jira.textToAdf('')).toEqual({ type: 'doc', version: 1, content: [{ type: 'paragraph', content: [] }] })
  })
})
