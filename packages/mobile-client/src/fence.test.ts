// The package runs on a phone, in a web page and in a test alike (Mobile M2 design §3): no Node, no DOM, no React, and of the
// app only the files both sides of the connection must agree on. `tsconfig.json` holds the globals to that (`types: []`, no
// DOM library), and this the imports.
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SRC = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(SRC, '..', '..', '..')

/** Of the app, by its path in the repository: what may be used, and what only its types may be. */
const SHARED = new Set(['src/core/remote/phoneText', 'src/core/remote/phoneGrant', 'src/core/host/phoneGate'])
const TYPES = new Set(['src/core/remote/frames', 'packages/client/src/types'])

const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sources(path.join(dir, e.name)) : /\.ts$/.test(e.name) && !/\.test\.ts$/.test(e.name) ? [path.join(dir, e.name)] : []))

/** What a source imports that it may not, one line each. */
function strangers(text: string, file: string): string[] {
  const bad: string[] = []
  if (/\b(?:import|require)\s*\(/.test(text)) bad.push('an import made as it runs')
  for (const m of text.matchAll(/^\s*(import|export)\s+(type\s+)?([^'"\n]*?\bfrom\s*)?['"]([^'"]+)['"]/gm)) {
    const [, , typeOnly, , from] = m
    if (!from.startsWith('.')) {
      bad.push(from)
      continue
    }
    const target = path.relative(ROOT, path.resolve(path.dirname(file), from)).split(path.sep).join('/')
    if (target.startsWith('packages/mobile-client/src/') || SHARED.has(target) || (typeOnly && TYPES.has(target))) continue
    bad.push(from)
  }
  return bad
}

describe('the package’s own imports', () => {
  it.each(sources(SRC).map((f) => [path.relative(SRC, f), f]))('%s', (_name, f) => {
    expect(strangers(readFileSync(f, 'utf8'), f)).toEqual([])
  })

  it('the files it shares with the computer import nothing but each other', () => {
    for (const f of [...SHARED, ...TYPES]) {
      const at = path.join(ROOT, `${f}.ts`)
      for (const m of readFileSync(at, 'utf8').matchAll(/^\s*(?:import|export)\s[^'"\n]*?\bfrom\s*['"]([^'"]+)['"]/gm)) {
        const target = path.relative(ROOT, path.resolve(path.dirname(at), m[1])).split(path.sep).join('/').replace(/\.js$/, '')
        expect([...SHARED, ...TYPES], `${f} imports ${m[1]}`).toContain(target)
      }
    }
  })

  it('are looked at as this says', () => {
    const at = path.join(SRC, 'x.ts')
    const of = (line: string): string[] => strangers(line, at)
    expect(of("import { createHash } from 'node:crypto'")).toEqual(['node:crypto'])
    expect(of("import { useState } from 'react'")).toEqual(['react'])
    expect(of("import type { Job } from '../../../src/core/types'")).toEqual(['../../../src/core/types'])
    expect(of("import { parseLinkFrame } from '../../../src/core/remote/frames'")).toEqual(['../../../src/core/remote/frames'])
    expect(of("const m = await import('./wire')")).toEqual(['an import made as it runs'])
    expect(of("import type { PhoneServerFrame } from '../../../src/core/remote/frames'\nimport { openConn } from './wire'\nexport * from './platform'")).toEqual([])
  })
})
