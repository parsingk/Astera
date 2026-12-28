#!/usr/bin/env node
// The commands docs/remote-runtime.md gives to install the Host package, as they are written there, for the check that
// runs them (scripts/host-package-smoke.sh, in the `verify` job of .github/workflows/linux-package.yml): what a person
// pastes must install nothing that is not the release's (remote verification design F6).
//
//   node scripts/release-check/page.mjs <docs/remote-runtime.md> <version> <folder for deb.sh and tarball.sh>
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The one block of the page that installs each package. */
export function installBlocks(markdown) {
  const blocks = [...markdown.matchAll(/^```text\n([\s\S]*?)^```$/gm)].map((m) => m[1])
  const one = (what, holds) => {
    const found = blocks.filter((b) => holds.test(b))
    if (found.length !== 1) throw new Error(`the page has ${found.length} blocks that install the ${what}, not one`)
    return found[0]
  }
  return { deb: one('deb', /apt install \.\/astera-host_/), tarball: one('tarball', /tar -xzf astera-host-/) }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const [page, version, out] = process.argv.slice(2)
  mkdirSync(out, { recursive: true })
  for (const [name, block] of Object.entries(installBlocks(readFileSync(page, 'utf8')))) writeFileSync(join(out, `${name}.sh`), block.replaceAll('<version>', version))
}
