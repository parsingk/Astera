// The SonarQube check's rules (PE-03): which server URLs it takes, the project key a sonar-project.properties names, and
// how long it waits between asks while no analysis is of the Task's commit.
import { describe, it, expect } from 'vitest'

const config = await import('../lib/config.mjs')

describe('serverBase', () => {
  it('takes https anywhere and http only on this computer, keeping a context path', () => {
    expect(config.serverBase('https://ci.example/sonar')).toMatchObject({ ok: true })
    expect(config.serverBase('https://ci.example/sonar').base.href).toBe('https://ci.example/sonar/')
    expect(config.serverBase('https://ci.example/sonar/').base.href).toBe('https://ci.example/sonar/')
    expect(config.serverBase('http://127.0.0.1:9000').base.href).toBe('http://127.0.0.1:9000/')
    for (const u of ['http://localhost:9000/', 'http://[::1]:9000', 'http://127.4.5.6/']) expect(config.serverBase(u).ok, u).toBe(true)
    for (const u of ['http://ci.example', 'http://128.0.0.1', 'ftp://ci.example', 'https://u:p@ci.example', 'https://ci.example/?a=1', 'https://ci.example/#a', 'not a url', '', '  ', undefined, 42]) {
      expect(config.serverBase(u).ok, String(u)).toBe(false)
    }
  })

  it('says why it refuses a URL, in a sentence', () => {
    for (const u of ['http://ci.example', 'not a url', '', 'https://u:p@ci.example', 'https://ci.example/?a=1']) {
      const r = config.serverBase(u)
      if (r.ok) throw new Error(u)
      expect(r.reason, u).toMatch(/^[A-Z].*[^.]$/)
      expect(r.reason).not.toContain('p@')
    }
  })
})

describe('projectKeyOf', () => {
  it('reads sonar.projectKey as a properties file writes it', () => {
    expect(config.projectKeyOf('sonar.projectKey=my-app\n')).toBe('my-app')
    expect(config.projectKeyOf('﻿# c\r\n! c\r\nsonar.projectKey : my:app \r\n')).toBe('my:app')
    expect(config.projectKeyOf('sonar.projectKey\tx\n')).toBe('x')
    expect(config.projectKeyOf('  sonar.projectKey=indented\n')).toBe('indented')
    expect(config.projectKeyOf('sonar.projectKey=first\nsonar.projectKey=last\n')).toBe('last')
    expect(config.projectKeyOf('#sonar.projectKey=no\nsonar.projectName=a\n')).toBeNull()
    expect(config.projectKeyOf('sonar.projectKeyX=no\n')).toBeNull()
    expect(config.projectKeyOf('sonar.projectKey=\n')).toBeNull()
    expect(config.projectKeyOf('')).toBeNull()
  })
})

describe('pendingWait', () => {
  it('waits 15 s, then twice as long each time, up to 120', () => {
    const since = new Date(0).toISOString()
    expect([0, 1, 2, 3, 4, 9].map((n) => config.pendingWait(n === 0 ? undefined : { pending: n, since }, 1000))).toEqual(
      [15, 30, 60, 120, 120, 120].map((wait) => ({ wait }))
    )
    expect([config.WAIT_FIRST_S, config.WAIT_MAX_S, config.ROUND_S]).toEqual([15, 120, 1800])
  })

  it('gives up when the next wait would cross the round’s 30 minutes from previous.since', () => {
    const since = '2026-12-04T00:00:00.000Z'
    const at = (s: number) => Date.parse(since) + s * 1000
    expect(config.pendingWait({ pending: 5, since }, at(1800 - 121))).toEqual({ wait: 120 })
    expect(config.pendingWait({ pending: 5, since }, at(1800 - 120))).toEqual({ giveUp: true })
    expect(config.pendingWait({ pending: 1, since }, at(1800 - 31))).toEqual({ wait: 30 })
    expect(config.pendingWait({ pending: 1, since }, at(1800 - 30))).toEqual({ giveUp: true })
  })

  // Review Focus 2
  it('starts the wait over without previous or with a since it cannot read', () => {
    expect(config.pendingWait(undefined, 5)).toEqual({ wait: 15 })
    expect(config.pendingWait({ pending: 3, since: 'yesterday' }, 5)).toEqual({ wait: 120 })
    expect(config.pendingWait({ pending: 0, since: '' }, 5)).toEqual({ wait: 15 })
    expect(config.pendingWait({ pending: Number.NaN, since: 'x' } as never, 5)).toEqual({ wait: 15 })
  })
})
