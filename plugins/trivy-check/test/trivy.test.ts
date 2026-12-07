// Finding the person's Trivy and checking it (batch D design §10): the version and the database it reports, the
// compromised release and versions below the minimum refused, Trivy found by the setting or on PATH, and every run an
// argument list with no shell and none of Astera's own variables.
import { describe, it, expect } from 'vitest'
import { COMPROMISED, DB_DISK_GB, DB_FALLBACK, DB_SIZE_MB, DB_SOURCE, TRIVY_MIN, findTrivy, parseVersion, versionProblem } from '../lib/trivy.mjs'
import { childEnv, createRunner, trivyEnv } from '../lib/process.mjs'

/** `trivy version --format json` as Trivy prints it, with a database downloaded. */
const WITH_DB = JSON.stringify({
  Version: '0.70.0',
  VulnerabilityDB: { Version: 2, NextUpdate: '2026-12-08T00:21:13.637484797Z', UpdatedAt: '2026-12-07T00:21:13.637485097Z', DownloadedAt: '2026-12-07T03:44:46.437924Z' },
  JavaDB: { Version: 1, NextUpdate: '2026-12-10T00:00:00Z', UpdatedAt: '2026-12-07T00:00:00Z', DownloadedAt: '2026-12-07T03:44:47Z' }
})

describe('parseVersion', () => {
  it('reads the version and the vulnerability database Trivy reports', () => {
    expect(parseVersion(WITH_DB)).toEqual({
      version: '0.70.0',
      db: { version: 2, updatedAt: '2026-12-07T00:21:13.637485097Z', nextUpdate: '2026-12-08T00:21:13.637484797Z', downloadedAt: '2026-12-07T03:44:46.437924Z' }
    })
  })
  it('has no database when Trivy has not downloaded one', () => {
    expect(parseVersion(JSON.stringify({ Version: '0.70.0' }))).toEqual({ version: '0.70.0', db: null })
  })
  it('reads nothing from what is not Trivy’s answer', () => {
    expect(parseVersion('Version: 0.70.0')).toBeNull()
    expect(parseVersion(JSON.stringify({ version: 1 }))).toBeNull()
  })
})

describe('versionProblem', () => {
  it('refuses the compromised release by name', () => {
    expect(COMPROMISED).toEqual(['0.69.4'])
    expect(versionProblem('0.69.4', '0.1.0')).toBe('compromised')
    expect(versionProblem('v0.69.4', '0.1.0')).toBe('compromised')
  })
  it('refuses a version below the minimum, and one it cannot read', () => {
    expect(versionProblem('0.50.1', '0.60.0')).toBe('tooOld')
    expect(versionProblem('0.60.0', '0.60.10')).toBe('tooOld')
    expect(versionProblem(null, '0.60.0')).toBe('unreadable')
    expect(versionProblem('dev', '0.60.0')).toBe('unreadable')
  })
  it('takes the minimum and anything newer', () => {
    expect(versionProblem(TRIVY_MIN, TRIVY_MIN)).toBeNull()
    expect(versionProblem('1.0.0', '0.60.0')).toBeNull()
    expect(versionProblem('0.60.10', '0.60.9')).toBeNull()
  })
})

// Measured by the real run with Trivy 0.77.0 (batch D Task 15)
describe('what the real run measured', () => {
  it('runs Trivy 0.77.0 and newer, the version run', () => {
    expect(TRIVY_MIN).toBe('0.77.0')
    expect(versionProblem('0.76.2', TRIVY_MIN)).toBe('tooOld')
    expect(versionProblem('0.77.0', TRIVY_MIN)).toBeNull()
  })
  it('says where the database comes from as addresses only, and its size: 151 MB down, about 2 GB unpacked', () => {
    expect(DB_SOURCE).toBe('mirror.gcr.io/aquasec/trivy-db')
    expect(DB_FALLBACK).toBe('ghcr.io/aquasecurity/trivy-db')
    expect([DB_SIZE_MB, DB_DISK_GB]).toEqual([151, 2])
  })
})

describe('findTrivy', () => {
  const exe = (set: string[]) => (p: string) => set.includes(p)
  it('takes an absolute setting that is a program', () => {
    expect(findTrivy('C:\\tools\\trivy.exe', { platform: 'win32', env: {}, isExecutable: exe(['C:\\tools\\trivy.exe']) })).toBe('C:\\tools\\trivy.exe')
    expect(findTrivy('/opt/trivy/trivy', { platform: 'linux', env: {}, isExecutable: exe(['/opt/trivy/trivy']) })).toBe('/opt/trivy/trivy')
  })
  it('refuses a relative setting, and a set path that is not a program, rather than running another Trivy', () => {
    expect(findTrivy('trivy', { platform: 'linux', env: { PATH: '/usr/bin' }, isExecutable: exe(['/usr/bin/trivy']) })).toBeNull()
    expect(findTrivy('/opt/none/trivy', { platform: 'linux', env: { PATH: '/usr/bin' }, isExecutable: exe(['/usr/bin/trivy']) })).toBeNull()
  })
  it('looks on PATH without a setting: trivy.exe under the Path of Windows, trivy elsewhere', () => {
    expect(findTrivy(undefined, { platform: 'win32', env: { Path: 'C:\\a;C:\\b' }, isExecutable: exe(['C:\\b\\trivy.exe']) })).toBe('C:\\b\\trivy.exe')
    expect(findTrivy('', { platform: 'linux', env: { PATH: '/usr/local/bin:/usr/bin' }, isExecutable: exe(['/usr/bin/trivy']) })).toBe('/usr/bin/trivy')
    expect(findTrivy(undefined, { platform: 'linux', env: { PATH: '/usr/bin' }, isExecutable: exe([]) })).toBeNull()
  })
})

describe('running Trivy', () => {
  // Final review I5: the person's TRIVY_ variables (a severity, skipped folders, a VEX, a config) narrowed the scan
  it('gives a scan only TRIVY_CACHE_DIR of Trivy’s variables, and an update also the database’s address and login', () => {
    const env = { PATH: '/usr/bin', TRIVY_CACHE_DIR: '/c', TRIVY_SEVERITY: 'CRITICAL', trivy_skip_dirs: 'src', TRIVY_DB_REPOSITORY: 'r', TRIVY_USERNAME: 'u' }
    expect(trivyEnv(env, 'scan')).toEqual({ PATH: '/usr/bin', TRIVY_CACHE_DIR: '/c' })
    expect(trivyEnv(env, 'update')).toEqual({ PATH: '/usr/bin', TRIVY_CACHE_DIR: '/c', TRIVY_DB_REPOSITORY: 'r', TRIVY_USERNAME: 'u' })
  })

  it('leaves Astera’s own variables out of a child’s environment', () => {
    expect(childEnv({ ASTERA_INFO: 'x', astera_session: 'y', PATH: '/usr/bin', TRIVY_CACHE_DIR: '/c' })).toEqual({ PATH: '/usr/bin', TRIVY_CACHE_DIR: '/c' })
  })

  // Review Focus 4: a Task folder with a space and Korean characters reaches the program as one argument, through no shell
  it('passes a folder with a space and Korean characters as one argument, and no Astera variable', async () => {
    const folder = process.platform === 'win32' ? 'C:\\work\\my repo\\한글' : '/tmp/my repo/한글'
    const run = createRunner({ program: process.execPath, env: childEnv({ ...process.env, ASTERA_INFO: 'secret' }) })
    const r = await run.run(['-e', 'process.stdout.write(JSON.stringify([process.argv.slice(1), process.env.ASTERA_INFO ?? null]))', folder], { timeoutMs: 20_000 })
    expect(r.code).toBe(0)
    expect(JSON.parse(r.stdout)).toEqual([[folder], null])
  })
})
