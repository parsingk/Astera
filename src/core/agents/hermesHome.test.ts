import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { HERMES_PROFILE_PREFIX, hermesAsksNever, hermesPcHomeOf, hermesProfileName, hermesRootOf, isAsteraProfile } from './hermesHome'

const PROFILE = /^[a-z0-9][a-z0-9_-]{0,63}$/

describe('hermesRootOf', () => {
  const win = (env: Record<string, string | undefined>): string => hermesRootOf(env, 'C:\\Users\\me', 'win32')

  it('is the folder Hermes installs to when nothing names another', () => {
    expect(win({})).toBe('C:\\Users\\me\\AppData\\Local\\hermes')
    expect(win({ LOCALAPPDATA: 'D:\\L' })).toBe('D:\\L\\hermes')
    expect(win({ LOCALAPPDATA: '  ' })).toBe('C:\\Users\\me\\AppData\\Local\\hermes')
    expect(hermesRootOf({}, '/home/me', 'linux')).toBe('/home/me/.hermes')
    expect(hermesRootOf({ HERMES_HOME: '' }, '/Users/me', 'darwin')).toBe('/Users/me/.hermes')
  })

  it('takes the suffix Hermes adds to its data folder', () => {
    expect(win({ HERMES_DATA_DIR_SUFFIX: '-dev' })).toBe('C:\\Users\\me\\AppData\\Local\\hermes-dev')
    expect(hermesRootOf({ HERMES_DATA_DIR_SUFFIX: '-dev' }, '/home/me', 'linux')).toBe('/home/me/.hermes-dev')
  })

  // Hermes's get_default_hermes_root: a home under its own folder is a profile of it, one elsewhere is the root of its
  // profiles or a root by itself
  it('is the root a HERMES_HOME belongs to', () => {
    expect(win({ HERMES_HOME: 'C:\\Users\\me\\AppData\\Local\\hermes\\profiles\\p1' })).toBe('C:\\Users\\me\\AppData\\Local\\hermes')
    expect(win({ HERMES_HOME: 'c:\\users\\ME\\appdata\\local\\HERMES' })).toBe('C:\\Users\\me\\AppData\\Local\\hermes')
    expect(win({ HERMES_HOME: 'D:\\h\\profiles\\work' })).toBe('D:\\h')
    expect(win({ HERMES_HOME: 'D:\\h\\profiles\\work\\' })).toBe('D:\\h')
    expect(win({ HERMES_HOME: 'D:\\plain' })).toBe('D:\\plain')
    expect(hermesRootOf({ HERMES_HOME: '/srv/h/profiles/a' }, '/home/me', 'linux')).toBe('/srv/h')
    expect(hermesRootOf({ HERMES_HOME: '/home/me/.hermes/profiles/a' }, '/home/me', 'linux')).toBe('/home/me/.hermes')
  })

  // Hermes reads HERMES_HOME through expanduser(expandvars(...)) (hermes_constants._expand_hermes_home)
  it('reads HERMES_HOME as Hermes expands it', () => {
    expect(win({ HERMES_HOME: '~\\h\\profiles\\w' })).toBe('C:\\Users\\me\\h')
    expect(win({ HERMES_HOME: '%HROOT%\\profiles\\w', HROOT: 'D:\\h' })).toBe('D:\\h')
    expect(win({ HERMES_HOME: '%hroot%\\profiles\\w', HROOT: 'D:\\h' })).toBe('D:\\h')
    expect(win({ HERMES_HOME: '${HROOT}\\profiles\\w', HROOT: 'D:\\h' })).toBe('D:\\h')
    expect(hermesRootOf({ HERMES_HOME: '~/h/profiles/w' }, '/home/me', 'linux')).toBe('/home/me/h')
    expect(hermesRootOf({ HERMES_HOME: '$HROOT/profiles/w', HROOT: '/srv/h' }, '/home/me', 'linux')).toBe('/srv/h')
    // A name the environment does not hold stays as it is, as Python's expandvars leaves it
    expect(hermesRootOf({ HERMES_HOME: '/srv/$NOPE/profiles/w' }, '/home/me', 'linux')).toBe('/srv/$NOPE')
    expect(win({ HERMES_HOME: 'D:\\%NOPE%' })).toBe('D:\\%NOPE%')
  })
})

describe('hermesPcHomeOf', () => {
  const root = 'C:\\Users\\me\\AppData\\Local\\hermes'
  const reading = (text: string | null) => (file: string): string | null => (file === `${root}\\active_profile` ? text : null)

  it('is HERMES_HOME when the environment names one', () => {
    expect(hermesPcHomeOf({ HERMES_HOME: 'D:\\h\\profiles\\work' }, 'C:\\Users\\me', 'win32', reading('other'))).toBe('D:\\h\\profiles\\work')
    expect(hermesPcHomeOf({ HERMES_HOME: '~\\h' }, 'C:\\Users\\me', 'win32', reading('other'))).toBe('C:\\Users\\me\\h')
  })

  it('is the profile the root says is in use, else the root', () => {
    expect(hermesPcHomeOf({}, 'C:\\Users\\me', 'win32', reading('work\n'))).toBe(`${root}\\profiles\\work`)
    expect(hermesPcHomeOf({}, 'C:\\Users\\me', 'win32', reading('\uFEFFwork'))).toBe(`${root}\\profiles\\work`)
    expect(hermesPcHomeOf({}, 'C:\\Users\\me', 'win32', reading('default'))).toBe(root)
    expect(hermesPcHomeOf({}, 'C:\\Users\\me', 'win32', reading('  '))).toBe(root)
    expect(hermesPcHomeOf({}, 'C:\\Users\\me', 'win32', reading(null))).toBe(root)
  })

  // A name that is not a profile's could climb out of the root
  it('takes no name Hermes would refuse as a profile', () => {
    expect(hermesPcHomeOf({}, 'C:\\Users\\me', 'win32', reading('..\\..\\x'))).toBe(root)
    expect(hermesPcHomeOf({}, 'C:\\Users\\me', 'win32', reading('Work'))).toBe(root)
  })
})

describe('hermesProfileName', () => {
  it('is astera- and the nickname in the letters a profile name takes', () => {
    expect(hermesProfileName('Work Laptop!')).toBe('astera-work-laptop')
    expect(hermesProfileName('my_box-2')).toBe('astera-my_box-2')
    expect(hermesProfileName('  --Home--  ')).toBe('astera-home')
  })

  it('is astera-account when nothing of the nickname is left', () => {
    expect(hermesProfileName('개인')).toBe('astera-account')
    expect(hermesProfileName('!!!')).toBe('astera-account')
    expect(hermesProfileName('_')).toBe('astera-account')
  })

  // uniqueDir adds -2, -3: the name with it is still one Hermes takes
  it('leaves room for a number within the 64 letters of a profile name', () => {
    const long = hermesProfileName('a'.repeat(70))
    expect(long.length).toBeLessThanOrEqual(57)
    expect(`${long}-99`).toMatch(PROFILE)
    expect(hermesProfileName(`${'b'.repeat(49)}-c`)).not.toMatch(/-$/)
  })

  it('always gives a name Hermes takes for a profile', () => {
    for (const label of ['Work Laptop!', '개인', 'a'.repeat(70), 'Ünïcode', '-x-', 'A_B']) expect(hermesProfileName(label)).toMatch(PROFILE)
  })
})

describe('isAsteraProfile', () => {
  it('is a profile of an Astera account only', () => {
    expect(HERMES_PROFILE_PREFIX).toBe('astera-')
    expect(isAsteraProfile('astera-work')).toBe(true)
    expect(isAsteraProfile('astera-work-2')).toBe(true)
    expect(isAsteraProfile('work')).toBe(false)
    expect(isAsteraProfile('astera-')).toBe(false)
    expect(isAsteraProfile('Astera-work')).toBe(false)
    expect(isAsteraProfile('.deleted')).toBe(false)
  })
})

// A profile whose approvals.mode is off runs a dangerous command without asking (spec 2026-12-19 "묻고 실행하기")
describe('hermesAsksNever', () => {
  const homeWith = (config: string | null): string => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-home-'))
    if (config !== null) fs.writeFileSync(path.join(home, 'config.yaml'), config)
    return home
  }
  it('is a profile whose approvals are off, in either way YAML says it', async () => {
    expect(await hermesAsksNever(homeWith('approvals:\n  mode: off\n'))).toBe(true)
    expect(await hermesAsksNever(homeWith('approvals:\n  mode: "off"\n'))).toBe(true)
    expect(await hermesAsksNever(homeWith('approvals:\n  mode: false\n'))).toBe(true)
    expect(await hermesAsksNever(homeWith('approvals:\n  mode: OFF\n'))).toBe(true)
  })
  it('is none that asks, says nothing, or cannot be read', async () => {
    expect(await hermesAsksNever(homeWith('approvals:\n  mode: smart\n'))).toBe(false)
    expect(await hermesAsksNever(homeWith('approvals:\n  mode: manual\n'))).toBe(false)
    expect(await hermesAsksNever(homeWith('model:\n  provider: custom\n'))).toBe(false)
    expect(await hermesAsksNever(homeWith(null))).toBe(false)
    expect(await hermesAsksNever(homeWith('approvals: [\n'))).toBe(false)
    expect(await hermesAsksNever(path.join(os.tmpdir(), 'no-such-hermes-home'))).toBe(false)
  })
})
