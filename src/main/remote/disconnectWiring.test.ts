// Remote status design §7.8: the window's two calls reach main, and a disconnect ends what rides the pairing. ipc.ts and
// the preload import electron, so their sources are read.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const read = (p: string): string => readFileSync(path.join(process.cwd(), p), 'utf8')

describe('disconnect and reconnect wiring', () => {
  const ipc = read('src/main/ipc.ts')
  const preload = read('src/preload/index.ts')
  it('main handles both, each for a string id only', () => {
    for (const name of ['disconnect', 'reconnect']) {
      const at = ipc.indexOf(`ipcMain.handle('remote.${name}', `)
      expect(at, name).toBeGreaterThan(0)
      const body = ipc.slice(at, at + 400)
      expect(body, name).toContain(`typeof runtimeId === 'string' ? remoteRuntimes.${name}(runtimeId)`)
      expect(body, name).toContain("code: 'RUNTIME_NOT_FOUND'")
      expect(preload, name).toContain(`${name}: invoke('remote.${name}')`)
    }
  })
  it('a disconnect ends the Runtime’s forwards and downloads where the runtimes are built', () => {
    const at = ipc.indexOf('const remoteRuntimes = createRemoteRuntimes({')
    const built = ipc.slice(at, ipc.indexOf('\n  })\n', at))
    expect(built).toMatch(/onDisconnected: \(runtimeId\) => \{[\s\S]*previewForwards\?\.stopRuntime\(runtimeId\)[\s\S]*serverDownloads\.cancelRuntime\(runtimeId\)[\s\S]*\}/)
  })
  it('the type the window calls by has both', () => {
    const types = read('src/core/types.ts')
    const api = types.slice(types.indexOf('export interface RemoteApi {'))
    expect(api).toMatch(/\n  disconnect\(runtimeId: string\): Promise<\{ ok: true \} \| \{ ok: false; code: string; message: string \}>/)
    expect(api).toMatch(/\n  reconnect\(runtimeId: string\): Promise<\{ ok: true; ping: Awaited<ReturnType<RemoteApi\['ping'\]>> \} \| \{ ok: false; code: string; message: string \}>/)
  })
})

// Remote status design §7.10: the window's "Astera 끄기" reaches main
describe('turning a Runtime off: wiring', () => {
  const ipc = read('src/main/ipc.ts')
  it('main handles it for a string id only, and the preload passes it', () => {
    const at = ipc.indexOf("ipcMain.handle('remote.shutdownServer', ")
    expect(at).toBeGreaterThan(0)
    const body = ipc.slice(at, at + 400)
    expect(body).toContain("typeof runtimeId === 'string' ? remoteRuntimes.shutdown(runtimeId)")
    expect(body).toContain("code: 'RUNTIME_NOT_FOUND'")
    expect(read('src/preload/index.ts')).toContain("shutdownServer: invoke('remote.shutdownServer')")
  })
  it('the type the window calls by has it, answering as turning on does', () => {
    const types = read('src/core/types.ts')
    const api = types.slice(types.indexOf('export interface RemoteApi {'))
    expect(api).toMatch(/\n  shutdownServer\(runtimeId: string\): Promise<\{ ok: true; ping: Awaited<ReturnType<RemoteApi\['ping'\]>> \} \| \{ ok: false; code: string; message: string \}>/)
  })
})
