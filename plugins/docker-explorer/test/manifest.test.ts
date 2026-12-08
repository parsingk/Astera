// Docker Explorer's manifest (PE-G, PE-04): trusted code with a panel under the official scope, asking Astera only for
// its panel, its command and the open project, with no setting and no package of its own; its one capability is the
// agent tools of the plugin agent tools design §7.
import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseManifest } from '../../../src/core/plugins/manifest'

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const json = (file: string): Record<string, any> => JSON.parse(readFileSync(path.join(dir, file), 'utf8'))

describe('Docker Explorer’s manifest', () => {
  it('is trusted code with a panel under the official scope that needs Astera 1.5.7', () => {
    const parsed = parseManifest(json('package.json'))
    if (!parsed.ok) throw new Error(parsed.problems.join('; '))
    const m = parsed.manifest
    expect(m).toMatchObject({
      name: '@astera-app/docker-explorer',
      version: '0.1.1',
      apiVersion: '2',
      entry: 'index.mjs',
      ui: 'ui/index.html',
      trust: 'trusted',
      minAsteraVersion: '1.5.7',
      capabilities: ['agent-tool']
    })
    expect(m.permissions).toEqual(['commands.register', 'panels.register', 'workspace.read'])
    expect(m.settings).toEqual([])
    expect(json('package.json').astera.contributes).toEqual({
      panels: [{ id: 'explorer', title: 'Docker' }],
      commands: [{ id: 'open', title: 'Open Docker Explorer', panel: 'explorer' }],
      sidebar: [{ id: 'side', title: 'Docker', panel: 'explorer', icon: 'container' }]
    })
  })

  // Plugin agent tools design §7: the five tools, each answered by the Host code
  it('offers agents the five tools of the design, each one its Host code answers', async () => {
    const parsed = parseManifest(JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')))
    if (!parsed.ok) throw new Error(parsed.problems.join('; '))
    const tools = parsed.manifest.agentTools ?? []
    expect(tools.map((t) => [t.name, t.effect])).toEqual([
      ['containers', 'read'],
      ['images', 'read'],
      ['inspect', 'read'],
      ['logs', 'read'],
      ['action', 'change']
    ])
    expect(tools.find((t) => t.name === 'logs')?.input.properties.tail).toMatchObject({ minimum: 1, maximum: 500 })
    expect(tools.find((t) => t.name === 'action')?.input.properties.action).toMatchObject({ enum: ['start', 'stop', 'restart', 'up', 'down'] })
    const { createServer } = await import('../lib/server.mjs')
    const fail = async () => ({ code: null, stdout: '', stderr: '', failure: 'not-found' })
    const server = createServer({
      version: '0.1.1',
      hostname: 'pc',
      platform: process.platform,
      post: async () => {},
      now: () => 0,
      runner: { run: fail, stream: () => ({ done: fail(), stop() {} }) } as never,
      fs: { realpath: async (p: string) => p, stat: async () => ({ isFile: () => false, isDirectory: () => false }) },
      env: {},
      newId: () => 'id',
      emptyDir: async () => 'EMPTY',
      setInterval: (() => 1) as unknown as typeof setInterval,
      clearInterval: (() => {}) as unknown as typeof clearInterval
    })
    const call = { id: 'c', effect: 'read', approveBy: null, project: null, agent: null }
    for (const t of tools) {
      const answer = await server.callTool(t.name, {}, call).catch((e: Error) => ({ threw: e.message }))
      expect(answer, t.name).not.toMatchObject({ refused: { problem: 'unknown-tool' } })
    }
  })

  it('has no package, no script and no build, is private, names its source, and packs its code, page and release notes', () => {
    const pkg = json('package.json')
    expect([pkg.dependencies, pkg.devDependencies, pkg.scripts]).toEqual([undefined, undefined, undefined])
    expect(pkg.private).toBe(true)
    expect(pkg.license).toBe('Apache-2.0')
    expect(pkg.type).toBe('module')
    expect(pkg.files).toEqual(['index.mjs', 'lib', 'ui', 'CHANGELOG.md'])
    expect(pkg.repository).toEqual({ type: 'git', url: 'https://github.com/parsingk/Astera', directory: 'plugins/docker-explorer' })
  })

  it('locks nothing', () => {
    expect(Object.keys(json('package-lock.json').packages)).toEqual([''])
  })

  it('imports only Node’s own modules and its own files', () => {
    const lib = existsSync(path.join(dir, 'lib')) ? readdirSync(path.join(dir, 'lib'), { withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith('.mjs')) : []
    const files = ['index.mjs', ...lib.map((e) => `lib/${e.name}`)]
    const specifiers = files.flatMap((file) => {
      const code = readFileSync(path.join(dir, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
      // `from 'x'`, `import 'x'` and `import('x')`, in any quotes, as sonarqube-check's test reads them
      return [...code.matchAll(/(?<![.\w$])(?:from|import)\s*\(?\s*(['"`])([^'"`]+)\1/g)].map((m) => `${file}: ${m[2]}`)
    })
    expect(specifiers.filter((s) => !/: (node:|\.\/|\.\.\/)/.test(s))).toEqual([])
  })
})
