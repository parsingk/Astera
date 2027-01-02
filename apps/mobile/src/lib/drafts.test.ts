import { expect, it } from 'vitest'
import { createDrafts } from './drafts'

it('keeps what is being written to each session, until it is sent or its computer is gone', () => {
  const drafts = createDrafts()
  expect(drafts.get('pc', 's')).toBe('')
  drafts.set('pc', 's', 'half a th')
  drafts.set('mac', 's', 'another')
  expect([drafts.get('pc', 's'), drafts.get('mac', 's'), drafts.get('pc', 'other')]).toEqual(['half a th', 'another', ''])
  drafts.set('pc', 's', '')
  expect(drafts.get('pc', 's')).toBe('')
  drafts.set('pc', 's', 'x')
  drafts.forget('pc')
  expect([drafts.get('pc', 's'), drafts.get('mac', 's')]).toEqual(['', 'another'])
})
