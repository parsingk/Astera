import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { listLogs, logFileOf } from './logFiles'
import { pluginLogFile } from '../../host/plugins/runtime'
import { lspLogFile } from '../../host/lsp/session'
import { pluginFolderName } from '../plugins/manifest'

let dir: string
const put = async (rel: string, text: string): Promise<void> => {
  await fs.mkdir(path.dirname(path.join(dir, rel)), { recursive: true })
  await fs.writeFile(path.join(dir, rel), text)
}
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-logs-'))
})
afterEach(() => fs.rm(dir, { recursive: true, force: true }))

describe('listLogs (remote logs and diagnosis design §5.1)', () => {
  it('names the logs that are there, by group and in one order, with both parts in the size', async () => {
    await put('slack.log', '12345')
    await put('host/gateway.log', 'x')
    await put('host/host.log', 'abc')
    await put('host/host.log.1', 'abcdefg')
    await put('language-servers/logs/typescript-0a1b2c3d.log', 'ts')
    await put('plugins/logs/zeta.log', 'z')
    await put('plugins/logs/alpha.log', 'al')
    await put('host/host.key', 'secret')
    await put('orch/review-logs/t1-d1.log', 'talk')
    await put('orch.log', 'app')
    const l = await listLogs(dir, { pluginLabel: (f) => (f === 'alpha' ? 'Alpha Notes' : null), lspLabel: (s, h) => (s === 'typescript' && h === '0a1b2c3d' ? 'typescript · promo' : null) })
    expect(l.logs.map((x) => [x.name, x.group, x.label, x.size])).toEqual([
      ['host', 'astera', null, 10],
      ['gateway', 'astera', null, 1],
      ['slack', 'astera', null, 5],
      ['plugin:alpha', 'plugin', 'Alpha Notes', 2],
      ['plugin:zeta', 'plugin', 'zeta', 1],
      ['lsp:typescript-0a1b2c3d', 'lsp', 'typescript · promo', 2]
    ])
    expect(l.total).toBe(21)
    expect(Number.isNaN(Date.parse(l.logs[0].at))).toBe(false)
  })
  it('lists a log whose newer part is gone, and nothing on a profile with none', async () => {
    expect(await listLogs(dir)).toEqual({ logs: [], total: 0 })
    await put('host/host-stderr.log.1', 'old')
    expect((await listLogs(dir)).logs.map((x) => x.name)).toEqual(['host-stderr'])
  })
  it('a folder or a link in the place of a log is not one', async () => {
    await fs.mkdir(path.join(dir, 'host', 'host.log'), { recursive: true })
    expect((await listLogs(dir)).logs).toEqual([])
  })
})

describe('logFileOf', () => {
  it('names the file of each log the list gives', () => {
    const at = (rel: string): string => path.join(dir, ...rel.split('/'))
    expect(logFileOf(dir, 'host')).toBe(at('host/host.log'))
    expect(logFileOf(dir, 'host-stderr')).toBe(at('host/host-stderr.log'))
    expect(logFileOf(dir, 'gateway')).toBe(at('host/gateway.log'))
    expect(logFileOf(dir, 'mcp-http')).toBe(at('host/mcp-http.log'))
    expect(logFileOf(dir, 'rolling')).toBe(at('rolling.log'))
    expect(logFileOf(dir, 'slack')).toBe(at('slack.log'))
  })
  it('agrees with where the plugin runtime and the language servers write', () => {
    for (const id of ['notes', '@lee/notes', 'my.plugin-2']) expect(logFileOf(dir, `plugin:${pluginFolderName(id)}`)).toBe(pluginLogFile(dir, pluginFolderName(id)))
    const lsp = lspLogFile(dir, 'typescript', path.join(dir, 'proj'), process.platform)
    expect(logFileOf(dir, `lsp:${path.basename(lsp, '.log')}`)).toBe(lsp)
  })
  it('answers null for anything else', () => {
    for (const name of ['', 'orch', 'host.log', 'host/host.key', '../accounts', 'plugin:', 'plugin:../x', 'plugin:a/b', 'plugin:a\\b', 'plugin:..', 'plugin:.', 'plugin:a:b', 'plugin:a\nb', 'lsp:x', 'lsp:../typescript-0a1b2c3d', 'lsp:typescript-0A1B2C3D', '__proto__', 'constructor'])
      expect(logFileOf(dir, name), name).toBeNull()
  })
})
