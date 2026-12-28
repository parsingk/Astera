import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { homeOf, homeSignInOf } from './homeSignIn'

let dir: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'home-sign-in-'))
})
afterEach(() => fs.rm(dir, { recursive: true, force: true }))

const put = async (file: string, text: string): Promise<void> => {
  await fs.mkdir(path.dirname(path.join(dir, file)), { recursive: true })
  await fs.writeFile(path.join(dir, file), text)
}

describe('homeOf', () => {
  it('is the account folder, what the environment names, or the PC’s own', () => {
    expect(homeOf('copilot', {}, '/h/me')).toBe(path.join('/h/me', '.copilot'))
    expect(homeOf('grok', {}, '/h/me')).toBe(path.join('/h/me', '.grok'))
    expect(homeOf('kimi', {}, '/h/me')).toBe(path.join('/h/me', '.kimi-code'))
    expect(homeOf('qwen', {}, '/h/me')).toBe(path.join('/h/me', '.qwen'))
    expect(homeOf('pi', {}, '/h/me')).toBe(path.join('/h/me', '.pi', 'agent'))
    expect(homeOf('pi', { PI_CODING_AGENT_DIR: '/p' }, '/h/me')).toBe('/p')
    expect(homeOf('deepseek-harness', {}, '/h/me')).toBe(path.join('/h/me', '.dsh'))
    expect(homeOf('deepseek-harness', { DSH_HOME: '/d' }, '/h/me')).toBe('/d')
    expect(homeOf('kimi', { KIMI_CODE_HOME: '/k' }, '/h/me', '/h/me/.kimi-accounts/work')).toBe('/h/me/.kimi-accounts/work')
  })

  // Hermes's is where Hermes itself runs (hermesHome.ts): HERMES_HOME, else the profile its root says is in use, else the root
  it('is Hermes’s own folder, an account’s profile or what HERMES_HOME names', () => {
    expect(homeOf('hermes', { LOCALAPPDATA: 'C:\\L' }, 'C:\\Users\\me', null, 'win32')).toBe('C:\\L\\hermes')
    expect(homeOf('hermes', {}, '/home/me', null, 'linux')).toBe('/home/me/.hermes')
    expect(homeOf('hermes', { HERMES_HOME: 'D:\\h\\profiles\\work' }, 'C:\\Users\\me', null, 'win32')).toBe('D:\\h\\profiles\\work')
    expect(homeOf('hermes', {}, 'C:\\Users\\me', 'C:\\L\\hermes\\profiles\\astera-work', 'win32')).toBe('C:\\L\\hermes\\profiles\\astera-work')
  })
})

describe('homeSignInOf', () => {
  it('a folder nothing was written to is signed out', async () => {
    for (const preset of ['grok', 'kimi', 'qwen', 'pi', 'deepseek-harness', 'hermes'] as const) {
      expect(await homeSignInOf(preset, dir), preset).toBe(false)
      expect(await homeSignInOf(preset, path.join(dir, 'missing')), preset).toBe(false)
    }
  })

  it('Grok is signed in once it keeps an auth.json, and with a model of the person’s own nobody can say', async () => {
    await put('config.toml', '[cli]\nauto_update = false\n[models]\ndefault = "grok-build"\n')
    expect(await homeSignInOf('grok', dir)).toBe(false)
    await put('config.toml', '[model.mine]\nmodel = "m"\nbase_url = "http://127.0.0.1:1/v1"\n')
    expect(await homeSignInOf('grok', dir)).toBeNull()
    await put('auth.json', '{"https://accounts.x.ai/sign-in":{"key":"k"}}')
    expect(await homeSignInOf('grok', dir)).toBe(true)
  })

  it('an auth.json a sign-out emptied is no sign-in', async () => {
    for (const preset of ['grok', 'pi'] as const) {
      await put('auth.json', '{}')
      expect(await homeSignInOf(preset, dir), preset).toBe(false)
      await put('auth.json', 'not json')
      expect(await homeSignInOf(preset, dir), preset).toBe(false)
    }
  })

  it('Kimi is signed in once its credentials folder holds one, and an MCP server’s is not one', async () => {
    await put('credentials/mcp/linear-ab.json', '{}')
    expect(await homeSignInOf('kimi', dir)).toBe(false)
    await put('config.toml', '[providers.local]\ntype = "openai"\napi_key = "x"\n')
    expect(await homeSignInOf('kimi', dir)).toBeNull()
    await put('credentials/kimi-code.json', '{"access_token":"t"}')
    expect(await homeSignInOf('kimi', dir)).toBe(true)
  })

  it('Qwen says itself how it was signed in to; models of the person’s own alone say nothing', async () => {
    await put('settings.json', '{ "ui": {"theme": "x"} }')
    expect(await homeSignInOf('qwen', dir)).toBe(false)
    await put('settings.json', '{ "modelProviders": { "openai": [{ "id": "m" }] } }')
    expect(await homeSignInOf('qwen', dir)).toBeNull()
    await put('settings.json', '{ // signed in\n "security": { "auth": { "selectedType": "openai" } } }')
    expect(await homeSignInOf('qwen', dir)).toBe(true)
  })

  it('Pi keeps a sign-in per provider in auth.json, and the person’s own models in models.json', async () => {
    await put('models.json', '{"providers":{"local":{"baseUrl":"http://127.0.0.1:1"}}}')
    expect(await homeSignInOf('pi', dir)).toBeNull()
    await put('auth.json', '{"anthropic":{"type":"oauth"}}')
    expect(await homeSignInOf('pi', dir)).toBe(true)
  })

  // dsh web stores what it is given in .credentials.yaml (dsh-credentials README); a provider of the person's own is an
  // llm-pi-ai entry of a profile's cordis.patch.yml, whose key may be in the environment, which the folder does not say
  it('DeepSeek is signed in once it keeps a .credentials.yaml, and with a provider of the person\u2019s own nobody can say', async () => {
    await put('profiles/acp/cordis.patch.yml', '# Your patch layer for this dsh profile\n[]\n')
    expect(await homeSignInOf('deepseek-harness', dir)).toBe(false)
    await put('profiles/acp/cordis.patch.yml', '- id: llm-pi-ai\n  config:\n    providers:\n      local:\n        apiKeyEnv: LOCAL_KEY\n')
    expect(await homeSignInOf('deepseek-harness', dir)).toBeNull()
    await put('.credentials.yaml', 'refs:\n  X: y\n')
    expect(await homeSignInOf('deepseek-harness', dir)).toBe(true)
  })
  // `hermes model` writes the provider it signed in to into config.yaml; its keys go to .env and auth.json, which are not read
  it('Hermes is signed in once its config names a provider; `auto` leaves it to the keys it finds, so nobody can say', async () => {
    expect(await homeSignInOf('hermes', dir)).toBe(false)
    await put('config.yaml', 'model:\n  default: m\n')
    expect(await homeSignInOf('hermes', dir)).toBe(false)
    await put('config.yaml', "model:\n  provider: ''\n")
    expect(await homeSignInOf('hermes', dir)).toBe(false)
    await put('config.yaml', 'model: [unclosed\n')
    expect(await homeSignInOf('hermes', dir)).toBe(false)
    await put('config.yaml', 'model:\n  provider: "auto"\n')
    expect(await homeSignInOf('hermes', dir)).toBeNull()
    await put('config.yaml', 'model:\n  provider: custom\n  base_url: http://127.0.0.1:1/v1\n  default: m\n')
    expect(await homeSignInOf('hermes', dir)).toBe(true)
    await put('config.yaml', 'model:\n  provider: nous\n')
    expect(await homeSignInOf('hermes', dir)).toBe(true)
  })

  it('an empty .credentials.yaml is no sign-in', async () => {
    await put('.credentials.yaml', '')
    expect(await homeSignInOf('deepseek-harness', dir)).toBe(false)
  })
})
