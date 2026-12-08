// Jira Integration's manifest (batch D design §2): a trusted plugin under the official scope with Host code that is a job
// source and a set of agent tools, with one panel, a sidebar view and a status bar item, reaching api.atlassian.com by its
// install (read) and each Jira site only by the person's grant.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseManifest } from '../../../src/core/plugins/manifest'

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = (file: string): Record<string, any> => JSON.parse(readFileSync(path.join(dir, file), 'utf8'))

const parsed = (): NonNullable<Extract<ReturnType<typeof parseManifest>, { ok: true }>['manifest']> => {
  const p = parseManifest(json('package.json'))
  if (!p.ok) throw new Error(p.problems.join('; '))
  return p.manifest
}

describe('Jira Integration’s manifest', () => {
  it('is a trusted plugin under the official scope that needs Astera 1.5.7', () => {
    const m = parsed()
    expect(m.name).toBe('@astera-app/jira-integration')
    expect(m.version).toBe('0.1.1')
    expect(m.apiVersion).toBe('2')
    expect(m.trust).toBe('trusted')
    expect(m.entry).toBe('index.mjs')
    expect(m.ui).toBe('ui/index.html')
    expect(m.minAsteraVersion).toBe('1.5.7')
    expect(json('package.json').private).toBe(true)
    expect(json('package.json').license).toBe('Apache-2.0')
  })

  it('is a job source and a set of agent tools, with the permissions they and the report cards need', () => {
    const m = parsed()
    expect(m.capabilities).toEqual(['job-source', 'agent-tool'])
    expect(m.permissions).toEqual(['commands.register', 'jobs.read', 'runs.read', 'tasks.read', 'network.request', 'panels.register', 'workspace.read'])
  })

  it('reads api.atlassian.com by its install and declares no other address', () => {
    expect(parsed().network).toEqual({ origins: [{ origin: 'https://api.atlassian.com', access: 'read' }] })
  })

  it('contributes one panel, its sidebar view, the command that opens it and a status bar item running that command', () => {
    expect(parsed().contributes).toEqual({
      panels: [{ id: 'jira', title: 'Jira' }],
      commands: [{ id: 'open', title: 'Open Jira', panel: 'jira' }],
      sidebar: [{ id: 'side', title: 'Jira', panel: 'jira', icon: 'ticket' }],
      statusBar: [{ id: 'waiting', text: 'Jira', command: 'open' }]
    })
  })

  it('offers agents four read tools and two that change Jira', () => {
    expect(parsed().agentTools?.map((t) => [t.name, t.effect])).toEqual([
      ['connections', 'read'],
      ['search_issues', 'read'],
      ['issue', 'read'],
      ['transitions', 'read'],
      ['comment_issue', 'change'],
      ['transition_issue', 'change']
    ])
  })

  it('has no dependency, so its folder installs as it is, and a lock file for npm ci', () => {
    const pkg = json('package.json')
    expect(pkg.dependencies).toBeUndefined()
    expect(json('package-lock.json').packages[''].version).toBe('0.1.1')
  })
})
