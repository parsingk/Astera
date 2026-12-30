// What the app takes from the repository around it has to be in a folder its bundler looks at (metro.config.js): the types
// and these tests find a file anywhere, and the build of the app alone would say otherwise.
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'

const APP = path.resolve(import.meta.dirname, '..')
const ROOT = path.resolve(APP, '..', '..')
const filesOf = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f)).map((f) => path.join(dir, f))
const importsOf = (file: string): string[] =>
  [...readFileSync(file, 'utf8').matchAll(/^(?:import|export)(?! type)[^'"]*from '(\.[^']+)'/gm)].map((m) => path.relative(ROOT, path.resolve(path.dirname(file), m[1])).replaceAll('\\', '/'))

it('the bundler looks where the app imports from', () => {
  const list = /watchFolders = \[([^\]]*)\]/.exec(readFileSync(path.join(APP, 'metro.config.js'), 'utf8'))![1]
  const looked = [...list.matchAll(/'([^']+)'/g)].map((m) => m[1])
  const from = ['apps/mobile/src', 'apps/mobile/proof', ...looked]
  const taken = from.flatMap((d) => filesOf(path.join(ROOT, d))).filter((f) => !/[\\/]src[\\/]core[\\/]/.test(f)).flatMap(importsOf)
  expect(taken).toContain('src/core/agents/marks')
  expect([...new Set(taken)].filter((f) => !f.startsWith('apps/mobile/') && !looked.some((d) => `${f}/`.startsWith(`${d}/`)))).toEqual([])
})
