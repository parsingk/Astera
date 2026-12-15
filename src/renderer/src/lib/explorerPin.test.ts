import { beforeEach, describe, expect, it, vi } from 'vitest'

// stickyProject.test.ts 와 같은 방식: 모듈을 테스트마다 새로 import 하고 localStorage 를 심는다
let mod: typeof import('./explorerPin')
let store: Record<string, string>

function installStorage(initial: Record<string, string> = {}): void {
  store = { ...initial }
  ;(globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string): string | null => (k in store ? store[k] : null),
    setItem: (k: string, v: string): void => {
      store[k] = v
    },
    removeItem: (k: string): void => {
      delete store[k]
    }
  }
}

const load = async (initial?: Record<string, string>): Promise<void> => {
  vi.resetModules()
  installStorage(initial)
  mod = await import('./explorerPin')
}

beforeEach(async () => {
  await load()
})

describe('explorerPin storage', () => {
  it('reads null when nothing or only blanks are stored', async () => {
    expect(mod.read()).toBeNull()
    await load({ 'cm.explorerPin': '   ' })
    expect(mod.read()).toBeNull()
  })

  it('writes, reads and clears', () => {
    mod.write('D:\\notes')
    expect(mod.read()).toBe('D:\\notes')
    mod.clear()
    expect(mod.read()).toBeNull()
  })
})

describe('explorerRootOf', () => {
  it('lets the pin win over the current project', () => {
    expect(mod.explorerRootOf('/p', '/c')).toBe('/p')
    expect(mod.explorerRootOf(null, '/c')).toBe('/c')
    expect(mod.explorerRootOf(null, null)).toBeNull()
  })
})

describe('tabProjects', () => {
  it('lists each folder once, in first-seen order, without the current one, empties or case and slash twins', () => {
    expect(mod.tabProjects(['D:\\a', 'd:\\a\\', null, '', 'D:\\b', 'D:\\c'], 'D:\\c', 'win32')).toEqual(['D:\\a', 'D:\\b'])
  })

  it('keeps case-different folders apart on linux', () => {
    expect(mod.tabProjects(['/a', '/A', '/b'], null, 'linux')).toEqual(['/a', '/A', '/b'])
  })
})

describe('samePath', () => {
  it('ignores case and a trailing slash only where the platform folds case', () => {
    expect(mod.samePath('D:\\Notes\\', 'd:\\notes', 'win32')).toBe(true)
    expect(mod.samePath('/a', '/A', 'linux')).toBe(false)
    expect(mod.samePath(null, '/a', 'linux')).toBe(false)
    expect(mod.samePath('/a', null, 'linux')).toBe(false)
  })
})

// Review Focus 3: a run waits for its file's own tab, and any other tab becoming active drops it, never fires it later
describe('pendingRunAction', () => {
  const pending = { tabId: 'file:D:\\n\\a.ps1', filePath: 'D:\\n\\a.ps1' }

  it('runs when the pending tab is the active one', () => {
    expect(mod.pendingRunAction(pending, 'file:D:\\n\\a.ps1')).toBe('run')
  })

  it('drops the run when another tab, or none, is active', () => {
    expect(mod.pendingRunAction(pending, 'session:s1')).toBe('drop')
    expect(mod.pendingRunAction(pending, null)).toBe('drop')
  })

  it('waits when nothing is pending', () => {
    expect(mod.pendingRunAction(null, 'file:D:\\n\\a.ps1')).toBe('wait')
    expect(mod.pendingRunAction(null, null)).toBe('wait')
  })
})

describe('revealKeepsPin', () => {
  it('keeps the pin for a folder inside it and not for a sibling that shares a prefix', () => {
    expect(mod.revealKeepsPin('D:\\notes', 'D:\\notes\\2026\\12')).toBe(true)
    expect(mod.revealKeepsPin('D:\\notes', 'D:\\notes-old')).toBe(false)
    expect(mod.revealKeepsPin('E:\\', 'E:\\notes')).toBe(true)
  })
})
