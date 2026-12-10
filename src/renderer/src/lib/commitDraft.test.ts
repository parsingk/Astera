import { describe, it, expect } from 'vitest'
import { getDraft, setDraft } from './commitDraft'

describe('commit drafts', () => {
  it('keeps one draft per work tree, the same folder in another case on win32', () => {
    setDraft(String.raw`C:\R`, 'feat: a thing', 'win32')
    expect(getDraft(String.raw`c:\r`, 'win32')).toBe('feat: a thing')
    expect(getDraft(String.raw`C:\Other`, 'win32')).toBe('')
  })

  it('keeps two drafts for folders that differ only in case on linux', () => {
    setDraft('/home/u/Proj', 'upper', 'linux')
    expect(getDraft('/home/u/proj', 'linux')).toBe('')
    expect(getDraft('/home/u/Proj', 'linux')).toBe('upper')
  })

  it('drops the draft when the text is blank', () => {
    setDraft('/r', 'something', 'linux')
    setDraft('/r', '  \n ', 'linux')
    expect(getDraft('/r', 'linux')).toBe('')
  })
})
