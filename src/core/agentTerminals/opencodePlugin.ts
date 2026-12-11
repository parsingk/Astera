/**
 * The OpenCode plugin source written to <profile>/agent-terminals/opencode/plugins/astera-status.js, the one config
 * folder all of a profile's OpenCode terminal sessions share. Nothing in it is per file: each OpenCode process reads
 * its own ASTERA_AGENT_STATUS_OUT from its environment and writes only there.
 * Plain ES module JavaScript: OpenCode loads it as-is. It reports the root session's state as
 * { at, state, prompt, sessionId } to the path in ASTERA_AGENT_STATUS_OUT, atomically and only on a change.
 * Event names and payload shapes are those of OpenCode 1.19.6.
 */
export const OPENCODE_STATUS_PLUGIN = `import { writeFileSync, renameSync, unlinkSync } from 'node:fs'

export const AsteraStatus = async () => {
  const out = process.env.ASTERA_AGENT_STATUS_OUT
  if (!out) return {}
  const tmp = out + '.' + process.pid + '.tmp'
  const children = new Set()
  const pending = new Map()
  let root = null
  let rootState = 'unknown'
  let last = ''

  // Windows refuses a rename over a file another process holds open, as the Astera Host does for the moment it reads
  // it: a few tries, a short wait apart, and only for that refusal. Waited out here, so the writes keep their order.
  const BUSY = ['EPERM', 'EACCES', 'EBUSY']
  const pause = (ms) => {
    try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) } catch { const end = Date.now() + ms; while (Date.now() < end) {} }
  }
  const renameRetrying = (from, to) => {
    for (let attempt = 1; ; attempt++) {
      try { renameSync(from, to); return } catch (e) {
        if (attempt >= 5 || !BUSY.includes(e && e.code)) throw e
        pause(10 + attempt * 5)
      }
    }
  }

  const flush = () => {
    try {
      let state = rootState
      let prompt = null
      if (pending.size > 0) {
        state = 'waiting'
        for (const kind of pending.values()) prompt = kind
      }
      const key = state + '|' + prompt + '|' + root
      if (key === last) return
      try {
        writeFileSync(tmp, JSON.stringify({ at: Date.now(), state, prompt, sessionId: root }))
        renameRetrying(tmp, out)
        last = key
      } catch {
        try { unlinkSync(tmp) } catch {}
      }
    } catch {}
  }

  // A status from a session not known as a child becomes the root, so a switch to another session in the TUI is followed.
  const fromRoot = (id) => {
    if (typeof id !== 'string' || children.has(id)) return false
    if (root !== id) { root = id; rootState = 'unknown' }
    return true
  }
  const ask = (kind, p) => {
    if (!p || typeof p.id !== 'string') return
    pending.delete(p.id)
    pending.set(p.id, kind)
  }
  const answer = (p) => {
    if (!p) return
    pending.delete(p.requestID)
    if (pending.size === 0 && rootState === 'unknown') rootState = 'working'
  }

  return {
    event: async ({ event }) => {
      try {
        const p = event && event.properties
        switch (event && event.type) {
          case 'session.created': {
            const info = p && p.info
            if (!info || typeof info.id !== 'string') break
            if (info.parentID) children.add(info.id)
            else if (root !== info.id) { root = info.id; rootState = 'unknown' }
            break
          }
          case 'session.status': {
            const t = p && p.status && p.status.type
            if (fromRoot(p && p.sessionID)) {
              if (t === 'busy' || t === 'retry') rootState = 'working'
              else if (t === 'idle') rootState = 'waiting'
            }
            break
          }
          case 'session.idle':
          case 'session.error':
            if (fromRoot(p && p.sessionID)) rootState = 'waiting'
            break
          case 'permission.asked': ask('permission', p); break
          case 'question.asked': ask('question', p); break
          case 'permission.replied':
          case 'question.replied':
          case 'question.rejected': answer(p); break
        }
      } catch {}
      flush()
    },
  }
}
`
