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
  // Remote workspace screens design §2.2: the pin may be a server project; an old stored pin still reads as local
  it('keeps a server project pin apart from a local one, and an old plain path reads as local', async () => {
    const box = { kind: 'remote' as const, runtimeId: 'rt_box', runtimeName: 'build-box', projectId: 'p1', projectName: 'repo', path: '/srv/repo' }
    await load({ 'cm.explorerPin': 'D:\\work' })
    expect(mod.read()).toBe('D:\\work')
    expect(mod.readRemote()).toBeNull()
    mod.write(box)
    expect(mod.read()).toBeNull()
    expect(mod.readRemote()).toEqual(box)
    mod.write('/home/u/notes')
    expect(mod.read()).toBe('/home/u/notes')
    expect(mod.readRemote()).toBeNull()
  })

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

// Final review I1: the explorer's watcher covers its own root only, so the current project is watched beside it while
// it lies outside that root (open tabs, run seeds and the Git panel hear its changes from the same stream)
describe('projectToWatch', () => {
  it('names the current project when it lies outside the explorer root', () => {
    expect(mod.projectToWatch('D:\\notes', 'D:\\parsingk\\astera')).toBe('D:\\parsingk\\astera')
    expect(mod.projectToWatch('D:\\notes', 'D:\\notes-old')).toBe('D:\\notes-old')
    // A pin inside the project leaves the rest of the project to this watch
    expect(mod.projectToWatch('D:\\proj\\scripts', 'D:\\proj')).toBe('D:\\proj')
  })

  it('names nothing when the explorer root already covers the project, equal counting as covered', () => {
    expect(mod.projectToWatch('D:\\proj', 'D:\\proj')).toBeNull()
    expect(mod.projectToWatch('d:\\Proj\\', 'D:\\proj')).toBeNull()
    expect(mod.projectToWatch('D:\\', 'D:\\proj')).toBeNull()
    expect(mod.projectToWatch('/home/me', '/home/me/proj')).toBeNull()
  })

  it('names nothing without a root or a project', () => {
    expect(mod.projectToWatch(null, 'D:\\proj')).toBeNull()
    expect(mod.projectToWatch('D:\\notes', null)).toBeNull()
  })
})

// The final review's nested-pin recommendation (ruled): a file within the current project opens and runs under it, as
// before the pin, whether the pin lies inside the project or the project inside the pin. Only a file outside it goes
// under the explorer's root.
describe('explorerProjectOf', () => {
  it('keeps the current project for files within it', () => {
    // Nothing pinned: the root is the project
    expect(mod.explorerProjectOf(['D:\\proj\\a.ts'], 'D:\\proj', 'D:\\proj')).toBe('D:\\proj')
    // A pin inside the project
    expect(mod.explorerProjectOf(['D:\\proj\\scripts\\run.ps1'], 'D:\\proj\\scripts', 'D:\\proj')).toBe('D:\\proj')
    // The project inside the pin
    expect(mod.explorerProjectOf(['D:\\proj\\src\\x.ts'], 'D:\\', 'D:\\proj')).toBe('D:\\proj')
    // Windows case, and a selection all within
    expect(mod.explorerProjectOf(['d:\\PROJ\\a.ts', 'D:\\proj\\k8s'], 'D:\\', 'D:\\proj')).toBe('D:\\proj')
  })

  it("gives the explorer's root for a file outside the current project", () => {
    expect(mod.explorerProjectOf(['D:\\other\\y.ts'], 'D:\\', 'D:\\proj')).toBe('D:\\')
    expect(mod.explorerProjectOf(['D:\\notes\\a.md'], 'D:\\notes', 'D:\\proj')).toBe('D:\\notes')
    // A sibling that shares the project's name as a prefix is outside it
    expect(mod.explorerProjectOf(['D:\\proj-old\\a.ts'], 'D:\\', 'D:\\proj')).toBe('D:\\')
    // One item outside is enough: the selection goes under the root
    expect(mod.explorerProjectOf(['D:\\proj\\a.yaml', 'D:\\other\\b.yaml'], 'D:\\', 'D:\\proj')).toBe('D:\\')
  })

  it("gives the explorer's root with no current project, and nothing with neither", () => {
    expect(mod.explorerProjectOf(['/notes/a.md'], '/notes', null)).toBe('/notes')
    expect(mod.explorerProjectOf(['/a'], null, null)).toBeNull()
    expect(mod.explorerProjectOf([], '/notes', '/proj')).toBe('/notes')
  })
})

describe('revealKeepsPin', () => {
  it('keeps the pin for a folder inside it and not for a sibling that shares a prefix', () => {
    expect(mod.revealKeepsPin('D:\\notes', 'D:\\notes\\2026\\12')).toBe(true)
    expect(mod.revealKeepsPin('D:\\notes', 'D:\\notes-old')).toBe(false)
    expect(mod.revealKeepsPin('E:\\', 'E:\\notes')).toBe(true)
  })
})
