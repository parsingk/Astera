import { describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { createDialogStartFolder } from './dialogStartFolder'

function memoryIo(initial?: string) {
  const files = new Map<string, string>()
  if (initial !== undefined) files.set('/data/dialog-start.json', initial)
  return {
    files,
    io: {
      readFile: async (p: string) => {
        const v = files.get(p)
        if (v === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
        return v
      },
      writeFile: async (p: string, s: string) => {
        files.set(p, s)
      }
    }
  }
}

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

describe('where a file dialog opens when its caller names no folder', () => {
  it('opens where the caller says when it says', async () => {
    const { io } = memoryIo(JSON.stringify({ folder: '/Users/me/Projects' }))
    const start = createDialogStartFolder('/data/dialog-start.json', io)
    expect(await start.startIn('/Users/me/app')).toBe('/Users/me/app')
  })

  it('leaves it to Electron before anything was ever picked', async () => {
    const { io } = memoryIo()
    const start = createDialogStartFolder('/data/dialog-start.json', io)
    expect(await start.startIn()).toBeUndefined()
  })

  it('opens in the folder that held the last pick, as the operating system did before Electron 43', async () => {
    const { io } = memoryIo()
    const start = createDialogStartFolder('/data/dialog-start.json', io)
    start.remember('/Users/me/Projects/astera')
    expect(await start.startIn()).toBe('/Users/me/Projects')
    start.remember('/Users/me/Documents/notes.txt')
    expect(await start.startIn()).toBe('/Users/me/Documents')
  })

  it('remembers it across a restart', async () => {
    const { io } = memoryIo()
    createDialogStartFolder('/data/dialog-start.json', io).remember('/Users/me/Projects/astera')
    await settle()
    const afterRestart = createDialogStartFolder('/data/dialog-start.json', io)
    expect(await afterRestart.startIn()).toBe('/Users/me/Projects')
  })

  it('keeps a pick made while the file is still being read', async () => {
    const { io } = memoryIo(JSON.stringify({ folder: '/old' }))
    const start = createDialogStartFolder('/data/dialog-start.json', io)
    start.remember('/new/project')
    expect(await start.startIn()).toBe('/new')
  })

  it('ignores a cancelled pick', async () => {
    const { io, files } = memoryIo()
    const start = createDialogStartFolder('/data/dialog-start.json', io)
    start.remember(undefined)
    await settle()
    expect(await start.startIn()).toBeUndefined()
    expect(files.size).toBe(0)
  })

  it('treats a damaged or foreign file as nothing remembered', async () => {
    for (const body of ['{', 'null', '[]', JSON.stringify({ folder: 3 }), JSON.stringify({ folder: '' }), JSON.stringify({ folder: 'relative/dir' })]) {
      const { io } = memoryIo(body)
      expect(await createDialogStartFolder('/data/dialog-start.json', io).startIn()).toBeUndefined()
    }
  })

  it('never fails the pick when the file cannot be written', async () => {
    const start = createDialogStartFolder('/data/dialog-start.json', {
      readFile: async () => {
        throw new Error('EACCES')
      },
      writeFile: async () => {
        throw new Error('EROFS')
      }
    })
    expect(() => start.remember('/Users/me/Projects/astera')).not.toThrow()
    await settle()
    expect(await start.startIn()).toBe('/Users/me/Projects')
  })

  it('is what every dialog in main that may be opened without a folder starts from', () => {
    const ipc = fs.readFileSync(path.join(__dirname, 'ipc.ts'), 'utf8')
    expect(ipc).toMatch(/const dialogStart = createDialogStartFolder\(path\.join\(app\.getPath\('userData'\), 'dialog-start\.json'\)\)/)
    // the Git panel's folder, system.pickFolder and system.pickFile: each opens where it is told or where the last pick
    // was, and remembers what it picked
    const opens = ipc.match(/dialog\.showOpenDialog\(win, \{ properties: \['(?:openDirectory|openFile)'\], defaultPath: await dialogStart\.startIn\((?:defaultPath)?\) \}\)/g) ?? []
    expect(opens).toHaveLength(3)
    expect(ipc.match(/dialogStart\.remember\(picked\)/g) ?? []).toHaveLength(3)
    expect(ipc.match(/dialog\.showOpenDialog\(/g) ?? []).toHaveLength(3)
  })
})
