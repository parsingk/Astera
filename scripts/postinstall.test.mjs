// Electron 42 stopped fetching its binary at `npm ci`: `require('electron')` fetches it on first use instead, and prints
// "Downloading Electron binary..." to stdout before the path. The workflows read the binary's path with
// $(node -p "require('electron')"), which then held that line too, and scripts/mac-check/run.sh looks for
// node_modules/electron/path.txt, which only the fetch writes. So postinstall fetches it, as npm ci did up to Electron 41.
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (f) => readFileSync(path.join(root, f), 'utf8')

describe('npm ci leaves the Electron binary in place', () => {
  it('postinstall fetches it after the native modules are rebuilt', () => {
    const { scripts } = JSON.parse(read('package.json'))
    expect(scripts.postinstall).toBe('patch-package && electron-builder install-app-deps && install-electron')
  })

  it('every workflow that reads its path installs the repository with its scripts', () => {
    const workflows = readdirSync(path.join(root, '.github/workflows')).filter((f) => f.endsWith('.yml'))
    const readers = workflows.filter((f) => read(`.github/workflows/${f}`).includes(`node -p "require('electron')"`))
    expect(readers.length).toBeGreaterThanOrEqual(3)
    for (const f of readers) expect(read(`.github/workflows/${f}`), f).toMatch(/^\s+- run: npm ci$/m)
  })
})
