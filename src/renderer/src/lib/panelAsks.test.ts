import { describe, it, expect } from 'vitest'
import { createdPath, foldersOf, originAnswer, originConfirm, pickable, secretAnswer, secretConfirm } from './panelAsks'
import { t as translate } from '../../../core/i18n'

const t = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>): string => translate('en', key, vars)

describe('what a panel asks the person, as the app’s confirm modal shows it', () => {
  it('asks about an origin with sending as a choice, and Cancel holding the focus', () => {
    const r = originConfirm({ kind: 'origin', pluginName: 'HTTP Client', origin: 'http://localhost:3000', place: 'loopback', need: 'read' }, t)
    expect(r.title).toContain('HTTP Client')
    expect(r.body).toContain('http://localhost:3000')
    expect(r.body).toContain(t('plugins.ask.origin.computer'))
    expect(r.choices).toEqual([expect.objectContaining({ id: 'send', defaultChecked: false })])
    expect(r.focusNone).toBe(true)
    expect(r.confirmLabel).toBe(t('plugins.ask.origin.allow'))
    expect(r.cancelLabel).toBe(t('plugins.ask.origin.refuse'))
    const send = originConfirm({ kind: 'origin', pluginName: 'H', origin: 'https://a.com', place: 'public', need: 'send' }, t)
    expect(send.choices?.[0].defaultChecked).toBe(true)
    expect(send.body).not.toContain(t('plugins.ask.origin.computer'))
    expect(originConfirm({ kind: 'origin', pluginName: 'H', origin: 'http://10.0.0.2', place: 'private', need: 'read' }, t).body).toContain(t('plugins.ask.origin.network'))
  })

  it('reads the origin answer: allow with or without sending, refuse, or closed with no answer', () => {
    expect(originAnswer({ ok: true, checked: [] })).toEqual({ origin: 'read' })
    expect(originAnswer({ ok: true, checked: ['send'] })).toEqual({ origin: 'send' })
    expect(originAnswer({ ok: false, checked: [] })).toEqual({ origin: 'refuse' })
    // Escape or a click outside the prompt is no answer: it is not held for the run
    expect(originAnswer({ ok: false, checked: [], dismissed: true })).toEqual({ origin: 'later' })
  })

  it('asks for a secret in a password field, each origin a choice checked', () => {
    const r = secretConfirm({ kind: 'secret', pluginName: 'HTTP Client', name: 'token', label: 'GitHub token', origins: ['https://api.github.com', 'https://uploads.github.com'] }, t)
    expect(r.title).toContain('HTTP Client')
    expect(r.body).toContain('GitHub token')
    expect(r.input).toMatchObject({ secret: true })
    expect(r.choices?.map((c) => [c.id, c.defaultChecked])).toEqual([
      ['https://api.github.com', true],
      ['https://uploads.github.com', true]
    ])
  })

  it('reads the secret answer, nothing on cancel', () => {
    expect(secretAnswer({ ok: true, checked: ['https://a.com'], text: 'tok' })).toEqual({ secret: { value: 'tok', origins: ['https://a.com'] } })
    expect(secretAnswer({ ok: false, checked: [] })).toEqual({ secret: null })
    expect(secretAnswer({ ok: true, checked: [], text: '' })).toEqual({ secret: null })
  })
})

describe('the pickers over the project', () => {
  const root = '/work/proj'
  const files = ['/work/proj/docs/flow.mmd', '/work/proj/README.md', '/work/proj/docs/deep/a.MMD', '/work/proj/src/x.ts']

  it('offers only the files of the panel’s types, any when it names none', () => {
    expect(pickable(files, ['mmd'])).toEqual(['/work/proj/docs/flow.mmd', '/work/proj/docs/deep/a.MMD'])
    expect(pickable(files, [])).toEqual(files)
  })

  it('lists the project and every folder that holds a file', () => {
    expect(foldersOf(files, root)).toEqual(['', 'docs', 'docs/deep', 'src'])
  })

  it('makes the new file’s path from a folder and a name of an allowed type', () => {
    expect(createdPath(root, 'docs', 'new.mmd', ['mmd'])).toBe('/work/proj/docs/new.mmd')
    expect(createdPath(root, '', 'new.mmd', [])).toBe('/work/proj/new.mmd')
    expect(createdPath(root, 'docs', 'new.txt', ['mmd'])).toBeNull()
    expect(createdPath(root, 'docs', '../x.mmd', ['mmd'])).toBeNull()
    expect(createdPath(root, 'docs', '', ['mmd'])).toBeNull()
    expect(createdPath(root, 'docs', 'a/b.mmd', [])).toBeNull()
  })
})
