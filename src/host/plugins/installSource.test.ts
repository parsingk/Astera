// PE-D part 1 (design "Source pinning"): which installs change where a plugin comes from. A kind change, another folder
// path, or a catalog install from another index or publisher does; npm over npm and a package file over a package file
// never do; a catalog record from before this part (no index, no publisher) matches any catalog install.
import { describe, it, expect } from 'vitest'
import { sourceChanged, sourceKey, type InstallSource } from './installSource'

const folder = (p: string): InstallSource => ({ kind: 'folder', path: p })
const npm = (spec: string, version = '1.0.0'): InstallSource => ({ kind: 'npm', spec, version })
const file = (p: string, sha256 = 'aa'): InstallSource => ({ kind: 'file', path: p, sha256 })
const catalog = (index?: string, publisher?: string): InstallSource => ({
  kind: 'catalog',
  id: '@acme/p',
  version: '1.0.0',
  sha256: 'bb',
  url: 'https://c/p.tgz',
  ...(index !== undefined ? { index } : {}),
  ...(publisher !== undefined ? { publisher } : {})
})

describe('sourceChanged', () => {
  it('a kind change is a source change', () => {
    expect(sourceChanged(folder('/a'), npm('p'))).toBe(true)
    expect(sourceChanged(npm('p'), catalog('https://i', 'acme'))).toBe(true)
    expect(sourceChanged(file('/p.tgz'), folder('/a'))).toBe(true)
  })

  it('another folder path is a change, the same one is not', () => {
    expect(sourceChanged(folder('/a'), folder('/b'))).toBe(true)
    expect(sourceChanged(folder('/a'), folder('/a'))).toBe(false)
  })

  it('npm to npm and a package file to a package file are never a change', () => {
    expect(sourceChanged(npm('p'), npm('p@1.3.0', '1.3.0'))).toBe(false)
    expect(sourceChanged(file('/x/p-1.0.0.tgz', 'aa'), file('/y/p-1.1.0.tgz', 'cc'))).toBe(false)
  })

  it('a catalog install from another index or publisher is a change', () => {
    expect(sourceChanged(catalog('https://i', 'acme'), catalog('https://j', 'acme'))).toBe(true)
    expect(sourceChanged(catalog('https://i', 'acme'), catalog('https://i', 'other'))).toBe(true)
    expect(sourceChanged(catalog('https://i', 'acme'), catalog('https://i', 'acme'))).toBe(false)
  })

  it('a catalog record with no index or publisher matches any catalog install', () => {
    expect(sourceChanged(catalog(), catalog('https://i', 'acme'))).toBe(false)
    expect(sourceChanged(catalog('https://i'), catalog('https://i', 'acme'))).toBe(false)
  })
})

describe('sourceKey', () => {
  it('names a source in four forms', () => {
    expect(sourceKey(folder('/a'))).toBe('folder:/a')
    expect(sourceKey(npm('p@1'))).toBe('npm')
    expect(sourceKey(file('/p.tgz'))).toBe('file')
    expect(sourceKey(catalog('https://i', 'acme'))).toBe('catalog:https://i|acme')
    expect(sourceKey(catalog())).toBe('catalog:*|*')
  })
})
