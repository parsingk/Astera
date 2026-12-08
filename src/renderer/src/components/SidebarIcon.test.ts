// A plugin's rail button (plugin rail icons, 2026-12-08): the icon its sidebar view names, drawn from Astera's own icon
// set, the puzzle for a name it does not know, and never anything the plugin sent.
import { describe, it, expect } from 'vitest'
import React from 'react'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { renderToStaticMarkup } from 'react-dom/server'
import { SIDEBAR_ICONS } from '../../../core/plugins/sidebarIcons'
import { SIDEBAR_ICON_COMPONENTS, SidebarIcon } from './SidebarIcon'

const svg = (name: string | undefined): string => renderToStaticMarkup(React.createElement(SidebarIcon, { name, size: 16 }))

describe('SidebarIcon', () => {
  it('has a drawing for every icon a manifest may name, and for nothing else', () => {
    expect(Object.keys(SIDEBAR_ICON_COMPONENTS).sort()).toEqual([...SIDEBAR_ICONS].sort())
  })

  it('draws the named icon, and the puzzle for a name it does not know or none', () => {
    expect(svg('database')).toContain('lucide-database')
    expect(svg('flask')).toContain('lucide-flask-conical')
    expect(svg('database')).not.toContain('lucide-puzzle')
    for (const name of [undefined, 'rocket-ship', '<svg onload=x>']) expect(svg(name), String(name)).toContain('lucide-puzzle')
  })

  it('is what the rail draws for a plugin’s sidebar view', () => {
    const app = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'App.tsx'), 'utf8')
    expect(app).toContain('<SidebarIcon name={v.icon} size={16} />')
    expect(app).not.toContain('<Puzzle size={16} />')
  })
})
