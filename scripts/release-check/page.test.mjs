// What the page tells a person to paste installs only what it has just checked (remote verification design F6)
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { installBlocks } from './page.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

describe('installBlocks', () => {
  const blocks = installBlocks(readFileSync(join(root, 'docs', 'remote-runtime.md'), 'utf8'))
  /** The commands of a block, and that each runs only when the one before it went well. */
  const steps = (block) => block.trim().split(/\s*&&\s*/)

  // Not any file of the list that is there: an older package beside an older SHA256SUMS would pass for the one that is
  // installed, which is what a folder holds that something was downloaded into before
  it('each block begins with the checksum of the very file it installs, and every line but the last waits for it', () => {
    expect(steps(blocks.deb)[0]).toBe("grep ' astera-host_<version>_amd64.deb$' SHA256SUMS | sha256sum -c -")
    expect(steps(blocks.tarball)[0]).toBe("grep ' astera-host-<version>-linux-x64.tar.gz$' SHA256SUMS | sha256sum -c -")
    for (const block of [blocks.deb, blocks.tarball]) {
      for (const line of block.trim().split('\n').slice(0, -1)) expect(line, block).toMatch(/ &&$/)
    }
  })
  it('the deb is installed, and the tarball unpacked and linked', () => {
    expect(steps(blocks.deb)).toHaveLength(2)
    expect(steps(blocks.deb)[1]).toBe('sudo apt install ./astera-host_<version>_amd64.deb')
    expect(steps(blocks.tarball).map((s) => s.split(' ')[0])).toEqual(['grep', 'mkdir', 'tar', 'ln'])
  })
  it('a page with none or two of a kind is no page to install by', () => {
    expect(() => installBlocks('nothing')).toThrow('the page has 0 blocks that install the deb, not one')
    const twice = '```text\nsudo apt install ./astera-host_1_amd64.deb\n```\n'.repeat(2)
    expect(() => installBlocks(twice)).toThrow('the page has 2 blocks that install the deb, not one')
  })
})
