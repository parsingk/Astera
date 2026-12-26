import { describe, expect, it } from 'vitest'
import { elsewhere, signIns } from './signIns'

const deps = (o: { env?: NodeJS.ProcessEnv; files?: Record<string, string>; gone?: string[]; signedOut?: string[] } = {}) => ({
  env: o.env ?? {},
  readText: async (p: string) => o.files?.[p.replace(/\\/g, '/')] ?? null,
  exists: async (dir: string) => !(o.gone ?? []).includes(dir),
  isLoggedIn: async (a: { configDir: string }) => !(o.signedOut ?? []).includes(a.configDir)
})
const claude = { id: 'a1', label: '회사', provider: 'claude' as const, configDir: '/c1' }
const codex = { id: 'a2', label: ' ', provider: 'codex' as const, configDir: '/x1' }

describe('elsewhere (remote logs and diagnosis design §5.9)', () => {
  it('an account of the usual kind signs in and talks where Astera thinks', async () => {
    expect(await elsewhere(claude, deps())).toEqual({ address: false, signIn: false })
    expect(await elsewhere(codex, deps({ files: { '/x1/config.toml': 'model = "gpt-5"\n[model_providers.mine]\nmodel_provider = "mine"\n' } }))).toEqual({ address: false, signIn: false })
  })
  it('a key or a key helper is another sign-in at the same address', async () => {
    for (const env of [{ ANTHROPIC_API_KEY: 'k' }, { ANTHROPIC_AUTH_TOKEN: 'k' }, { CLAUDE_CODE_OAUTH_TOKEN: 'k' }]) expect(await elsewhere(claude, deps({ env }))).toEqual({ address: false, signIn: true })
    expect(await elsewhere(claude, deps({ files: { '/c1/settings.json': '{"apiKeyHelper":"/bin/key"}' } }))).toEqual({ address: false, signIn: true })
    expect(await elsewhere(codex, deps({ env: { OPENAI_API_KEY: 'k' } }))).toEqual({ address: false, signIn: true })
  })
  it('another address or another provider is both', async () => {
    for (const name of ['ANTHROPIC_BASE_URL', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY']) {
      expect(await elsewhere(claude, deps({ env: { [name]: '1' } })), name).toEqual({ address: true, signIn: true })
      expect(await elsewhere(claude, deps({ files: { '/c1/settings.json': JSON.stringify({ env: { [name]: '1' } }) } })), name).toEqual({ address: true, signIn: true })
    }
    expect(await elsewhere(codex, deps({ files: { '/x1/config.toml': "model_provider = 'mine'\n" } }))).toEqual({ address: true, signIn: true })
    expect(await elsewhere(codex, deps({ files: { '/x1/config.toml': 'model_provider = "openai"\n' } }))).toEqual({ address: false, signIn: false })
  })
  it("one provider's variables say nothing of the other's, and an empty one says nothing", async () => {
    expect(await elsewhere(codex, deps({ env: { ANTHROPIC_BASE_URL: 'x' } }))).toEqual({ address: false, signIn: false })
    expect(await elsewhere(claude, deps({ env: { ANTHROPIC_API_KEY: '', OPENAI_API_KEY: 'k' } }))).toEqual({ address: false, signIn: false })
  })
  it('a settings file that is not one says nothing', async () => {
    for (const text of ['', '{', '[]', '"x"', '{"env":[]}']) expect(await elsewhere(claude, deps({ files: { '/c1/settings.json': text } }))).toEqual({ address: false, signIn: false })
  })
})

describe('signIns', () => {
  it('names the accounts that are signed out, each by its id and its label', async () => {
    expect(await signIns([claude, codex, { ...claude, id: 'a3', configDir: '/c3' }], deps({ signedOut: ['/c1', '/x1'] }))).toEqual({ checked: 3, out: [{ id: 'a1', label: '회사' }, { id: 'a2', label: ' ' }] })
  })
  it('leaves out one whose folder is gone and one that signs in another way', async () => {
    expect(await signIns([claude, codex], deps({ env: { OPENAI_API_KEY: 'k' }, gone: ['/c1'], signedOut: ['/c1', '/x1'] }))).toEqual({ checked: 0, out: [] })
  })
  it('one that cannot be asked is not called signed out', async () => {
    expect(await signIns([claude], { ...deps(), isLoggedIn: () => Promise.reject(new Error('EIO')) })).toEqual({ checked: 0, out: [] })
  })
})
