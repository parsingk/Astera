// Which GitLab project a Task's folder is (batch C design §6): its origin remote in every common form, matched to a
// connection by host, the connection's base path taken off; a project mapping the person set wins.
import { describe, it, expect } from 'vitest'
import { matchConnection, parseRemote } from '../lib/remote.mjs'

const conn = (id: string, origin: string, basePath = '') => ({ id, origin, basePath, tokenSecret: 'gitlab.a', label: id, agents: { on: false } })

describe('parseRemote', () => {
  // Review Focus 5
  it.each([
    ['https://h/group/proj.git', { host: 'h', path: 'group/proj' }],
    ['https://h:8443/gitlab/group/proj', { host: 'h', port: 8443, path: 'gitlab/group/proj' }],
    ['git@h:group/sub/proj.git', { host: 'h', path: 'group/sub/proj' }],
    ['ssh://git@h:2222/group/proj.git', { host: 'h', port: 2222, path: 'group/proj' }],
    ['https://oauth2:tok@gitlab.com/g/p.git', { host: 'gitlab.com', path: 'g/p' }],
    ['https://GitLab.Example.com/G/P/', { host: 'gitlab.example.com', path: 'G/P' }]
  ])('parses %s', (url, want) => expect(parseRemote(url)).toEqual(want))

  it('answers null for what is not a remote it can read', () => {
    for (const u of ['', 'C:\\repos\\p', '/srv/git/p.git', 'file:///srv/p.git', 'https://h/']) expect(parseRemote(u), u).toBeNull()
  })
})

describe('matchConnection', () => {
  it('matches by host and takes the connection base path off the remote path', () => {
    const c = conn('c1', 'https://h:8443', '/gitlab')
    expect(matchConnection(parseRemote('https://h:8443/gitlab/group/proj.git'), [c], null)).toEqual({ connection: c, projectPath: 'group/proj' })
    // over ssh the path has no base path
    expect(matchConnection(parseRemote('ssh://git@h:2222/group/proj.git'), [c], null)).toEqual({ connection: c, projectPath: 'group/proj' })
  })

  it('picks the connection whose base path the remote is under when two share a host', () => {
    const a = conn('a', 'https://h', '/a')
    const b = conn('b', 'https://h', '/b')
    expect(matchConnection(parseRemote('https://h/b/g/p.git'), [a, b], null)?.connection.id).toBe('b')
  })

  it('answers null when no connection has the host', () => {
    expect(matchConnection(parseRemote('https://other/g/p.git'), [conn('c1', 'https://h')], null)).toBeNull()
    expect(matchConnection(null, [conn('c1', 'https://h')], null)).toBeNull()
  })

  it('a mapping the person set wins, when its connection exists', () => {
    const c = conn('c1', 'https://h')
    expect(matchConnection(parseRemote('https://other/x/y.git'), [c], { connectionId: 'c1', projectPath: 'team/web' })).toEqual({ connection: c, projectPath: 'team/web' })
    expect(matchConnection(parseRemote('https://h/g/p.git'), [c], { connectionId: 'gone', projectPath: 'team/web' })).toEqual({ connection: c, projectPath: 'g/p' })
  })
})
