import { describe, expect, it } from 'vitest'
import type { AgentConversation } from '../agentHistory/types'
import { newDshConversation } from './dshConversation'

const OPENED = Date.parse('2026-12-18T05:00:00.000Z')
const at = (s: number): string => new Date(OPENED + s * 1000).toISOString()
const row = (id: string, createdAt: string, folder = 'F:\\work'): AgentConversation => ({ kind: 'deepseek-harness', store: 'dsh', id, title: 't', folder, updatedAt: createdAt, createdAt })

// DeepSeek names a new conversation itself, and only once its first message is sent (measured, about 4 s after it)
describe('newDshConversation', () => {
  it('is the one made in its folder after it opened', () => {
    expect(newDshConversation([row('old', at(-60)), row('new', at(4))], { cwd: 'F:\\work', openedAt: OPENED, taken: new Set() })).toBe('new')
  })
  it('is none made in another folder, nor one made before it opened', () => {
    expect(newDshConversation([row('there', at(4), 'F:\\other'), row('old', at(-1))], { cwd: 'F:\\work', openedAt: OPENED, taken: new Set() })).toBeNull()
  })
  it('of two opened in one folder, is the one nearest its opening that no other tab holds', () => {
    const list = [row('second', at(9)), row('first', at(4))]
    expect(newDshConversation(list, { cwd: 'F:\\work', openedAt: OPENED, taken: new Set() })).toBe('first')
    expect(newDshConversation(list, { cwd: 'F:\\work', openedAt: OPENED, taken: new Set(['first']) })).toBe('second')
  })
  it('reads the folder however it is spelled on Windows', () => {
    expect(newDshConversation([row('new', at(4), 'f:\\Work\\')], { cwd: 'F:/work', openedAt: OPENED, taken: new Set(), platform: 'win32' })).toBe('new')
    expect(newDshConversation([row('new', at(4), '/w/Work')], { cwd: '/w/work', openedAt: OPENED, taken: new Set(), platform: 'linux' })).toBeNull()
  })
})
