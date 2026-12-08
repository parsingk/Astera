// PE-C: no release ships the test root keys the official trust root holds until the real ones are compiled in.
import { describe, it, expect } from 'vitest'
import { trustRootProblem } from './check-trust-root.mjs'

describe('trustRootProblem', () => {
  it('refuses a trust root that still holds a test key', () => {
    expect(trustRootProblem("rootKeys: [\n    { id: 'test-root-a', publicKey: 'x' },\n    { id: 'root-2027-b', publicKey: 'y' }\n  ]")).toBe(
      'the official trust root still holds test keys: compile in the real root public keys before a release'
    )
  })

  // Final review m13: the quote style does not decide whether a test key slips through
  it('refuses a test key written with double quotes too', () => {
    expect(trustRootProblem('rootKeys: [\n    { id: "test-root-a", publicKey: "x" }\n  ]')).toBe(
      'the official trust root still holds test keys: compile in the real root public keys before a release'
    )
  })

  it('passes a trust root of real key ids', () => {
    expect(trustRootProblem("rootKeys: [\n    { id: 'root-2027-a', publicKey: 'x' },\n    { id: 'root-2027-b', publicKey: 'y' }\n  ]")).toBeNull()
  })

  it('refuses a file in which it finds no root key, rather than passing it', () => {
    expect(trustRootProblem('export const OFFICIAL_CATALOG = load()')).toBe('the official trust root names no root key: scripts/check-trust-root.mjs cannot check it')
  })
})
