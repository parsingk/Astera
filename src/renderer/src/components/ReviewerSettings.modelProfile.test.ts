// Settings › 검토자: the model profile an OpenCode reviewer reviews on (model profiles design 3.7, Ruling 18). Right under
// the reviewer choice, ModelProfileField with the chosen registration's preset, so it draws itself only for an OpenCode
// reviewer with an active profile; every other choice, and automatic, show the group exactly as before. A reviewer chosen
// again drops the profile picked for the one before. This suite has no DOM, so the group is called as a function with a
// stand-in for React's hooks, as the New Task form's suite does (NewTaskModal.reviewer.test.ts).
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ExternalReviewer, ReviewerSettings as Settings } from '../../../core/settings/externalReviewers'
import type { ModelProfile } from '../../../core/modelProfiles/types'

const hooks = vi.hoisted(() => {
  let slots: unknown[] = []
  let at = 0
  let effects: Array<{ run: () => unknown; deps?: unknown[] }> = []
  let mounted: Array<{ deps?: unknown[]; cleanup: unknown }> = []
  return {
    reset(): void {
      slots = []
      at = 0
      effects = []
      mounted = []
    },
    render<R>(component: () => R): R {
      at = 0
      effects = []
      const out = component()
      effects.forEach((e, k) => {
        const last = mounted[k]
        if (last !== undefined && e.deps !== undefined && last.deps !== undefined && e.deps.every((d, j) => Object.is(d, last.deps![j]))) return
        if (typeof last?.cleanup === 'function') (last.cleanup as () => void)()
        mounted[k] = { deps: e.deps, cleanup: e.run() }
      })
      return out
    },
    useState<T>(init: T | (() => T)): [T, (v: T | ((old: T) => T)) => void] {
      const k = at++
      if (!(k in slots)) slots[k] = typeof init === 'function' ? (init as () => T)() : init
      return [slots[k] as T, (v) => void (slots[k] = typeof v === 'function' ? (v as (old: T) => T)(slots[k] as T) : v)]
    },
    useRef<T>(init: T): { current: T } {
      const k = at++
      if (!(k in slots)) slots[k] = { current: init }
      return slots[k] as { current: T }
    },
    useEffect(run: () => unknown, deps?: unknown[]): void {
      effects.push({ run, deps })
    }
  }
})

vi.mock('react', async (importOriginal) => {
  const real = await importOriginal<typeof import('react')>()
  return { ...real, useState: hooks.useState, useEffect: hooks.useEffect, useRef: hooks.useRef }
})
vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'en', t: (key: string, p?: Record<string, unknown>) => (p ? `${key} ${JSON.stringify(p)}` : key) })
}))
let profiles: ModelProfile[] = []
let loaded = true
vi.mock('../lib/modelProfiles', () => ({ useModelProfiles: () => ({ profiles, allowedEndpoints: [], loaded }), reloadModelProfiles: async () => {} }))

const { ReviewerSettings } = await import('./ReviewerSettings')
const { ModelProfileField } = await import('./ModelProfileField')

type El = React.ReactElement<Record<string, unknown>>
function elements(node: unknown): El[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (node === null || typeof node !== 'object' || !('props' in node)) return []
  const el = node as El
  return [el, ...elements(el.props.children)]
}

const MP = 'mp_0123456789ab'
const GPT: ModelProfile = {
  id: MP, revision: 1, name: 'GPT OSS', agentProviderId: 'opencode', modelProviderId: 'ollama', modelId: 'gpt-oss:20b', runtimeId: 'local',
  authKind: 'local-no-auth', endpoint: { baseUrl: 'http://127.0.0.1:11434' }, billingKind: 'local', allowInCollaboration: true, status: 'active', createdAt: '', updatedAt: ''
}
const OC: ExternalReviewer = { id: 'ext_0000c0de', name: 'OpenCode', command: 'opencode', args: ['acp'], preset: 'opencode' }
const AGY: ExternalReviewer = { id: 'ext_0000a9a9', name: 'Google Antigravity', command: 'agy', args: ['acp'], preset: 'antigravity' }
const CUSTOM: ExternalReviewer = { id: 'ext_0000beef', name: 'Mine', command: 'mine', args: [] }

let stored: Settings
const saves: Settings[] = []
const settle = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await Promise.resolve()
}

/** The group as it renders once the settings are read (the first read and the read after the agent search). */
async function shown(s: Settings): Promise<unknown> {
  stored = s
  hooks.render(() => ReviewerSettings())
  await settle()
  return hooks.render(() => ReviewerSettings())
}
const fieldOf = (tree: unknown): El | undefined => elements(tree).find((e) => e.type === ModelProfileField)
/** Every element but the model profile field, as type and props without children, handlers or the select's value: what
 *  the group draws whichever reviewer is chosen. */
const outline = (tree: unknown): string =>
  JSON.stringify(
    elements(tree)
      .filter((e) => e.type !== ModelProfileField)
      .map((e) => ({
        type: typeof e.type === 'string' ? e.type : ((e.type as { name?: string }).name ?? '?'),
        props: Object.fromEntries(Object.entries(e.props).filter(([k, v]) => k !== 'children' && k !== 'value' && typeof v !== 'function'))
      }))
  )

beforeEach(() => {
  hooks.reset()
  saves.length = 0
  profiles = [GPT]
  ;(globalThis as { window?: unknown }).window = {
    api: {
      settings: {
        getReviewerSettings: async () => stored,
        setReviewerSettings: async (v: Settings) => {
          saves.push(v)
          return v
        },
        // Custom agents (Task 10): the group reads which registrations are confirmed on mount and after every save
        agentStates: async () => ({ trusted: [OC.id, AGY.id, CUSTOM.id], stored: {} })
      },
      agentAccounts: { state: async () => ({}) }
    }
  }
})

describe('Settings › 검토자 model profile field', () => {
  it('is right under the reviewer choice with the OpenCode preset and the stored profile, and draws the field', async () => {
    const tree = await shown({ reviewers: [OC, AGY], reviewBy: OC.id, reviewByModelProfile: MP })
    const field = fieldOf(tree)
    expect(field?.props).toMatchObject({ preset: 'opencode', value: MP })
    expect(renderToStaticMarkup(field!)).toContain('<div class="field">')
    // Right under the 검토자 row: the element after the row, before the hints
    const group = elements(tree)[0]
    const kids = (group.props.children as unknown[]).filter((k) => k !== false && k !== null && k !== undefined)
    expect((kids[0] as El).props.className).toBe('settings-row')
    expect((kids[1] as El).type).toBe(ModelProfileField)
  })

  it('draws nothing for automatic, an Antigravity or a custom reviewer, or an OpenCode one with no active profile, and the group is as before', async () => {
    const baseline = async (s: Settings): Promise<string> => {
      hooks.reset()
      const tree = await shown(s)
      const field = fieldOf(tree)
      if (field !== undefined) expect(renderToStaticMarkup(field), JSON.stringify(s.reviewBy)).toBe('')
      return outline(tree)
    }
    for (const reviewBy of [null, AGY.id, CUSTOM.id]) {
      const s: Settings = { reviewers: [OC, AGY, CUSTOM], reviewBy }
      const tree = await shown(s)
      expect(fieldOf(tree)?.props.preset).not.toBe('opencode')
      await baseline(s)
    }
    profiles = []
    await baseline({ reviewers: [OC], reviewBy: OC.id })
    // The rest of the group is the same whatever the choice: only the field's own drawing differs
    profiles = [GPT]
    hooks.reset()
    const forOpencode = outline(await shown({ reviewers: [OC, AGY], reviewBy: OC.id }))
    hooks.reset()
    const forAgy = outline(await shown({ reviewers: [OC, AGY], reviewBy: AGY.id }))
    expect(forOpencode).toBe(forAgy)
  })

  // Fix round 1: a stored profile archived or deleted since stays the selected item, marked, so the person sees why the
  // reviews fail (they keep failing closed) and can switch
  it('keeps a stored profile that was archived or deleted since as the selected item', async () => {
    profiles = [{ ...GPT, status: 'archived' }]
    const tree = await shown({ reviewers: [OC], reviewBy: OC.id, reviewByModelProfile: MP })
    const field = fieldOf(tree)
    expect(field?.props).toMatchObject({ preset: 'opencode', value: MP, keepUnusable: true })
    const html = renderToStaticMarkup(field!)
    expect(html).toContain('GPT OSS')
    expect(html).toContain('settings.modelProfiles.status.archived')
    // Deleted: once the list is read (loaded), its id with the deleted word; before that, nothing special
    profiles = []
    loaded = true
    const deleted = renderToStaticMarkup(fieldOf(hooks.render(() => ReviewerSettings()))!)
    expect(deleted).toContain(MP)
    expect(deleted).toContain('modelProfiles.pick.deleted')
    loaded = false
    expect(renderToStaticMarkup(fieldOf(hooks.render(() => ReviewerSettings()))!)).toBe('')
    loaded = true
  })

  it('a pick saves reviewByModelProfile beside reviewBy, and choosing another reviewer drops it', async () => {
    const tree = await shown({ reviewers: [OC, AGY], reviewBy: OC.id })
    ;(fieldOf(tree)!.props.onChange as (id: string) => void)(MP)
    await settle()
    expect(saves.at(-1)).toEqual({ reviewers: [OC, AGY], reviewBy: OC.id, reviewByModelProfile: MP })
    const again = hooks.render(() => ReviewerSettings())
    const select = elements(again).find((e) => e.props.ariaLabel === 'settings.reviewer.title')!
    ;(select.props.onChange as (v: string) => void)(AGY.id)
    await settle()
    expect(saves.at(-1)).toEqual({ reviewers: [OC, AGY], reviewBy: AGY.id })
    expect(fieldOf(hooks.render(() => ReviewerSettings()))?.props.value).toBe('')
  })
})

// Model profiles design 3.11 (controller ruling 19): 다른 모델 요구, a label.check-small box beside the reviewer choice, shown
// whatever the choice (it is for account reviewers and agent reviewers alike), saved as reviewRequireDifferentModel: true
// beside reviewBy and left out when unticked. Nothing else of the group changes.
describe('Settings › 검토자 다른 모델 요구 box', () => {
  const boxOf = (tree: unknown): El | undefined =>
    elements(tree).find((e) => e.type === 'label' && e.props.className === 'check-small' && elements(e.props.children).some((c) => c.type === 'input'))
  const inputOf = (tree: unknown): El => elements(boxOf(tree)!.props.children).find((c) => c.type === 'input')!

  it('is a label.check-small checkbox right after the reviewer choice, for automatic, an agent and an OpenCode reviewer alike', async () => {
    for (const reviewBy of [null, AGY.id, OC.id]) {
      hooks.reset()
      const tree = await shown({ reviewers: [OC, AGY], reviewBy })
      const box = boxOf(tree)
      expect(box, String(reviewBy)).toBeDefined()
      expect(inputOf(tree).props).toMatchObject({ type: 'checkbox', checked: false })
      expect(renderToStaticMarkup(box!)).toContain('modelProfiles.review.requireDifferent')
      // In the group, beside the choice: after the 검토자 row and its model profile field, before the hints
      const group = elements(tree)[0]
      const kids = (group.props.children as unknown[]).filter((k) => k !== false && k !== null && k !== undefined)
      expect((kids[0] as El).props.className).toBe('settings-row')
      expect((kids[1] as El).type).toBe(ModelProfileField)
      expect(kids[2]).toBe(box)
    }
  })

  it('shows the stored value, and ticking or unticking saves reviewRequireDifferentModel beside reviewBy', async () => {
    let tree = await shown({ reviewers: [OC, AGY], reviewBy: AGY.id })
    ;(inputOf(tree).props.onChange as (e: unknown) => void)({ target: { checked: true } })
    await settle()
    expect(saves.at(-1)).toEqual({ reviewers: [OC, AGY], reviewBy: AGY.id, reviewRequireDifferentModel: true })
    tree = hooks.render(() => ReviewerSettings())
    expect(inputOf(tree).props.checked).toBe(true)
    // Choosing another reviewer keeps it: it is for every reviewer
    const select = elements(tree).find((e) => e.props.ariaLabel === 'settings.reviewer.title')!
    ;(select.props.onChange as (v: string) => void)('')
    await settle()
    expect(saves.at(-1)).toEqual({ reviewers: [OC, AGY], reviewBy: null, reviewRequireDifferentModel: true })
    tree = hooks.render(() => ReviewerSettings())
    ;(inputOf(tree).props.onChange as (e: unknown) => void)({ target: { checked: false } })
    await settle()
    expect(saves.at(-1)).toEqual({ reviewers: [OC, AGY], reviewBy: null })
    expect(inputOf(hooks.render(() => ReviewerSettings())).props.checked).toBe(false)
    // A stored tick is shown ticked
    hooks.reset()
    expect(inputOf(await shown({ reviewers: [OC], reviewBy: null, reviewRequireDifferentModel: true })).props.checked).toBe(true)
  })

  it('cannot be used before the settings are read', () => {
    stored = { reviewers: [], reviewBy: null }
    const tree = hooks.render(() => ReviewerSettings())
    expect(inputOf(tree).props.disabled).toBe(true)
  })
})
