import { expect, it } from 'vitest'
import { sayIn } from '../words'
import { halfHours, isNoTime, nearest, quietSaid } from './wheel'

it('48 half hours, as the language says them', () => {
  const [ko, ja] = [halfHours('ko'), halfHours('ja')]
  expect([ko.length, ko[0], ko[27], ko[47]]).toEqual([48, { minute: 0, said: '오전 12:00' }, { minute: 810, said: '오후 1:30' }, { minute: 1410, said: '오후 11:30' }])
  expect([ja[1].said, ja[44].said]).toEqual(['0:30', '22:00'])
})
it('a scroll ends on the nearest', () => {
  expect([-30, 0, 20, 22, 42 * 47, 42 * 60].map((y) => nearest(y, 42, 48))).toEqual([0, 0, 0, 1, 47, 47])
})
it('from and to alike is no time at all', () => {
  expect([isNoTime({ on: true, from: 60, to: 60 }), isNoTime({ on: false, from: 60, to: 60 }), isNoTime({ on: true, from: 1320, to: 480 })]).toEqual([true, false, false])
})
it('is said by its ends, or as off', () => {
  expect([quietSaid({ on: true, from: 1320, to: 480 }, 'ko', sayIn('ko')), quietSaid({ on: false, from: 1320, to: 480 }, 'ko', sayIn('ko'))]).toEqual(['오후 10:00~오전 8:00', '꺼짐'])
  expect(quietSaid({ on: true, from: 1320, to: 480 }, 'en', sayIn('en')).replace(/\s/g, ' ')).toBe('10:00 PM to 8:00 AM')
})
