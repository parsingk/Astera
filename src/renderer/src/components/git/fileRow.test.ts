import { describe, it, expect } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { FileRow, splitPath } from './fileRow'

describe('splitPath', () => {
  it('splits a file into its name and folder', () => {
    expect(splitPath('a.ts')).toEqual({ name: 'a.ts', dir: '' })
    expect(splitPath('src/x/a.ts')).toEqual({ name: 'a.ts', dir: 'src/x/' })
  })
  it('names a folder git lists with a trailing slash (a repository inside the work tree) by its own name', () => {
    expect(splitPath('nested/')).toEqual({ name: 'nested/', dir: '' })
    expect(splitPath('libs/nested/')).toEqual({ name: 'nested/', dir: 'libs/' })
  })
})

describe('FileRow', () => {
  it('marks the row a file history is about', () => {
    const html = (marked?: boolean): string => renderToStaticMarkup(React.createElement(FileRow, { letter: 'M', path: 'a.ts', onOpen: () => {}, marked }))
    expect(html(true)).toContain('class="git-file-row marked"')
    expect(html()).toContain('class="git-file-row"')
  })
  it('opens its menu on a right click, at the pointer', () => {
    const src = readFileSync(path.join(__dirname, 'fileRow.tsx'), 'utf8')
    expect(src).toMatch(/onContextMenu=\{onMenu \? \(e\) => \{ e\.preventDefault\(\); onMenu\(e\.clientX, e\.clientY\) \} : undefined\}/)
    const css = readFileSync(path.join(__dirname, '../../styles.css'), 'utf8')
    expect(css).toMatch(/\.git-file-row\.marked \{[^}]*background/)
  })
})
