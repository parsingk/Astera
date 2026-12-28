// The suite's own budgets (load-sensitive tests, 2026-10-14). Under load the tests that spawn git, node or PowerShell
// overran 10 s, and vitest's default of one worker per core but one oversubscribed the machine those processes need.
import { describe, it, expect } from 'vitest'
import os from 'node:os'
import config from './vitest.config'
import soak from './vitest.soak.config'
import { workersFor } from './vitest.workers'

describe('vitest.config', () => {
  it('gives a test 30 s and a hook 60 s', () => {
    expect(config.test?.testTimeout).toBe(30_000)
    expect(config.test?.hookTimeout).toBe(60_000)
  })

  // PE-F: the official plugins' own tests (plugins/README.md) run with the app's
  it('runs the official plugins’ tests', () => {
    expect(config.test?.include).toContain('plugins/*/test/**/*.test.ts')
  })

  it('runs the workers workersFor gives this machine', () => {
    expect(config.test?.maxWorkers).toBe(workersFor(os.availableParallelism()))
  })

  // UA-49: the soak runs for minutes on purpose, so `npm test` leaves it to its own run, which can read a collected heap
  it('leaves the soak to its own run', () => {
    expect(config.test?.exclude).toContain('**/*.soak.test.ts')
    expect(soak.test?.include).toEqual(['src/**/*.soak.test.ts'])
    expect(soak.test?.exclude).not.toContain('**/*.soak.test.ts')
    expect(soak.test?.execArgv).toContain('--expose-gc')
  })
})

// Final review I1: a 2-4 core runner keeps vitest's default; only a bigger machine is halved
describe('workersFor', () => {
  it('keeps cores - 1 up to 3, and halves the cores above that', () => {
    expect([1, 2, 3, 4, 6, 8, 20].map(workersFor)).toEqual([1, 1, 2, 3, 3, 4, 10])
  })
})
