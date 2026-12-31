import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { EXAMPLE } from '../example'
import { isOver, realOnes } from './example'

const [pc, laptop, example] = ['rt_pc', 'rt_laptop', EXAMPLE].map((runtimeId) => ({ runtimeId }))

it('is no computer of the person', () => {
  expect(realOnes([pc, example, laptop])).toEqual([pc, laptop])
  expect(realOnes([example])).toEqual([])
})
it('is over once there is one', () => {
  expect([[], [example], [pc], [pc, laptop]].map(isOver)).toEqual([false, false, false, false])
  expect([[pc, example], [example, laptop]].map(isOver)).toEqual([true, true])
})

// Both hold the phone's own modules, so what they do is read here
const source = (name: string): string => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8')
it('alone locks nothing and is told of nowhere', () => {
  expect(source('client.ts')).toContain('prefs.now().lock && realOnes(client.computers()).length > 0')
  expect(source('notices.ts')).toMatch(/computers: \(\) =>\s+realOnes\(client\.computers\(\)\)/)
})
it('asks for no notices', () => expect(source('app/(tabs)/settings.tsx')).toContain('{!example && <Notices />}'))
