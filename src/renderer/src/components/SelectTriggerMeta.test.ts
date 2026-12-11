// The closed trigger can carry a short text of the selected item (triggerMeta), inside the box before the caret.
import { describe, it, expect, vi } from 'vitest'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { Select } from './Select'

vi.mock('../i18n/I18nProvider', () => ({ useI18n: () => ({ t: (k: string) => k }) }))

const items = [{ value: 'a', label: 'A', triggerMeta: 'where A signs in' }, { value: 'b', label: 'B', triggerMeta: 'where B signs in' }, { value: 'c', label: 'C' }]
const trigger = (html: string): string => /<button[\s\S]*?<\/button>/.exec(html)?.[0] ?? ''

describe('Select triggerMeta', () => {
  it('draws the selected item’s text inside the trigger button, after the label and before the caret', () => {
    const t = trigger(renderToString(createElement(Select, { items, value: 'a', onChange: () => {} })))
    expect(t).toContain('<span class="sel-trigger-meta">where A signs in</span>')
    expect(t.indexOf('sel-value')).toBeLessThan(t.indexOf('sel-trigger-meta'))
    expect(t.indexOf('sel-trigger-meta')).toBeLessThan(t.indexOf('sel-caret'))
  })
  it('marks the trigger has-meta only while the selected item has a triggerMeta', () => {
    expect(trigger(renderToString(createElement(Select, { items, value: 'a', onChange: () => {} })))).toMatch(/class="sel-trigger has-meta"/)
    expect(trigger(renderToString(createElement(Select, { items, value: 'c', onChange: () => {} })))).toMatch(/class="sel-trigger"/)
  })
  it('does not draw an unselected item’s text', () => {
    const html = renderToString(createElement(Select, { items, value: 'a', onChange: () => {} }))
    expect(html).not.toContain('where B signs in')
  })
  it('draws no element when the selected item has no triggerMeta', () => {
    expect(renderToString(createElement(Select, { items, value: 'c', onChange: () => {} }))).not.toContain('sel-trigger-meta')
  })
})
