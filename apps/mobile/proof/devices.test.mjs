// What the proof does to a phone (devices.mjs), with an adb that only writes down what it is told.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const told = vi.hoisted(() => ({ lines: [], packages: '', files: [], notices: '' }))
const LOOK = 'shell find /sdcard/Movies/Astera /sdcard/Pictures/Astera -type f 2>/dev/null; true'
const TIDY = 'shell rmdir /sdcard/Movies/Astera /sdcard/Pictures/Astera 2>/dev/null; true'
vi.mock('node:child_process', () => ({
  spawn: () => ({ stdout: { on: () => {} }, on: (_event, then) => then() }),
  execFileSync: (_file, args) => {
    const line = args.slice(2).join(' ')
    told.lines.push(line)
    if (line.startsWith('shell find')) return told.files.map((f) => `${f}\r\n`).join('')
    if (line === 'shell cmd notification list') return told.notices
    return line.startsWith('shell pm list packages') ? told.packages : ''
  }
}))
const { android } = await import('./devices.mjs')

beforeEach(() => {
  told.lines = []
  told.packages = ''
  told.files = []
  told.notices = ''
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
    expect(told.lines).toEqual(['uninstall run.astera.app', LOOK, TIDY, 'reverse --remove tcp:47951'])
  })

  it('keeps what a person saved before, and loses what the proof did', () => {
    told.files = ['/sdcard/Movies/Astera/mine.mp4']
    const phone = android({ device: 'R5CN30' })
    phone.install('proof.apk')
    told.files.push('/sdcard/Movies/Astera/intro final.mp4')
    told.lines = []
    phone.leave()
    expect(told.lines).toEqual(['uninstall run.astera.app', LOOK, "shell rm '/sdcard/Movies/Astera/intro final.mp4'"])
  })

  it('has the app of the run before replaced where it is an emulator', () => {
    told.packages = 'package:run.astera.app\n'
    android({ device: 'emulator-5554' }).install('proof.apk')
    expect(told.lines).toContain('install proof.apk')
  })

  it('puts off what the system has to say while the pictures are taken, for its signs would be in them', async () => {
    vi.useFakeTimers()
    told.notices = '0|com.android.systemui|5566|Tutorial|10194\r\n0|android|2345|Lock==|1000\r\n'
    const looked = android({ device: 'emulator-5554' }).look({ dark: true, large: false })
    await vi.runAllTimersAsync()
    await looked
    vi.useRealTimers()
    expect(told.lines.filter((l) => l.includes('snooze'))).toEqual([
      "shell cmd notification snooze --for 3600000 '0|com.android.systemui|5566|Tutorial|10194'",
      "shell cmd notification snooze --for 3600000 '0|android|2345|Lock==|1000'"
    ])
  })

  it('shows its own hour again after the pictures', async () => {
    vi.useFakeTimers()
    const phone = android({ device: 'emulator-5554' })
    phone.install('proof.apk')
    const looked = phone.look({ dark: false, large: false })
    await vi.runAllTimersAsync()
    await looked
    vi.useRealTimers()
    told.lines = []
    phone.leave()
    expect(told.lines).toContain('shell am broadcast -a com.android.systemui.demo -e command exit')
  })

  it('is given a PIN only where it is an emulator, and has none after, however the proof ended', () => {
    expect(android({ device: 'R5CN30' }).secure).toBeUndefined()
    const phone = android({ device: 'emulator-5554' })
    phone.install('proof.apk')
    phone.secure(true)
    told.lines = []
    phone.leave()
    expect(told.lines).toEqual(['uninstall run.astera.app', LOOK, TIDY, 'shell locksettings clear --old 1234'])
    phone.secure(false)
    told.lines = []
    phone.leave()
    expect(told.lines).toEqual(['uninstall run.astera.app', LOOK, TIDY])
  })
})
