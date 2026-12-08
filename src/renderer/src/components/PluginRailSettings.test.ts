// Settings › Plugins › Left rail: which plugins show a button on the left rail, and in what order (the person,
// 2026-12-08)
import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { t as translate, type MessageKey, type MessageParams } from '../../../core/i18n'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'en', t: (key: MessageKey, params?: MessageParams) => translate('en', key, params), tm: (m: unknown) => String(m) })
}))
const { PluginRailSettings, railKeyMove } = await import('./PluginRailSettings')
const en = (key: MessageKey, params?: MessageParams): string => translate('en', key, params)

const view = (id: string, icon?: string) => ({
  key: `${id}:side` as never,
  pluginId: id,
  viewId: 'side',
  panelId: 'main',
  title: id.toUpperCase(),
  pluginName: `${id} plugin`,
  ...(icon ? { icon: icon as never } : {})
})
const render = (views: ReturnType<typeof view>[], hidden: string[] = []): string =>
  renderToStaticMarkup(React.createElement(PluginRailSettings, { views, hidden, onToggle: () => {}, onMove: () => {} }))

describe('PluginRailSettings', () => {
  it('lists each plugin view in its order with a grip to move it, its icon and names, checked while it shows', () => {
    const html = render([view('web', 'globe'), view('db', 'database')], ['web:side'])
    expect(html).toContain(en('settings.plugins.rail.hint').replace(/'/g, '&#x27;'))
    // The tab is named Left rail: no heading repeats it
    expect(html).not.toContain('<h3')
    const list = html.slice(html.indexOf('plugin-rail-list'), html.indexOf('plugin-rail-preview'))
    expect(list.indexOf('>WEB<')).toBeLessThan(list.indexOf('>DB<'))
    expect(list).toContain('web plugin')
    expect(html).toContain(`aria-label="${en('settings.plugins.rail.move', { name: 'WEB' })}"`)
    expect(html).toContain(`aria-label="${en('settings.plugins.rail.move', { name: 'DB' })}"`)
    expect(list.match(/draggable="true"/g)).toHaveLength(2)
    const boxes = list.match(/<input type="checkbox"[^>]*>/g) ?? []
    expect(boxes).toHaveLength(2)
    expect(boxes[0]).not.toContain('checked')
    expect(boxes[1]).toContain('checked')
  })

  it('draws a preview of the rail: the views that show, in order, and More while any is left off', () => {
    const preview = (hidden: string[]): string => {
      const html = render([view('db', 'database'), view('web', 'globe'), view('box', 'container')], hidden)
      return html.slice(html.indexOf('plugin-rail-preview'))
    }
    const some = preview(['web:side'])
    expect(some).toContain(en('settings.plugins.rail.preview'))
    expect(some.indexOf('lucide-database')).toBeLessThan(some.indexOf('lucide-container'))
    expect(some).not.toContain('lucide-globe')
    expect(some).toContain('lucide-ellipsis')
    expect(preview([])).not.toContain('lucide-ellipsis')
  })

  it('says so when no plugin has a view for the rail', () => {
    const html = render([])
    expect(html).toContain(en('settings.plugins.rail.none'))
    expect(html).not.toContain('plugin-rail-list')
  })
})

describe('railKeyMove', () => {
  it('moves one place up or down with the arrow keys, counted as in front of a place, and not past the ends', () => {
    expect(railKeyMove(1, 'ArrowUp', 3)).toBe(0)
    expect(railKeyMove(1, 'ArrowDown', 3)).toBe(3)
    expect(railKeyMove(0, 'ArrowUp', 3)).toBeNull()
    expect(railKeyMove(2, 'ArrowDown', 3)).toBeNull()
    expect(railKeyMove(1, 'Enter', 3)).toBeNull()
  })
})
