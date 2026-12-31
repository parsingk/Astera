// The iPhone app's check on a person's own Mac (scripts/mac-check/mobile.mjs): what it decides before Xcode is asked for
// anything. The run itself is only ever on a Mac.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { faultsIn, leftOf, simulatorOf } from './mobile.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = (f) => readFileSync(path.join(root, f), 'utf8')
const phone = (n) => ({ name: `iPhone ${n}`, identifier: `com.apple.CoreSimulator.SimDeviceType.iPhone-${String(n).replace(/ /g, '-')}`, productFamily: 'iPhone' })
const runtime = (version, over = {}) => ({ platform: 'iOS', version, isAvailable: true, identifier: `iOS-${version}`, supportedDeviceTypes: [phone('Air'), phone(16), phone(17), phone('17 Pro Max'), { name: 'iPad Pro', identifier: 'ipad', productFamily: 'iPad' }], ...over })

describe('the iPhone app on a person’s own Mac', () => {
  it('takes the newest iOS there is, by its numbers, and the newest plain iPhone it has', () => {
    const all = [runtime('26.10'), runtime('26.9'), runtime('27.0', { isAvailable: false }), runtime('99.0', { platform: 'watchOS' })]
    expect(simulatorOf(all)).toEqual({ runtime: 'iOS-26.10', type: phone(17).identifier, says: 'iPhone 17, iOS 26.10' })
    expect(simulatorOf([runtime('26.4', { supportedDeviceTypes: [phone('Air')] })])).toMatchObject({ says: 'iPhone Air, iOS 26.4' })
  })

  it('takes the largest one for the pictures of the App Store', () => {
    expect(simulatorOf([runtime('26.10')], true)).toMatchObject({ says: 'iPhone 17 Pro Max, iOS 26.10' })
    expect(simulatorOf([runtime('26.4', { supportedDeviceTypes: [phone(17)] })], true)).toBeNull()
  })

  it('finds none where no iOS is one the app runs on', () => {
    expect(simulatorOf([])).toBeNull()
    expect(simulatorOf([runtime('16.3'), runtime('26.4', { supportedDeviceTypes: [] })])).toBeNull()
  })

  it('finds the simulators a run before this one left, and none of the person’s', () => {
    const devices = { 'iOS-26.4': [{ name: 'Astera check', udid: 'A' }, { name: 'iPhone 17', udid: 'B' }], 'iOS-26.5': [{ name: 'Astera check', udid: 'C' }, { name: 'Astera check 2', udid: 'D' }] }
    expect(leftOf(devices)).toEqual(['A', 'C'])
    expect(leftOf({})).toEqual([])
  })

  it('shows what went wrong of a long log, and no home folder', () => {
    const log = ['CompileSwift normal', '/Users/someone/astera/Link.swift:12:3: error: no such thing', ...Array(400).fill('Touch x'), '** BUILD FAILED **'].join('\n')
    expect(faultsIn(log, '/Users/someone')).toEqual(['~/astera/Link.swift:12:3: error: no such thing', '** BUILD FAILED **'])
    expect(faultsIn(Array.from({ length: 90 }, (_, i) => `line ${i}`).join('\n'), '/Users/someone')).toEqual(Array.from({ length: 20 }, (_, i) => `line ${70 + i}`))
  })

  it('is told of in the guide, and asks for the iOS the app does', () => {
    expect(read('scripts/mac-check/ci.md')).toContain('node scripts/mac-check/mobile.mjs')
    const floor = /ios => '([\d.]+)'/.exec(read('apps/mobile/modules/astera-link/ios/AsteraLink.podspec'))[1]
    expect(simulatorOf([runtime(floor)])).not.toBeNull()
  })
})
