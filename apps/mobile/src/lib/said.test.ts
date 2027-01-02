import { expect, it } from 'vitest'
import { createSaying } from './said'

const make = () => {
  const at = { now: 0, may: true }
  const told: string[] = []
  return { at, told, say: createSaying({ now: () => at.now, may: () => at.may, tell: (said, now) => void told.push(now ? `! ${said}` : said) }) }
}

it('says a line once where several screens that lie on each other have it', () => {
  const m = make()
  m.say('PC에 연결되지 않았습니다')
  m.at.now = 200
  m.say('PC에 연결되지 않았습니다')
  m.say('보내지 못했습니다', true)
  expect(m.told).toEqual(['PC에 연결되지 않았습니다', '! 보내지 못했습니다'])
  m.at.now = 5_000
  m.say('보내지 못했습니다', true)
  expect(m.told).toHaveLength(3)
})
it('says nothing of what lies under the lock, and that is not taken for said', () => {
  const m = make()
  m.at.may = false
  m.say('권한을 요청했습니다')
  m.at.may = true
  m.say('권한을 요청했습니다')
  expect(m.told).toEqual(['권한을 요청했습니다'])
})
