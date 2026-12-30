// `accounts-models` (mobile model design): what an account's new conversation starts on, as a phone reads it.
import { beforeEach, describe, expect, it } from 'vitest'
import type { Account } from '../core/types'
import type { ModelListResult } from '../core/models/types'
import { createAccountModels } from './accountModels'

const account = (id: string, provider: Account['provider'] = 'claude'): Account => ({ id, label: id, configDir: `D:/secret/${id}`, color: '#000', createdAt: '2026-12-30T00:00:00.000Z', provider })
const LIST: ModelListResult = {
  models: [
    { provider: 'codex', id: 'gpt-a', name: 'A', isDefault: true, effortLevels: ['low', 'ultra'], defaultEffort: 'low' },
    { provider: 'codex', id: 'gpt-b', name: 'B', effortLevels: ['low', 'medium'], defaultEffort: 'medium' }
  ],
  current: { model: 'gpt-a', effort: 'ultra' }
}

let now: number
let asked: string[]
let says: () => Promise<ModelListResult>
beforeEach(() => {
  now = 0
  asked = []
  says = async () => LIST
})
const rig = () => createAccountModels({ accounts: async () => [account('a1', 'codex'), account('a2')], list: async (a) => (asked.push(a.id), says()), now: () => now })

describe('accounts-models', () => {
  it('says what a new conversation on the account starts on, and what may be picked instead', async () => {
    const r = await rig().read('a1')
    expect(r).toEqual({ model: 'gpt-a', effort: 'ultra', models: [{ id: 'gpt-a', name: 'A', default: true, efforts: ['low', 'ultra'] }, { id: 'gpt-b', name: 'B', efforts: ['low', 'medium'] }] })
    expect(await rig().read('gone')).toBeNull()
  })

  it('asks the CLI once in ten minutes for each account, and once for readers at the same moment', async () => {
    const models = rig()
    await Promise.all([models.read('a1'), models.read('a1'), models.read('a2')])
    now = 9 * 60_000
    await models.read('a1')
    expect(asked).toEqual(['a1', 'a2'])
    now = 10 * 60_000 + 1
    await models.read('a1')
    expect(asked).toEqual(['a1', 'a2', 'a1'])
  })

  it('a failure is said and not kept', async () => {
    const models = rig()
    says = async () => ({ models: [], error: 'not logged in' })
    await expect(models.read('a1')).rejects.toThrow('not logged in')
    says = async () => Promise.reject(new Error('CLI_MISSING: codex'))
    await expect(models.read('a1')).rejects.toThrow('CLI_MISSING')
    says = async () => LIST
    expect((await models.read('a1'))?.models).toHaveLength(2)
  })

  it('without the CLI’s word on its own settings, the default is what it starts on', async () => {
    says = async () => ({ models: LIST.models })
    expect(await rig().read('a1')).toMatchObject({ model: 'gpt-a', effort: null })
  })

  it('a pick is held to that list, with an effort the model takes', async () => {
    const models = rig()
    expect(await models.pick(account('a1', 'codex'), 'gpt-b', null)).toEqual({ model: 'gpt-b', effort: 'medium' })
    expect(await models.pick(account('a1', 'codex'), 'gpt-a', null)).toEqual({ model: 'gpt-a', effort: 'ultra' })
    expect(await models.pick(account('a1', 'codex'), 'gpt-b', 'low')).toEqual({ model: 'gpt-b', effort: 'low' })
    await expect(models.pick(account('a1', 'codex'), '--yolo', null)).rejects.toBeInstanceOf(RangeError)
  })
})
