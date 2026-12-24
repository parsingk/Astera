// The rule main itself holds a remote preview guest to (remote preview design A4, final review 1): whatever started
// the load, its main frame never shows a port of this computer under the Runtime's name.
import { describe, expect, it } from 'vitest'
import { guardRemoteFrames, type FrameSession } from './remoteFrames'

function fakeSession() {
  let filter: { urls: string[]; types?: string[] } | null = null
  type Answer = { cancel?: boolean; redirectURL?: string }
  type Listener = (d: { url: string }, cb: (r: Answer) => void) => void
  let listener: Listener | null = null
  const ses: FrameSession = {
    webRequest: {
      onBeforeRequest: (f, l) => {
        filter = f
        listener = l
      }
    }
  }
  const answer = (url: string): Answer => {
    const answers: Answer[] = []
    listener!({ url }, (r) => void answers.push(r))
    if (answers.length !== 1) throw new Error('the request was left unanswered, or answered twice')
    return answers[0]
  }
  const ask = (url: string): boolean => answer(url).cancel === true
  return { ses, ask, answer, filter: () => filter }
}

describe('guardRemoteFrames', () => {
  it('asks only about main frames, of http and https', () => {
    const s = fakeSession()
    guardRemoteFrames(s.ses, () => [], () => null)
    expect(s.filter()).toEqual({ urls: ['http://*/*', 'https://*/*'], types: ['mainFrame'] })
  })
  it('lets a forward’s own address and any other site through, and cancels a port of this computer', () => {
    const s = fakeSession()
    let locals = [40001]
    guardRemoteFrames(s.ses, () => locals, () => null)
    expect(s.ask('http://localhost:40001/x')).toBe(false)
    expect(s.ask('https://accounts.example.com/login')).toBe(false)
    expect(s.ask('http://localhost:5173/')).toBe(true)
    expect(s.ask('http://127.0.0.2:40001/')).toBe(true)
    // Asked on every request: a forward that moved takes its old number out of what may load
    locals = [40002]
    expect(s.ask('http://localhost:40001/x')).toBe(true)
    expect(s.ask('http://localhost:40002/x')).toBe(false)
  })
  // Measured on the real app: Back to a number the forward had before it moved was cancelled, and the tab stayed
  // where it was however often Back was pressed. The request is sent on to the same address on the number that
  // forward has now, so the history entry becomes that page and Back goes on behind it
  it('sends a load of a number a forward no longer has on to the number it has now', () => {
    const s = fakeSession()
    guardRemoteFrames(s.ses, () => [40001], (port) => (port === 5173 ? 40001 : null))
    expect(s.answer('http://localhost:5173/a?step=2')).toEqual({ redirectURL: 'http://localhost:40001/a?step=2' })
    // Allowed as it is: not moved
    expect(s.answer('http://localhost:40001/a')).toEqual({ cancel: false })
    // No forward had it: this computer's own
    expect(s.answer('http://localhost:3000/')).toEqual({ cancel: true })
    expect(s.answer('http://127.0.0.2:5173/')).toEqual({ cancel: true })
  })
})
