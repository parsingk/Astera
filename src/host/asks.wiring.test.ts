// The Host's composition, read from its source as codexTurns.wiring.test.ts reads it: a route left out would type into
// menus, and no other test says so.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

const src = readFileSync(new URL('./index.ts', import.meta.url), 'utf8')
const call = (name: string): string => {
  const at = src.indexOf(`${name}({`)
  expect(at, name).toBeGreaterThan(-1)
  // To the line that closes the call, at the indent of the line that opened it
  const indent = /\n( *)[^\n]*$/.exec(src.slice(0, at))![1]
  const rest = src.slice(at)
  const end = rest.search(new RegExp(`\\n${indent}(  )?\\}\\)`))
  return rest.slice(0, end)
}

describe('every route of the Host that types into a terminal asks first', () => {
  it('the worker prompt, the nudge and the rolling', () => {
    for (const name of ['createHostSpawner', 'composeHostDriving', 'composeHostRolling']) expect(call(name), name).toMatch(/\n\s+asks,?\n/)
  })

  it('Slack, for a Codex session alone: a reply is how a Claude question is answered', () => {
    expect(call('composeHostSlack')).toMatch(/asks: async \(id\) => \(await hostSessions\.sessionById\?\.\(id\)\)\?\.provider === 'codex' && \(await asks\(id\)\)/)
  })
})
