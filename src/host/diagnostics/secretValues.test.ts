import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { profileSecretValues } from './secretValues'
import { pluginSecrets } from '../plugins/pluginData'
import { extensionSecrets } from '../../core/extensions/secrets'
import { agentSecretStore } from '../../core/agents/agentStore'
import { secretFileOf } from '../../core/agents/agentSecrets'
import { ensureToken } from '../../core/mcp/httpToken'
import { appKeyPath, hostKeyPath } from '../../core/host/hostKey'
import { openSecretStore } from '../../core/secrets/secretStore'
import { extensionPaths } from '../../core/profile/paths'
import { pluginsRoot } from '../plugins/registry'

let dir: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-secrets-'))
})
afterEach(() => fs.rm(dir, { recursive: true, force: true }))
const put = async (file: string, text: string): Promise<void> => {
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, text)
}

describe('profileSecretValues (remote logs and diagnosis design §5.2)', () => {
  it('a profile that keeps none has none, and no folder is made by looking', async () => {
    expect(await profileSecretValues(dir)).toEqual({ values: [], unchecked: [] })
    expect(await fs.readdir(dir)).toEqual([])
  })
  // Written by the modules that own each, so a store that moves fails here
  it('finds what every store of the profile holds', async () => {
    await pluginSecrets(dir, '@lee+notes').setting.set('token', 'plugin-setting-value')
    await pluginSecrets(dir, 'other').secret.set('kept', 'plugin-own-value')
    await extensionSecrets(dir).put('m1.GITHUB_TOKEN', 'extension-value')
    await agentSecretStore(dir).withLock((tx) => tx.write(secretFileOf('ext1', 'KEY'), 'agent-value'))
    const token = await ensureToken(dir)
    await put(path.join(dir, 'slack.json'), JSON.stringify({ botToken: 'bot-value', appToken: 'app-value', webhookUrl: 'https://hooks.slack.com/services/T/B/x', channelId: 'C0123456', runReports: true }))
    await put(hostKeyPath(dir), 'host-key-value')
    await put(appKeyPath(dir), 'app-key-value')
    await openSecretStore({ dir: path.join(dir, 'remote'), profileDir: dir }).withLock((tx) => tx.write('identity.key', 'identity-value'))
    await openSecretStore({ dir: path.join(dir, 'runtimes'), profileDir: dir }).withLock(async (tx) => {
      await tx.write('rt_1.token', 'pairing-token-value')
      await tx.write('registry.json', '{"runtimes":[]}')
    })
    const got = await profileSecretValues(dir)
    expect(got.unchecked).toEqual([])
    expect([...got.values].sort()).toEqual(
      ['plugin-setting-value', 'plugin-own-value', 'extension-value', 'agent-value', token, 'bot-value', 'app-value', 'https://hooks.slack.com/services/T/B/x', 'host-key-value', 'app-key-value', 'identity-value', 'pairing-token-value'].sort()
    )
  })
  it('one that cannot be read is named, and the rest are still found', async () => {
    await put(path.join(dir, 'slack.json'), '{ not json')
    // A folder where a file is expected fails on every system, whoever runs the test
    await fs.mkdir(path.join(dir, 'mcp-http-token'))
    await put(hostKeyPath(dir), 'host-key-value')
    expect(await profileSecretValues(dir)).toEqual({ values: ['host-key-value'], unchecked: ['Slack', 'the MCP entrance'] })
  })
  // Final review I3: one file nobody can read left every other value of its store in the open
  it('what can be read of a store is found beside what cannot', async () => {
    await pluginSecrets(dir, 'other').secret.set('kept', 'plugin-own-value')
    await extensionSecrets(dir).put('m1.GITHUB_TOKEN', 'extension-value')
    const plugins = path.join(pluginsRoot(dir), 'secrets')
    await put(path.join(plugins, 'stray'), 'a stray value')
    await fs.mkdir(path.join(plugins, (await fs.readdir(plugins)).find((n) => n !== 'stray') as string, 'a-folder'))
    await fs.mkdir(path.join(extensionPaths(dir).secrets, 'm2.KEY'))
    const got = await profileSecretValues(dir)
    expect([...got.values].sort()).toEqual(['a stray value', 'extension-value', 'plugin-own-value'])
    expect(got.unchecked).toEqual(['the shared extensions', 'the plugins'])
  })
})
