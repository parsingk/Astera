// What the proof does to a phone (devices.mjs), with an adb that only writes down what it is told.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const told = vi.hoisted(() => ({ lines: [], packages: '' }))
vi.mock('node:child_process', () => ({
  spawn: () => {},
  execFileSync: (_file, args) => {
    const line = args.slice(2).join(' ')
    told.lines.push(line)
    return line.startsWith('shell pm list packages') ? told.packages : ''
  }
}))
const { android } = await import('./devices.mjs')

beforeEach(() => {
  told.lines = []
  told.packages = ''
})

describe('an Android phone under the proof', () => {
  it('is left as it is where it is a person’s and has the app: with it would go the computers it is paired with', () => {
    told.packages = 'package:run.astera.app\r\n'
    const phone = android({ device: 'R5CN30' })
    expect(() => phone.install('proof.apk')).toThrow('is on this phone already')
    phone.leave()
    expect(told.lines).toEqual(['shell pm list packages run.astera.app'])
  })

  it('is rid of the proof at the end, and of its own ways to this computer alone', () => {
    // Another package that only begins the same
    told.packages = 'package:run.astera.app.other\n'
    const phone = android({ device: 'R5CN30' })
    phone.install('proof.apk')
    phone.reach(47_951)
    told.lines = []
    phone.leave()
    expect(told.lines).toEqual(['uninstall run.astera.app', 'reverse --remove tcp:47951'])
  })

  it('has the app of the run before replaced where it is an emulator', () => {
    told.packages = 'package:run.astera.app\n'
    android({ device: 'emulator-5554' }).install('proof.apk')
    expect(told.lines).toContain('install proof.apk')
  })

  it('is given a PIN only where it is an emulator, and has none after, however the proof ended', () => {
    expect(android({ device: 'R5CN30' }).secure).toBeUndefined()
    const phone = android({ device: 'emulator-5554' })
    phone.install('proof.apk')
    phone.secure(true)
    told.lines = []
    phone.leave()
    expect(told.lines).toEqual(['uninstall run.astera.app', 'shell locksettings clear --old 1234'])
    phone.secure(false)
    told.lines = []
    phone.leave()
    expect(told.lines).toEqual(['uninstall run.astera.app'])
  })
})
