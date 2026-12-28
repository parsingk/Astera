import { describe, it, expect, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

vi.mock('../i18n/I18nProvider', () => ({ useI18n: () => ({ t: (k: string) => k }) }))
import { SidebarPluginHead } from './SidebarPluginHead'

// Plugin results in tabs: every plugin's sidebar view can be opened as a tab from its title row
describe('SidebarPluginHead', () => {
  it('names the view, and offers the panel as a tab', () => {
    const html = renderToStaticMarkup(createElement(SidebarPluginHead, { title: 'Database', pluginName: 'Database Explorer', onOpenTab: () => {} }))
    expect(html).toContain('title="Database Explorer">Database</span>')
    expect(html).toMatch(/<button type="button" class="icon-btn" title="plugin\.panel\.openInTab" aria-label="plugin\.panel\.openInTab">/)
  })
})
