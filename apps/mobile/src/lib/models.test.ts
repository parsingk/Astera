import { describe, expect, it } from 'vitest'
import type { ChangeEnd, SessionModels } from '../../../../packages/mobile-client/src'
import { sayIn } from '../words'
import { changeArgs, chipOf, effortIn, modelSaid, startOn } from './models'

const ko = sayIn('ko')
const LEVELS = ['low', 'medium', 'high', 'xhigh']
const said: SessionModels = {
  model: 'opus',
  effort: 'high',
  models: [
    { id: 'opus', name: 'Opus 5.6', default: true, efforts: LEVELS },
    { id: 'sonnet', name: 'Sonnet 5.6', efforts: ['low', 'medium', 'high'] },
    { id: 'haiku', name: 'Haiku 5.5' }
  ]
}
const may = () => null

describe('the chip', () => {
  const of = (over: Partial<Parameters<typeof chipOf>[0]> = {}) => chipOf({ said, model: null, agent: 'Claude', terminal: false, may, ...over })
  it('says what the session runs on', () => {
    expect(of()).toEqual({ name: 'Opus 5.6', effort: 'high', picks: true })
    expect(of({ said: { ...said, model: 'haiku', effort: null } })).toEqual({ name: 'Haiku 5.5', picks: true })
    // One the list has not is called what the session calls it
    expect(of({ said: { ...said, model: 'claude-opus-4-1' } })).toMatchObject({ name: 'claude-opus-4-1' })
    expect(of({ said: null, model: 'opus' })).toEqual({ name: 'opus', picks: false })
    // Neither is known
    expect(of({ said: null })).toEqual({ name: 'Claude', picks: false })
    expect(of({ said: { ...said, model: null, effort: null } })).toEqual({ name: 'Claude', picks: true })
  })
  it('opens nothing without the permission to reply, or with nothing to choose from', () => {
    expect(of({ may: (cmd) => (cmd === 'sessions-model' ? { say: 'not-allowed' } : null) })).toEqual({ name: 'Opus 5.6', effort: 'high', picks: false })
    expect(of({ said: { model: null, effort: null, models: [] } })).toEqual({ name: 'Claude', picks: false })
  })
  it('of a terminal says the model on its screen, which is where it is changed', () => {
    expect(of({ terminal: true, model: 'Opus 5.6' })).toEqual({ name: 'Opus 5.6', picks: false })
    expect(of({ terminal: true, said: null, agent: 'Claude 터미널' })).toEqual({ name: 'Claude 터미널', picks: false })
  })
  it('is one line, whoever named the model', () => {
    expect(of({ said: { ...said, models: [{ id: 'opus', name: 'a\u202e\nb' }] } }).name).toBe('a b')
  })
})

describe('what is chosen', () => {
  it('keeps the effort in use where the model takes it, and else leaves it to the model', () => {
    expect(effortIn(said, 'opus', null)).toBe('high')
    expect(effortIn(said, 'sonnet', null)).toBe('high')
    expect(effortIn(said, 'sonnet', 'low')).toBe('low')
    expect(effortIn(said, 'sonnet', 'xhigh')).toBe('high')
    expect(effortIn({ ...said, effort: 'xhigh' }, 'sonnet', null)).toBeNull()
    expect(effortIn(said, 'haiku', 'low')).toBeNull()
  })
  it('is sent as the computer’s own list has it, and nothing is sent where it is what the session is on', () => {
    expect(changeArgs('s1', said, 'sonnet', 'low')).toEqual({ id: 's1', model: 'sonnet', effort: 'low' })
    expect(changeArgs('s1', said, 'haiku', 'low')).toEqual({ id: 's1', model: 'haiku' })
    expect(changeArgs('s1', said, 'opus', 'low')).toEqual({ id: 's1', model: 'opus', effort: 'low' })
    expect(changeArgs('s1', said, 'opus', 'high')).toBeNull()
    expect(changeArgs('s1', said, 'opus', null)).toBeNull()
    expect(changeArgs('s1', said, null, 'low')).toBeNull()
    expect(changeArgs('s1', said, 'gone', null)).toBeNull()
  })
  it('of an agent that says no effort for a model it is not on is that model alone', () => {
    const agent: SessionModels = { model: 'a', effort: 'high', models: [{ id: 'a', name: 'A', efforts: ['low', 'high'] }, { id: 'b', name: 'B' }] }
    expect(changeArgs('s1', agent, 'b', 'high')).toEqual({ id: 's1', model: 'b' })
  })
})

describe('what became of it', () => {
  it('is said in one line where it did not come to pass', () => {
    const of = (end: ChangeEnd) => modelSaid(end, ko)
    expect(of({ at: 'done', body: said })).toBeNull()
    expect(of({ at: 'refused', said: { say: 'unknown', code: 'HTTP_409' }, body: null } as never)).toEqual({ title: '모델을 바꾸지 못했습니다', sub: 'PC에서 확인해 주세요.', good: false })
    expect(of({ at: 'refused', said: { say: 'busy' }, body: null } as never)?.sub).toBe('잠시 뒤에 다시 시도해 주세요.')
    expect(of({ at: 'lost' })).toEqual({ title: '모델이 바뀌었는지 알 수 없습니다', sub: '입력창에 표시된 모델을 확인해 주세요.', good: false })
  })
})

describe('what a new session starts on', () => {
  it('is what the account starts on until another is chosen', () => {
    expect(startOn(said, 'a1', null)).toEqual({ name: 'Opus 5.6', usual: true, model: null })
    expect(startOn(said, 'a1', { account: 'a1', model: 'sonnet' })).toEqual({ name: 'Sonnet 5.6', usual: false, model: 'sonnet' })
    // The one it starts on anyway
    expect(startOn(said, 'a1', { account: 'a1', model: 'opus' })).toEqual({ name: 'Opus 5.6', usual: true, model: null })
  })
  it('is not what was chosen for another account, or is not there any more', () => {
    expect(startOn(said, 'a2', { account: 'a1', model: 'sonnet' })).toMatchObject({ usual: true, model: null })
    expect(startOn(said, 'a1', { account: 'a1', model: 'gone' })).toMatchObject({ usual: true, model: null })
  })
  it('has no name where the account does not say', () => {
    expect(startOn({ ...said, model: null }, 'a1', null)).toEqual({ name: '', usual: true, model: null })
  })
})
