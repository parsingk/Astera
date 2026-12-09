// The Git-flow dialogs (git panel design §10, board G5e 4): setup with the git-flow program's names, a start that says
// the branch it makes and where from, and a finish with the tag (release and hotfix only), the delete choice and the
// agent sessions inside.
import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

vi.mock('../../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string, p?: Record<string, unknown>) => (p ? key + JSON.stringify(p) : key) })
}))
const { GitFlowSetupDialog, GitFlowStartDialog, GitFlowFinishDialog, flowSetupDefaults, flowSetupOff, flowStartOff } = await import('./GitFlowDialogs')

const SRC = readFileSync(fileURLToPath(new URL('./GitFlowDialogs.tsx', import.meta.url)), 'utf8')
const CFG = { production: 'main', develop: 'develop', feature: 'feature/', release: 'release/', hotfix: 'hotfix/', versionTag: 'v' }
const noop = (): void => {}

describe('GitFlowSetupDialog', () => {
  it('starts on main if it exists, else master, else the current branch, with the git-flow program prefixes', () => {
    expect(flowSetupDefaults(['develop', 'main', 'master'], 'develop')).toEqual(CFG)
    expect(flowSetupDefaults(['master', 'x'], 'x').production).toBe('master')
    expect(flowSetupDefaults(['trunk', 'x'], 'trunk').production).toBe('trunk')
    expect(flowSetupDefaults([], null).production).toBe('')
  })

  it('keeps 설정 off while a branch is missing or refused, the two branches are the same, or a prefix makes no name', () => {
    const branches = ['main', 'develop']
    expect(flowSetupOff(CFG, branches)).toBe(false)
    expect(flowSetupOff({ ...CFG, develop: 'new-develop' }, branches)).toBe(false)
    expect(flowSetupOff({ ...CFG, versionTag: '' }, branches)).toBe(false)
    for (const bad of [{ production: 'trunk' }, { develop: 'a..b' }, { develop: 'main' }, { feature: '' }, { release: 'r..' }, { hotfix: '/h' }, { versionTag: 'v..' }]) {
      expect(flowSetupOff({ ...CFG, ...bad }, branches), JSON.stringify(bad)).toBe(true)
    }
  })

  it('draws the six fields and says develop is made when missing', () => {
    const html = renderToStaticMarkup(React.createElement(GitFlowSetupDialog, { branches: ['main'], current: 'main', onSubmit: noop, onCancel: noop }))
    for (const k of ['production', 'develop', 'feature', 'release', 'hotfix', 'versionTag']) expect(html).toContain(`git.flow.field.${k}`)
    expect(html).toContain('git.flow.setupBody')
    expect(html).toContain('value="main"')
    expect(html).toContain('value="feature/"')
  })
})

describe('GitFlowStartDialog', () => {
  it('says the branch it makes and its start point: develop for a feature, production for a hotfix', () => {
    const feature = renderToStaticMarkup(React.createElement(GitFlowStartDialog, { kind: 'feature', config: CFG, onSubmit: noop, onCancel: noop }))
    expect(feature).toContain('git.flow.startTitle.feature')
    expect(feature).toContain('git.flow.startMakes{&quot;branch&quot;:&quot;feature/…&quot;,&quot;base&quot;:&quot;develop&quot;}')
    const hotfix = renderToStaticMarkup(React.createElement(GitFlowStartDialog, { kind: 'hotfix', config: CFG, onSubmit: noop, onCancel: noop }))
    expect(hotfix).toContain('&quot;base&quot;:&quot;main&quot;')
  })

  it('keeps 시작 off for no name and for a name git refuses after the prefix', () => {
    expect(flowStartOff('feature/', '')).toBe(true)
    expect(flowStartOff('feature/', 'a..b')).toBe(true)
    expect(flowStartOff('feature/', 'x.lock')).toBe(true)
    expect(flowStartOff('feature/', 'catalog-search')).toBe(false)
  })
})

describe('GitFlowFinishDialog', () => {
  const render = (kind: 'feature' | 'release' | 'hotfix', agentLines?: string): string =>
    renderToStaticMarkup(React.createElement(GitFlowFinishDialog, { finish: { kind, name: '1.6.0' }, config: CFG, agentLines, onSubmit: noop, onCancel: noop }))

  it('shows the tag only for a release or hotfix, filled with the version tag prefix and the name', () => {
    expect(render('release')).toContain('value="v1.6.0"')
    expect(render('hotfix')).toContain('git.flow.field.tag')
    expect(render('feature')).not.toContain('git.flow.field.tag')
  })

  it('says where it merges, starts with 마친 뒤 브랜치 지우기 on, and names the agent sessions inside', () => {
    expect(render('release')).toContain('git.flow.finishBody.release{&quot;branch&quot;:&quot;release/1.6.0&quot;,&quot;production&quot;:&quot;main&quot;,&quot;develop&quot;:&quot;develop&quot;}')
    expect(render('feature')).toContain('git.flow.finishBody.feature{&quot;branch&quot;:&quot;feature/1.6.0&quot;,&quot;develop&quot;:&quot;develop&quot;}')
    expect(render('release')).toMatch(/<input type="checkbox" checked=""/)
    const withAgents = render('release', 'Claude line\nCodex line')
    expect(withAgents).toContain('Claude line')
    expect(withAgents).toContain('git.flow.finishAgents')
    expect(render('release')).not.toContain('git.flow.finishAgents')
  })

  it('sends the tag only for a release or hotfix, and keeps 마치기 off for a tag git refuses', () => {
    expect(SRC).toMatch(/onSubmit\(\{ kind: finish\.kind, name: finish\.name, tag: tagged \? tag : '', deleteBranch \}\)/)
    expect(SRC).toMatch(/const off = tagged && tag !== '' && badRefName\(tag\)/)
  })

  it('keeps Tab inside and closes on Escape in each dialog', () => {
    expect(SRC.match(/useDialogFocus\(box, true, \{/g)).toHaveLength(3)
  })
})
