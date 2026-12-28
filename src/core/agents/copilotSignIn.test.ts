import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ExternalReviewer } from '../settings/externalReviewers'
import { accountFields } from './agentAccount'
import { absPath } from '../testPaths'
import { copilotAcpArgs, copilotAsksByDefault, copilotLoginOf, copilotTrusts } from './copilotSignIn'

let home = ''
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-home-'))
})
afterEach(() => fs.rmSync(home, { recursive: true, force: true }))

const write = (file: string, text: string): void => fs.writeFileSync(path.join(home, file), text)
const own = (): ExternalReviewer => ({ id: 'ext_00000001', name: 'work', command: 'copilot', preset: 'copilot', ...accountFields('copilot', home) })
/** config.json as Copilot 1.0.128 writes it, its two comment lines first. */
const config = (o: unknown): string => `// User settings belong in settings.json.\n// This file is managed automatically.\n${JSON.stringify(o, null, 2)}\n`
const SIGNED_IN = config({ firstLaunchAt: '2026-12-16T13:38:56.669Z', lastLoggedInUser: { host: 'https://github.com', login: 'octocat' } })

describe('who a Copilot folder is signed in as', () => {
  it('reads the login and nothing else', async () => {
    write('config.json', SIGNED_IN)
    expect(await copilotLoginOf(home)).toBe('octocat')
  })

  it('is nobody in a folder that only started once, is empty, or cannot be read as one', async () => {
    expect(await copilotLoginOf(home)).toBeNull()
    write('config.json', config({ firstLaunchAt: '2026-12-16T13:38:56.669Z' }))
    expect(await copilotLoginOf(home)).toBeNull()
    write('config.json', '{ half')
    expect(await copilotLoginOf(home)).toBeNull()
  })
})

describe('what an ACP start of Copilot runs', () => {
  // Measured (1.0.128, 1.0.106): with no sign-in of its own it asks `gh auth token` and goes on as the PC's GitHub user
  it('keeps a folder nobody signed in to from running on the PC\'s GitHub sign-in', async () => {
    expect(await copilotAcpArgs(own())).toEqual(['--acp', '--no-auto-login'])
    write('config.json', SIGNED_IN)
    expect(await copilotAcpArgs(own())).toEqual(['--acp'])
  })

  // The flag has Copilot pass over a token in its environment too (its SDK's useLoggedInUser)
  it('leaves a registration that brings a GitHub token of its own to sign in by it', async () => {
    const withToken = (name: string, secret: boolean): ExternalReviewer => ({ ...own(), env: [...(own().env ?? []), secret ? { name, secret } : { name, secret, value: 't' }] })
    expect(await copilotAcpArgs(withToken('GH_TOKEN', true))).toEqual(['--acp'])
    expect(await copilotAcpArgs(withToken('copilot_github_token', false))).toEqual(['--acp'])
    expect(await copilotAcpArgs(withToken('OTHER', true))).toEqual(['--acp', '--no-auto-login'])
  })

  it('leaves the PC\'s sign-in and every other agent as they are', async () => {
    expect(await copilotAcpArgs({ ...own(), env: [] })).toEqual(['--acp'])
    expect(await copilotAcpArgs({ ...own(), args: ['acp'], command: 'opencode', preset: 'opencode' })).toEqual(['acp'])
    expect(await copilotAcpArgs({ command: 'copilot', args: ['--version'] })).toEqual(['--version'])
  })
})

describe('what a Copilot folder asks by itself', () => {
  // With no setting it "can start in manual or assisted mode" (its documentation), and in the second a model approves
  it('is known to ask only when its settings say so', async () => {
    expect(await copilotAsksByDefault(home)).toBe(false)
    write('settings.json', '{ "theme": "dark" }')
    expect(await copilotAsksByDefault(home)).toBe(false)
    write('settings.json', '{\n  "defaultPermissionMode": "manual", // asks\n}')
    expect(await copilotAsksByDefault(home)).toBe(true)
    for (const mode of ['allow-all', 'assisted', 'something-new']) {
      write('settings.json', `{ "defaultPermissionMode": "${mode}" }`)
      expect(await copilotAsksByDefault(home)).toBe(false)
    }
  })
})

describe('whether Copilot asks if a folder can be trusted', () => {
  // Measured (1.0.128, Windows): a folder under a trusted one, and one written in another case, are not asked about
  it('does not for a folder on its list or under one', async () => {
    write('config.json', config({ trustedFolders: [absPath('work', 'app')] }))
    expect(await copilotTrusts(home, absPath('work', 'app'), 'win32')).toBe(true)
    expect(await copilotTrusts(home, absPath('work', 'APP', 'src'), 'win32')).toBe(true)
    expect(await copilotTrusts(home, absPath('work', 'app2'), 'win32')).toBe(false)
    expect(await copilotTrusts(home, absPath('work'), 'win32')).toBe(false)
    expect(await copilotTrusts(home, absPath('work', 'app', 'src'), 'linux')).toBe(true)
    expect(await copilotTrusts(home, absPath('work', 'APP'), 'linux')).toBe(false)
  })

  // Only Windows takes both separators
  it.runIf(process.platform === 'win32')('does not for one written with the other separator', async () => {
    write('config.json', config({ trustedFolders: ['F:\\work\\app'] }))
    expect(await copilotTrusts(home, 'f:/work/APP/src', 'win32')).toBe(true)
  })

  it('does for every folder when there is no list to read', async () => {
    expect(await copilotTrusts(home, '/work/app', 'linux')).toBe(false)
    write('config.json', config({ trustedFolders: 'all' }))
    expect(await copilotTrusts(home, '/work/app', 'linux')).toBe(false)
  })
})
