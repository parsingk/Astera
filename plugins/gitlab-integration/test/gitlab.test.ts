// How the plugin builds GitLab REST API v4 requests (batch C design §3): the address of a GitLab, served at a path or not,
// project paths as one encoded id, pages followed only on the same GitLab, and what an answer's status means.
import { describe, it, expect } from 'vitest'
import { loadUi } from './loadUi'

const { api } = loadUi(['lib/gitlab.js'])

describe('normalizeBase', () => {
  it('keeps the origin and a base path without its trailing slash', () => {
    expect(api.normalizeBase('https://gitlab.example.com/gitlab/')).toEqual({ ok: true, origin: 'https://gitlab.example.com', basePath: '/gitlab' })
    expect(api.normalizeBase('https://gitlab.com')).toEqual({ ok: true, origin: 'https://gitlab.com', basePath: '' })
    expect(api.normalizeBase('  https://h:8443/a/b  ')).toEqual({ ok: true, origin: 'https://h:8443', basePath: '/a/b' })
  })

  // Final review M13
  it('takes an address pasted with /api/v4 as the GitLab under it', () => {
    expect(api.normalizeBase('https://h/gitlab/api/v4/')).toEqual({ ok: true, origin: 'https://h', basePath: '/gitlab' })
    expect(api.normalizeBase('https://gitlab.com/api/v4')).toEqual({ ok: true, origin: 'https://gitlab.com', basePath: '' })
  })

  it('refuses http except on this computer, credentials in the address, a query or a hash, and what is not an address', () => {
    expect(api.normalizeBase('http://gitlab.example.com')).toEqual({ ok: false, problem: 'not-https' })
    expect(api.normalizeBase('http://localhost:8080')).toEqual({ ok: true, origin: 'http://localhost:8080', basePath: '' })
    expect(api.normalizeBase('http://127.0.0.1:8929/')).toEqual({ ok: true, origin: 'http://127.0.0.1:8929', basePath: '' })
    expect(api.normalizeBase('http://[::1]:8929')).toEqual({ ok: true, origin: 'http://[::1]:8929', basePath: '' })
    expect(api.normalizeBase('https://u:p@h')).toEqual({ ok: false, problem: 'credentials' })
    expect(api.normalizeBase('https://h/?a=1')).toEqual({ ok: false, problem: 'query-or-hash' })
    expect(api.normalizeBase('https://h/#x')).toEqual({ ok: false, problem: 'query-or-hash' })
    expect(api.normalizeBase('gitlab.example.com')).toEqual({ ok: false, problem: 'not-a-url' })
    expect(api.normalizeBase('ftp://h')).toEqual({ ok: false, problem: 'not-https' })
  })
})

describe('apiUrl and projectId', () => {
  // Review Focus 1 and 2: a base path stays in every URL, and a nested project path is one encoded id
  it('keeps a base path in every URL and encodes a nested path, dots and dashes included, as one id', () => {
    const conn = { origin: 'https://h', basePath: '/gitlab' }
    expect(api.apiUrl(conn, '/projects/' + api.projectId('g/sub/my.proj-x') + '/issues', { labels: 'astera', per_page: 100 })).toBe(
      'https://h/gitlab/api/v4/projects/g%2Fsub%2Fmy.proj-x/issues?labels=astera&per_page=100'
    )
    expect(api.apiUrl({ origin: 'https://gitlab.com', basePath: '' }, '/version')).toBe('https://gitlab.com/api/v4/version')
  })

  it('writes a list as key[]=value, and leaves out what is undefined', () => {
    expect(api.apiUrl({ origin: 'https://h', basePath: '' }, '/x', { 'scope': ['failed', 'canceled'], sha: undefined, page: 2 })).toBe(
      'https://h/api/v4/x?scope%5B%5D=failed&scope%5B%5D=canceled&page=2'
    )
  })

  it('takes a numeric project id as it is', () => {
    expect(api.projectId(42)).toBe('42')
    expect(api.projectId('42')).toBe('42')
  })
})

describe('nextPage', () => {
  const conn = { origin: 'https://h', basePath: '/gitlab' }
  it('follows x-next-page first, on the request it was given', () => {
    expect(api.nextPage({ 'x-next-page': '3' }, conn, 'https://h/gitlab/api/v4/projects/1/issues?page=2&per_page=100')).toBe(
      'https://h/gitlab/api/v4/projects/1/issues?page=3&per_page=100'
    )
    expect(api.nextPage({ 'x-next-page': '' }, conn, 'https://h/gitlab/api/v4/x')).toBeNull()
  })

  // Review Focus 1: a Link elsewhere is never followed, so a token is never sent there
  it('follows a Link next only on the same origin and base path', () => {
    expect(api.nextPage({ link: '<https://evil.example/gitlab/api/v4/x?page=2>; rel="next"' }, conn, 'https://h/gitlab/api/v4/x')).toBeNull()
    expect(api.nextPage({ link: '<https://h/other/api/v4/x?page=2>; rel="next"' }, conn, 'https://h/gitlab/api/v4/x')).toBeNull()
    expect(api.nextPage({ link: '<https://h/gitlab/api/v4/x?page=2>; rel="next", <https://h/gitlab/api/v4/x?page=9>; rel="last"' }, conn, 'https://h/gitlab/api/v4/x')).toBe(
      'https://h/gitlab/api/v4/x?page=2'
    )
    expect(api.nextPage({}, conn, 'https://h/gitlab/api/v4/x')).toBeNull()
  })
})

describe('classify', () => {
  const now = 1_000_000_000_000
  it('names what a status means', () => {
    expect(api.classify(200, {}, now)).toEqual({ kind: 'ok' })
    expect(api.classify(201, {}, now)).toEqual({ kind: 'ok' })
    expect(api.classify(401, {}, now)).toEqual({ kind: 'auth' })
    expect(api.classify(403, {}, now)).toEqual({ kind: 'forbidden' })
    expect(api.classify(404, {}, now)).toEqual({ kind: 'not-found' })
    expect(api.classify(500, {}, now)).toEqual({ kind: 'server' })
    expect(api.classify(502, {}, now)).toEqual({ kind: 'server' })
    expect(api.classify(409, {}, now)).toEqual({ kind: 'other' })
  })

  it('reads how long a rate limit asks to wait, at least a second and at most ten minutes', () => {
    expect(api.classify(429, { 'retry-after': '30' }, now)).toEqual({ kind: 'rate', waitMs: 30_000 })
    expect(api.classify(429, { 'ratelimit-reset': String(now / 1000 + 5) }, now)).toEqual({ kind: 'rate', waitMs: 5_000 })
    expect(api.classify(429, { 'retry-after': '9999' }, now)).toEqual({ kind: 'rate', waitMs: 600_000 })
    expect(api.classify(429, { 'retry-after': '0' }, now)).toEqual({ kind: 'rate', waitMs: 1_000 })
    expect(api.classify(429, {}, now)).toEqual({ kind: 'rate', waitMs: 60_000 })
  })

  it('names the token header GitLab reads', () => {
    expect(api.TOKEN_HEADER).toBe('PRIVATE-TOKEN')
  })
})
