// The UA-49 soak (src/host/acpSessions.soak.test.ts), which `npm test` leaves out: `npm run test:soak`, its length from
// SOAK_MINUTES (default 1) and its width from SOAK_SESSIONS (default 8). The soak workflow (soak.yml) runs it on demand
// on the three systems. Everything else is the suite's own config.
import { configDefaults, defineConfig } from 'vitest/config'
import base from './vitest.config'

export default defineConfig({
  ...base,
  test: {
    ...base.test,
    include: ['src/**/*.soak.test.ts'],
    exclude: [...configDefaults.exclude],
    // The soak reads the heap after a full collection, not whatever the collector last left
    execArgv: ['--expose-gc'],
    // Nothing else runs on the machine the soak measures
    maxWorkers: 1,
    // The soak's own lines (its seed, what it ran and what the heap did) printed for a passing run too
    reporters: ['verbose']
  }
})
