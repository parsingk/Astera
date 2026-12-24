// The rule main itself holds a remote preview guest to (remote preview design A4, final review 1): whatever started
// the load, its main frame never shows a port of this computer under the Runtime's name.
import { describe, expect, it } from 'vitest'
import { guardRemoteFrames, type FrameSession } from './remoteFrames'

function fakeSession() {
  let filter: { urls: string[]; types?: string[] } | null = null
  type Listener = (d: { url: string }, cb: (r: { cancel?: boolean }) => void) => void
  let listener: Listener | null = null
  const ses: FrameSession = {
    webRequest: {
      onBeforeRequest: (f, l) => {
        filter = f
        listener = l
      }
    }
  }
  const ask = (url: string): boolean => {
    const answers: Array<boolean | undefined> = []
    listener!({ url }, (r) => void answers.push(r.cancel))
    if (answers.length !== 1) throw new Error('the request was left unanswered, or answered twice')
    return answers[0] === true
  }
  return { ses, ask, filter: () => filter }
}

describe('guardRemoteFrames', () => {
  it('asks only about main frames, of http and https', () => {
    const s = fakeSession()
    guardRemoteFrames(s.ses, () => [])
    expect(s.filter()).toEqual({ urls: ['http://*/*', 'https://*/*'], types: ['mainFrame'] })
  })
  it('lets a forward’s own address and any other site through, and cancels a port of this computer', () => {
    const s = fakeSession()
    let locals = [40001]
    guardRemoteFrames(s.ses, () => locals)
    expect(s.ask('http://localhost:40001/x')).toBe(false)
    expect(s.ask('https://accounts.example.com/login')).toBe(false)
    expect(s.ask('http://localhost:5173/')).toBe(true)
    expect(s.ask('http://127.0.0.2:40001/')).toBe(true)
    // Asked on every request: a forward that moved takes its old number out of what may load
    locals = [40002]
    expect(s.ask('http://localhost:40001/x')).toBe(true)
    expect(s.ask('http://localhost:40002/x')).toBe(false)
  })
})
