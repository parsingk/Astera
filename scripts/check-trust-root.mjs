// PE-C (trust root design, "What needs the person during implementation"): Astera is built and tested with test root
// keys in its official trust root (src/host/plugins/trustRoot.ts) until the real root public keys are compiled in, and
// no build holding a test key is released. release.yml's validate job runs `node scripts/check-trust-root.mjs`, which
// exits 1 while any root key id starts with `test-`.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isMain } from './build-packages.mjs'

/** Why the trust root written in `text` may not be released, or null. A file in which no root key can be found is
 *  refused too: a check that cannot read the trust root must not pass it. */
export function trustRootProblem(text) {
  const block = /rootKeys:\s*\[([\s\S]*?)\]/.exec(text)
  const ids = block ? [...block[1].matchAll(/id:\s*(['"`])(.*?)\1/g)].map((m) => m[2]) : []
  if (ids.length === 0) return 'the official trust root names no root key: scripts/check-trust-root.mjs cannot check it'
  if (ids.some((id) => id.startsWith('test-'))) return 'the official trust root still holds test keys: compile in the real root public keys before a release'
  return null
}

if (isMain(process.argv[1], import.meta.url)) {
  const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'host', 'plugins', 'trustRoot.ts')
  const problem = trustRootProblem(readFileSync(file, 'utf8'))
  if (problem !== null) {
    console.error(problem)
    process.exit(1)
  }
  console.log('the official trust root holds no test key')
}
