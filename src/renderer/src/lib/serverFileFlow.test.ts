// Remote workspace polish design, M15: the server file flow (open, read, save, conflict, poll, lock, wait, flush),
// tested by what it does with a fake source, a fake dialog and a flush spy. Each earlier fix (C1, I1, I2, I3, the
// refused wait, the stale read) has its behaviour test here.
import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createServerFileFlow, type FlowDeps } from './serverFileFlow'
import type { ServerAnswer, ServerFailure, ServerRead, ServerSource } from './serverSource'
import type { ServerLink } from './serverLinks'
import { serverFileTabOf } from './serverFile'
import type { RemoteRoot } from './workspaceRoot'
import type { ConflictChoice } from '../components/ServerConflictDialog'

const root: RemoteRoot = { kind: 'remote', runtimeId: 'rt', runtimeName: 'build-box', projectId: 'p1', projectName: 'repo', path: '/srv/repo' }
const read = (o: Partial<ServerRead> = {}): ServerAnswer<ServerRead> => ({
  ok: true,
  value: { revision: 'r1', size: 1, mtime: 'm', binary: false, utf8: true, truncated: false, content: 'one', ...o }
})
const fail = (status: number, code: string, o: Partial<ServerFailure> = {}): { ok: false; failure: ServerFailure } => ({
  ok: false,
  failure: { status, code, message: code.toLowerCase(), offline: false, ...o }
})
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

type Op = 'read' | 'write'
type Sent = { op: Op; rel: string; text?: string; o?: unknown }

/** A source whose answers are scripted per op, in order; `hold` gives an answer that lands when the test says. */
function fake() {
  const sent: Sent[] = []
  const queue: Record<Op, Array<() => Promise<unknown>>> = { read: [], write: [] }
  const next = <T,>(op: Op): Promise<T> => {
    const f = queue[op].shift()
    if (!f) throw new Error(`no answer scripted for ${op}`)
    return f() as Promise<T>
  }
  const never = <T,>(): Promise<T> => new Promise<T>(() => {})
  const source = (r: RemoteRoot): ServerSource => ({
    root: r,
    list: never,
    find: never,
    search: never,
    changes: never,
    diff: never,
    image: never,
    mkdir: never,
    rename: never,
    rm: never,
    history: never,
    restore: never,
    watch: never,
    gitStatus: never,
    gitDiff: never,
    gitAmendInfo: never,
    gitStage: never,
    gitUnstage: never,
    gitDiscard: never,
    gitCommit: never,
    gitFetch: never,
    gitPull: never,
    gitPush: never,
    read: (rel) => {
      sent.push({ op: 'read', rel })
      return next('read')
    },
    write: (rel, text, o) => {
      sent.push({ op: 'write', rel, text, o })
      return next('write')
    }
  })
  return {
    sent,
    source,
    reply: (op: Op, a: unknown): void => void queue[op].push(async () => a),
    hold: (op: Op): ((a: unknown) => void) => {
      let resolve: (a: unknown) => void = () => {}
      const p = new Promise((r) => (resolve = r))
      queue[op].push(() => p)
      return (a) => resolve(a)
    }
  }
}

function setup(o: { permission?: 'read-only' | 'full-control'; choices?: ConflictChoice[]; confirm?: boolean } = {}) {
  const src = fake()
  const links: Record<string, ServerLink> = {}
  const choices = [...(o.choices ?? [])]
  const asked: string[] = []
  const toasts: string[] = []
  /** What is said of a lost save, for as long as it is on screen. */
  const lostSaid: string[] = []
  const flush = vi.fn()
  const confirmClose = vi.fn(async () => o.confirm ?? true)
  const deps: FlowDeps = {
    source: src.source,
    permissionOf: () => ('permission' in o ? o.permission : 'full-control'),
    platformOf: () => 'linux',
    linkOf: (id) => links[id] ?? { down: false, lastReadAt: null, hostOff: false, disconnected: false },
    askConflict: async (name) => {
      asked.push(name)
      return choices.shift() ?? 'cancel'
    },
    confirmClose,
    toastError: (m) => void toasts.push(m),
    toastLost: (m) => {
      lostSaid.push(m)
      return () => void lostSaid.splice(lostSaid.indexOf(m), 1)
    },
    flush,
    describe: (f) => f.message || f.code,
    t: (k, p) => `${k}${p ? JSON.stringify(p) : ''}`,
    onSaved: vi.fn(),
    onReloaded: vi.fn()
  }
  const flow = createServerFileFlow(deps)
  const buf = (id: string) => flow.getState().buffers[id]
  return { src, links, asked, toasts, lostSaid, flush, confirmClose, deps, flow, buf }
}

/** A tab opened and read: its id. */
async function opened(s: ReturnType<typeof setup>, answer: unknown = read()): Promise<string> {
  s.src.reply('read', answer)
  const { tab } = s.flow.open(root, 'src/a.ts')
  await settle()
  return tab.id
}

describe('server file flow', () => {
  it('opening reads once and shows the text; opening again only brings it forward', async () => {
    const s = setup()
    const heard = vi.fn()
    s.flow.subscribe(heard)
    s.src.reply('read', read({ content: 'a\r\nb' }))
    const first = s.flow.open(root, 'src/a.ts')
    expect(first.existed).toBe(false)
    expect(s.flow.getState().tabs.map((t) => t.id)).toEqual([first.tab.id])
    await settle()
    expect(s.buf(first.tab.id)).toMatchObject({ content: 'a\nb', revision: 'r1', lock: null, loading: false })
    const again = s.flow.open(root, 'src/a.ts')
    expect(again.existed).toBe(true)
    expect(s.src.sent.filter((x) => x.op === 'read')).toHaveLength(1)
    expect(heard).toHaveBeenCalled()
  })

  it('typed text not yet handed over is flushed before a reload or a lock replaces the buffer', async () => {
    const s = setup()
    const id = await opened(s)
    // The editor hands its pending text over only when flushed
    s.flush.mockImplementation(() => s.flow.setContent(id, 'typed'))
    s.src.reply('read', read({ revision: 'r2', content: 'server' }))
    await s.flow.checkActive(id)
    expect(s.buf(id)).toMatchObject({ content: 'typed', changedOnServer: true, revision: 'r1' })
    s.flush.mockImplementation(() => s.flow.setContent(id, 'typed more'))
    s.links.rt = { down: true, lastReadAt: 1, hostOff: false, disconnected: false }
    s.flow.onLinks()
    expect(s.buf(id)).toMatchObject({ content: 'typed more', lock: 'offline' })
    expect(s.flush).toHaveBeenCalledTimes(2)
  })

  it('a second save while one is on its way goes out once after, against the revision the first brought', async () => {
    const s = setup()
    const id = await opened(s)
    s.flow.setContent(id, 'a')
    const land = s.src.hold('write')
    const first = s.flow.save(id)
    s.flow.setContent(id, 'ab')
    expect(await s.flow.save(id)).toBe(false)
    s.src.reply('write', { ok: true, value: { revision: 'r3', size: 2 } })
    land({ ok: true, value: { revision: 'r2', size: 1 } })
    expect(await first).toBe(true)
    expect(s.src.sent.filter((x) => x.op === 'write').map((x) => [x.text, x.o])).toEqual([
      ['a', { expect: 'r1' }],
      ['ab', { expect: 'r2' }]
    ])
    expect(s.asked).toEqual([])
    expect(s.buf(id)).toMatchObject({ savedContent: 'ab', revision: 'r3' })
    expect(s.deps.onSaved).toHaveBeenCalledTimes(2)
  })

  it('a clean tab reloaded with a binary or large file takes the new lock', async () => {
    const s = setup()
    const id = await opened(s)
    s.src.reply('read', read({ revision: 'r2', binary: true, content: undefined }))
    await s.flow.checkActive(id)
    expect(s.buf(id).lock).toBe('binary')
    expect(s.deps.onReloaded).toHaveBeenCalledTimes(1)
    const s2 = setup()
    const id2 = await opened(s2)
    s2.src.reply('read', read({ revision: 'r2', truncated: true, content: 'x' }))
    await s2.flow.checkActive(id2)
    expect(s2.buf(id2).lock).toBe('large')
  })

  it('a file deleted on the server marks the tab, and its save asks the conflict and creates it on overwrite', async () => {
    const s = setup({ choices: ['overwrite'] })
    const id = await opened(s)
    s.src.reply('read', fail(404, 'FILE_NOT_FOUND'))
    await s.flow.checkActive(id)
    expect(s.buf(id).changedOnServer).toBe(true)
    s.flow.setContent(id, 'mine')
    s.src.reply('write', fail(404, 'FILE_NOT_FOUND'))
    s.src.reply('write', { ok: true, value: { revision: 'r9', size: 4 } })
    expect(await s.flow.save(id)).toBe(true)
    expect(s.asked).toEqual(['a.ts'])
    expect(s.src.sent.filter((x) => x.op === 'write').map((x) => x.o)).toEqual([{ expect: 'r1' }, { create: true }])
    expect(s.buf(id)).toMatchObject({ revision: 'r9', savedContent: 'mine', changedOnServer: false })
  })

  it('a refused restored tab stops waiting and is not read again on later answers', async () => {
    const s = setup()
    // a restored tab: placed waiting, read once
    const restored = serverFileTabOf(root, 'src/b.ts', 'linux', false)
    s.src.reply('read', fail(403, 'OUTSIDE_ROOT', { message: 'outside the project' }))
    s.flow.restore([restored])
    expect(s.buf(restored.id).lock).toBe('waiting')
    await settle()
    expect(s.buf(restored.id)).toMatchObject({ lock: null, loading: false, error: 'outside the project' })
    const reads = s.src.sent.filter((x) => x.op === 'read').length
    s.flow.onLinks()
    s.flow.readWaiting()
    await settle()
    expect(s.src.sent.filter((x) => x.op === 'read')).toHaveLength(reads)
  })

  it('a restored tab waits while its Runtime is down and is read when its link answers', async () => {
    const s = setup()
    const restored = serverFileTabOf(root, 'src/b.ts', 'linux', false)
    s.src.reply('read', fail(503, 'RUNTIME_OFFLINE', { offline: true }))
    s.flow.restore([restored])
    await settle()
    expect(s.buf(restored.id).lock).toBe('waiting')
    s.src.reply('read', read({ content: 'back' }))
    s.flow.onLinks()
    await settle()
    expect(s.buf(restored.id)).toMatchObject({ lock: null, content: 'back' })
  })

  it('a read that lands after a save started is dropped', async () => {
    const s = setup()
    const id = await opened(s)
    const late = s.src.hold('read')
    const check = s.flow.checkActive(id)
    s.flow.setContent(id, 'mine')
    const landWrite = s.src.hold('write')
    const save = s.flow.save(id)
    late(read({ revision: 'r0', content: 'older' }))
    await check
    // the read was sent before the save: it neither marks the tab nor reloads it
    expect(s.buf(id)).toMatchObject({ content: 'mine', revision: 'r1', changedOnServer: false })
    landWrite({ ok: true, value: { revision: 'r2', size: 4 } })
    expect(await save).toBe(true)
    expect(s.buf(id)).toMatchObject({ content: 'mine', savedContent: 'mine', revision: 'r2', changedOnServer: false })
  })

  it('close asks only for unsaved text and drops the buffer', async () => {
    const s = setup({ confirm: false })
    const id = await opened(s)
    expect(await s.flow.close(id)).toBe(true)
    expect(s.confirmClose).not.toHaveBeenCalled()
    expect(s.flow.getState().tabs).toEqual([])
    expect(s.buf(id)).toBeUndefined()
    const id2 = await opened(s)
    s.flow.setContent(id2, 'unsaved')
    expect(await s.flow.close(id2)).toBe(false)
    expect(s.confirmClose).toHaveBeenCalledWith('a.ts')
    expect(s.buf(id2)).toBeDefined()
    expect(await s.flow.close(id2, { confirmed: true })).toBe(true)
    expect(s.buf(id2)).toBeUndefined()
  })

  it('a save that fails says why and keeps the text unsaved', async () => {
    const s = setup()
    const id = await opened(s)
    s.flow.setContent(id, 'mine')
    s.src.reply('write', fail(403, 'RUNTIME_PERMISSION_DENIED', { message: 'read-only pairing' }))
    expect(await s.flow.save(id)).toBe(false)
    expect(s.toasts).toEqual(['files.save.failed{"detail":"read-only pairing"}'])
    expect(s.buf(id)).toMatchObject({ content: 'mine', savedContent: 'one' })
  })

  // Remote verification (A7): only the answer to the save was lost. The file on the server is then the person's own text,
  // and they were asked whether to keep it or the server's
  describe('a save whose answer was lost', () => {
    const lost = fail(409, 'RUNTIME_OUTCOME_UNKNOWN')
    const lose = async (s: ReturnType<typeof setup>, text = 'mine') => {
      const id = await opened(s)
      s.flow.setContent(id, text)
      s.src.reply('write', lost)
      // The link still looks up, as the lost answer says nothing of it: the file is looked at once, and is out of reach
      s.src.reply('read', fail(503, 'RUNTIME_OFFLINE', { offline: true }))
      expect(await s.flow.save(id)).toBe(false)
      await settle()
      expect(s.buf(id)).toMatchObject({ content: text, savedContent: 'one', revision: 'r1' })
      return id
    }
    const down: ServerLink = { down: true, lastReadAt: null, hostOff: false, disconnected: false }
    const up: ServerLink = { ...down, down: false }
    // The person's words for it (12-27): a file's tab has nothing to refresh, and the app looks by itself
    it('is said in words of its own, not as a save that failed, for as long as nobody knows', async () => {
      const s = setup()
      const id = await lose(s)
      expect(s.toasts).toEqual([])
      expect(s.lostSaid).toEqual(['workspace.server.save.lost'])
      s.src.reply('read', read({ revision: 'r2', content: 'mine' }))
      await s.flow.checkActive(id)
      expect(s.lostSaid).toEqual([])
    })
    it('is said once for a tab, however often its save is lost', async () => {
      const s = setup()
      const id = await lose(s)
      s.src.reply('write', lost)
      s.src.reply('read', fail(503, 'RUNTIME_OFFLINE', { offline: true }))
      expect(await s.flow.save(id)).toBe(false)
      await settle()
      expect(s.lostSaid).toEqual(['workspace.server.save.lost'])
    })
    it('with the link up all the while the file is looked at at once', async () => {
      const s = setup()
      const id = await opened(s)
      s.flow.setContent(id, 'mine')
      s.src.reply('write', lost)
      s.src.reply('read', read({ revision: 'r2', content: 'mine' }))
      await s.flow.save(id)
      await settle()
      expect(s.buf(id)).toMatchObject({ content: 'mine', savedContent: 'mine', revision: 'r2' })
      expect(s.lostSaid).toEqual([])
    })
    it('is looked for as soon as the link is back, whichever tab is open', async () => {
      const s = setup()
      const id = await lose(s)
      s.links.rt = down
      s.flow.onLinks()
      expect(s.buf(id).lock).toBe('offline')
      s.src.reply('read', read({ revision: 'r2', content: 'mine' }))
      s.links.rt = up
      s.flow.onLinks()
      await settle()
      expect(s.buf(id)).toMatchObject({ content: 'mine', savedContent: 'mine', revision: 'r2', lock: null })
      expect(s.lostSaid).toEqual([])
      // Found: another link moving reads nothing more
      const reads = s.src.sent.filter((x) => x.op === 'read').length
      s.flow.onLinks()
      expect(s.src.sent.filter((x) => x.op === 'read')).toHaveLength(reads)
    })
    // CI's A7: the save never got there, the app had looked, and it still said that it was going to
    it('one that was never made stays unsaved, and that is what is said once it was looked for', async () => {
      const s = setup()
      const id = await lose(s)
      s.links.rt = down
      s.flow.onLinks()
      s.src.reply('read', read())
      s.links.rt = up
      s.flow.onLinks()
      await settle()
      expect(s.buf(id)).toMatchObject({ content: 'mine', savedContent: 'one', revision: 'r1', lock: null })
      expect(s.lostSaid).toEqual(['a.ts: explorer.tab.unsaved'])
      // Said once: the poll that reads the same again says nothing more
      s.src.reply('read', read())
      await s.flow.checkActive(id)
      expect(s.lostSaid).toEqual(['a.ts: explorer.tab.unsaved'])
      // Saved after all: nothing is left to say
      s.src.reply('write', { ok: true, value: { revision: 'r2', size: 4 } })
      expect(await s.flow.save(id)).toBe(true)
      expect(s.lostSaid).toEqual([])
    })
    it('found late, after it was said not to be there: it is saved, and nothing is left to say', async () => {
      const s = setup()
      const id = await lose(s)
      s.src.reply('read', read())
      await s.flow.checkActive(id)
      expect(s.lostSaid).toEqual(['a.ts: explorer.tab.unsaved'])
      s.src.reply('read', read({ revision: 'r2', content: 'mine' }))
      await s.flow.checkActive(id)
      expect(s.buf(id)).toMatchObject({ savedContent: 'mine', revision: 'r2' })
      expect(s.lostSaid).toEqual([])
    })
    it.each([
      ['somebody else’s text is there', read({ revision: 'r2', content: 'theirs' }), 'a.ts: explorer.tab.unsaved'],
      ['the file is gone', fail(404, 'FILE_NOT_FOUND'), 'a.ts: explorer.tab.unsaved'],
      ['the remote does not say', fail(500, 'FILE_FAILED'), 'workspace.server.save.lost'],
      ['only the start of the changed file is shown', read({ revision: 'r2', content: 'mi', truncated: true }), 'workspace.server.save.lost']
    ])('looked for, and %s', async (_what, answer, said) => {
      const s = setup()
      const id = await lose(s)
      s.src.reply('read', answer)
      await s.flow.checkActive(id)
      expect(s.lostSaid).toEqual([said])
      expect(s.buf(id)).toMatchObject({ content: 'mine', savedContent: 'one' })
    })
    it('is said no more once its tab is closed, and goes on being said under a new name', async () => {
      const s = setup()
      const id = await lose(s)
      const moved = s.flow.retarget(root, 'src/a.ts', 'src/b.ts').get(id) as string
      expect(s.lostSaid).toEqual(['workspace.server.save.lost'])
      expect(await s.flow.close(moved, { confirmed: true })).toBe(true)
      expect(s.lostSaid).toEqual([])
    })
    it('is saved once the file is read again and holds that text', async () => {
      const s = setup()
      const id = await lose(s)
      s.src.reply('read', read({ revision: 'r2', content: 'mine' }))
      await s.flow.checkActive(id)
      expect(s.buf(id)).toMatchObject({ content: 'mine', savedContent: 'mine', revision: 'r2', changedOnServer: false })
    })
    it('saved again before that: no question, and what was typed since goes over it', async () => {
      const s = setup()
      const id = await lose(s)
      s.flow.setContent(id, 'mine and more')
      s.src.reply('write', fail(409, 'REVISION_CONFLICT', { current: 'r2' }))
      s.src.reply('read', read({ revision: 'r2', content: 'mine' }))
      s.src.reply('write', { ok: true, value: { revision: 'r3', size: 13 } })
      expect(await s.flow.save(id)).toBe(true)
      expect(s.src.sent.filter((x) => x.op === 'write').map((x) => [x.text, x.o])).toEqual([
        ['mine', { expect: 'r1' }],
        ['mine and more', { expect: 'r1' }],
        ['mine and more', { expect: 'r2' }]
      ])
      expect(s.buf(id)).toMatchObject({ savedContent: 'mine and more', revision: 'r3' })
    })
    // Final review: the save pressed while the file was read for it went out with the old revision, met a conflict of its
    // own and asked after all
    it('a save pressed while the file is looked at sends nothing of its own, and is in the one that follows', async () => {
      const s = setup()
      const id = await lose(s)
      s.src.reply('write', fail(409, 'REVISION_CONFLICT', { current: 'r2' }))
      const land = s.src.hold('read')
      const first = s.flow.save(id)
      await settle()
      s.flow.setContent(id, 'mine and more')
      expect(await s.flow.save(id)).toBe(false)
      expect(s.src.sent.filter((x) => x.op === 'write')).toHaveLength(2)
      s.src.reply('write', { ok: true, value: { revision: 'r3', size: 13 } })
      land(read({ revision: 'r2', content: 'mine' }))
      expect(await first).toBe(true)
      expect(s.asked).toEqual([])
      expect(s.buf(id)).toMatchObject({ savedContent: 'mine and more', revision: 'r3' })
    })
    it('someone else’s text there is a change on the server as before, and is asked about', async () => {
      const s = setup()
      const id = await lose(s)
      const asked: string[] = []
      s.deps.askConflict = async (name) => (asked.push(name), 'cancel')
      s.src.reply('write', fail(409, 'REVISION_CONFLICT', { current: 'r2' }))
      s.src.reply('read', read({ revision: 'r2', content: 'theirs' }))
      expect(await s.flow.save(id)).toBe(false)
      expect(asked).toEqual(['a.ts'])
      expect(s.buf(id)).toMatchObject({ content: 'mine', savedContent: 'one' })
      expect(s.lostSaid).toEqual(['a.ts: explorer.tab.unsaved'])
    })
  })

  // Deferred ruling, now fixed: a second Ctrl+S while the conflict choice was open wrote again, met the conflict again
  // and replaced the choice the first save was waiting on, which then never ended
  it('a second save while the conflict choice is open sends nothing, and the one choice decides', async () => {
    const s = setup()
    const id = await opened(s)
    const asked: string[] = []
    let answer: (c: ConflictChoice) => void = () => {}
    s.deps.askConflict = (name) => {
      asked.push(name)
      return new Promise((r) => (answer = r))
    }
    s.flow.setContent(id, 'mine')
    s.src.reply('write', fail(409, 'REVISION_CONFLICT', { current: 'r2' }))
    const first = s.flow.save(id)
    await settle()
    expect(asked).toEqual(['a.ts'])
    expect(await s.flow.save(id)).toBe(false)
    expect(s.src.sent.filter((x) => x.op === 'write')).toHaveLength(1)
    expect(asked).toEqual(['a.ts'])
    s.src.reply('write', { ok: true, value: { revision: 'r3', size: 4 } })
    answer('overwrite')
    expect(await first).toBe(true)
    expect(s.buf(id)).toMatchObject({ revision: 'r3', savedContent: 'mine' })
  })

  it('two tabs meeting a conflict at once are asked one after the other', async () => {
    const s = setup()
    const a = await opened(s)
    s.src.reply('read', read())
    const b = s.flow.open(root, 'src/b.ts').tab.id
    await settle()
    const asked: string[] = []
    const answers: Array<(c: ConflictChoice) => void> = []
    s.deps.askConflict = (name) => {
      asked.push(name)
      return new Promise((r) => answers.push(r))
    }
    s.flow.setContent(a, 'mine a')
    s.flow.setContent(b, 'mine b')
    s.src.reply('write', fail(409, 'REVISION_CONFLICT', { current: 'r2' }))
    s.src.reply('write', fail(409, 'REVISION_CONFLICT', { current: 'r2' }))
    const pa = s.flow.save(a)
    const pb = s.flow.save(b)
    await settle()
    expect(asked).toEqual(['a.ts'])
    answers[0]('cancel')
    await settle()
    expect(asked).toEqual(['a.ts', 'b.ts'])
    answers[1]('cancel')
    expect(await pa).toBe(false)
    expect(await pb).toBe(false)
  })

  // Final review m6: the second tab's question waited behind the first and then opened for a tab already closed
  it('a queued conflict choice for a tab closed meanwhile is never shown', async () => {
    const s = setup()
    const a = await opened(s)
    s.src.reply('read', read())
    const b = s.flow.open(root, 'src/b.ts').tab.id
    await settle()
    const asked: string[] = []
    const answers: Array<(c: ConflictChoice) => void> = []
    s.deps.askConflict = (name) => {
      asked.push(name)
      return new Promise((r) => answers.push(r))
    }
    s.flow.setContent(a, 'mine a')
    s.flow.setContent(b, 'mine b')
    s.src.reply('write', fail(409, 'REVISION_CONFLICT', { current: 'r2' }))
    s.src.reply('write', fail(409, 'REVISION_CONFLICT', { current: 'r2' }))
    const pa = s.flow.save(a)
    const pb = s.flow.save(b)
    await settle()
    expect(await s.flow.close(b, { confirmed: true })).toBe(true)
    answers[0]('cancel')
    expect(await pa).toBe(false)
    expect(await pb).toBe(false)
    expect(asked).toEqual(['a.ts'])
  })

  it('closing a tab or its project forgets its save count', () => {
    const src = readFileSync(join(__dirname, 'serverFileFlow.ts'), 'utf8')
    expect(src.match(/writes\.delete\(id\)/g)).toHaveLength(2)
  })

  it('reload after a conflict takes the server text', async () => {
    const s = setup({ choices: ['reload'] })
    const id = await opened(s)
    s.flow.setContent(id, 'mine')
    s.src.reply('write', fail(409, 'REVISION_CONFLICT', { current: 'r2' }))
    s.src.reply('read', read({ revision: 'r2', content: 'theirs' }))
    expect(await s.flow.save(id)).toBe(true)
    expect(s.buf(id)).toMatchObject({ content: 'theirs', revision: 'r2' })
    expect(s.deps.onReloaded).toHaveBeenCalledTimes(1)
  })

  const full = [{ runtimeId: 'rt', permission: 'full-control' as const }]
  const reads = (s: ReturnType<typeof setup>): number => s.src.sent.filter((x) => x.op === 'read').length

  it("a list without the tab's Runtime makes the tab gone; the same Runtime back lifts it and reads a clean tab again", async () => {
    const s = setup()
    const id = await opened(s)
    s.flow.takePaired([])
    expect(s.buf(id).lock).toBe('gone')
    s.src.reply('read', read({ revision: 'r2', content: 'again' }))
    s.flow.takePaired(full)
    await settle()
    expect(s.buf(id)).toMatchObject({ lock: null, content: 'again', revision: 'r2' })
  })

  it("a Runtime paired again under another name: its tabs are called by that name, and a list with the same name changes nothing", async () => {
    const s = setup()
    const id = await opened(s)
    const before = s.flow.getState().tabs
    const was = before[0].runtimeName
    s.flow.takePaired([{ runtimeId: 'rt', permission: 'full-control', name: was }])
    expect(s.flow.getState().tabs).toBe(before)
    s.flow.takePaired([{ runtimeId: 'rt', permission: 'full-control', name: 'box two' }])
    expect(s.flow.getState().tabs.find((t) => t.id === id)?.runtimeName).toBe('box two')
    // A list that names no one (an older caller) and a list without the Runtime leave the name
    s.flow.takePaired(full)
    s.flow.takePaired([])
    expect(s.flow.getState().tabs.find((t) => t.id === id)?.runtimeName).toBe('box two')
  })

  it('a dirty tab regained keeps its text and is not read over', async () => {
    const s = setup()
    const id = await opened(s)
    s.flow.setContent(id, 'typed')
    s.flow.takePaired([])
    const before = reads(s)
    s.flow.takePaired(full)
    await settle()
    expect(s.buf(id)).toMatchObject({ lock: null, content: 'typed', savedContent: 'one' })
    expect(reads(s)).toBe(before)
  })

  it('a full-control pairing unlocks a tab opened before the list was read', async () => {
    const s = setup({ permission: undefined })
    const id = await opened(s)
    expect(s.buf(id).lock).toBe('pairing')
    s.flow.takePaired(full)
    expect(s.buf(id).lock).toBeNull()
    s.flow.takePaired([{ runtimeId: 'rt', permission: 'read-only' }])
    expect(s.buf(id).lock).toBe('pairing')
  })

  it('a tab opened offline waits and is read when its link answers', async () => {
    const s = setup()
    s.links.rt = { down: true, lastReadAt: 1, hostOff: false, disconnected: false }
    const id = await opened(s, fail(503, 'RUNTIME_OFFLINE', { offline: true }))
    expect(s.buf(id)).toMatchObject({ lock: 'waiting', error: null })
    s.links.rt = { down: false, lastReadAt: 2, hostOff: false, disconnected: false }
    s.src.reply('read', read({ content: 'back' }))
    s.flow.onLinks()
    await settle()
    expect(s.buf(id)).toMatchObject({ lock: null, content: 'back' })
  })

  it('an overwrite that meets FILE_EXISTS reads once: with a revision it writes over it, without one it says it could not', async () => {
    const s = setup({ choices: ['overwrite'] })
    const id = await opened(s)
    s.flow.setContent(id, 'mine')
    s.src.reply('write', fail(404, 'FILE_NOT_FOUND'))
    s.src.reply('write', fail(409, 'FILE_EXISTS'))
    s.src.reply('read', read({ revision: 'r9', content: 'theirs' }))
    s.src.reply('write', { ok: true, value: { revision: 'r10', size: 4 } })
    expect(await s.flow.save(id)).toBe(true)
    expect(s.src.sent.filter((x) => x.op === 'write').map((x) => x.o)).toEqual([{ expect: 'r1' }, { create: true }, { expect: 'r9' }])
    expect(s.buf(id)).toMatchObject({ content: 'mine', savedContent: 'mine', revision: 'r10' })

    const s2 = setup({ choices: ['overwrite'] })
    const id2 = await opened(s2)
    s2.flow.setContent(id2, 'mine')
    s2.src.reply('write', fail(404, 'FILE_NOT_FOUND'))
    s2.src.reply('write', fail(409, 'FILE_EXISTS'))
    s2.src.reply('read', fail(400, 'NOT_A_FILE', { message: 'not a file' }))
    expect(await s2.flow.save(id2)).toBe(false)
    expect(s2.toasts).toEqual(['workspace.server.overwrite.unreadable{"detail":"not a file"}'])
    expect(s2.buf(id2)).toMatchObject({ content: 'mine', savedContent: 'one' })
  })

  // Server file operations design: a rename in the explorer moves the tabs at and under it, and a delete closes them
  it("retarget moves a tab at and under the path, keeps its buffer and dirty text, and leaves other projects' tabs", async () => {
    const s = setup()
    s.src.reply('read', read())
    const a = s.flow.open(root, 'src/a.ts').tab
    s.src.reply('read', read())
    const b = s.flow.open(root, 'src2/b.ts').tab
    const other: RemoteRoot = { ...root, projectId: 'p2' }
    s.src.reply('read', read())
    const c = s.flow.open(other, 'src/a.ts').tab
    await settle()
    s.flow.setContent(a.id, 'typed')
    const moved = s.flow.retarget(root, 'src', 'lib')
    expect([...moved.keys()]).toEqual([a.id])
    const id = moved.get(a.id)!
    expect(id).not.toBe(a.id)
    expect(s.flow.getState().tabs.map((x) => x.id)).toEqual([id, b.id, c.id])
    expect(s.flow.getState().tabs[0]).toMatchObject({ rel: 'lib/a.ts', serverPath: '/srv/repo/lib/a.ts', title: 'a.ts' })
    expect(s.buf(id)).toMatchObject({ content: 'typed', revision: 'r1' })
    expect(s.buf(a.id)).toBeUndefined()
    expect(s.flow.retarget(root, 'nothing', 'else').size).toBe(0)
  })

  it('tabsUnder lists the tabs at or under a path of one project', async () => {
    const s = setup()
    for (const rel of ['src/a.ts', 'src/deep/b.ts', 'src2/c.ts']) {
      s.src.reply('read', read())
      s.flow.open(root, rel)
    }
    s.src.reply('read', read())
    s.flow.open({ ...root, projectId: 'p2' }, 'src/a.ts')
    await settle()
    const rels = (ids: string[]): string[] => ids.map((id) => s.flow.getState().tabs.find((x) => x.id === id)!.rel)
    expect(rels(s.flow.tabsUnder(root, 'src'))).toEqual(['src/a.ts', 'src/deep/b.ts'])
    expect(rels(s.flow.tabsUnder(root, 'src2/c.ts'))).toEqual(['src2/c.ts'])
  })

  it('closing a project asks once for its unsaved tabs and closes only its tabs', async () => {
    const s = setup({ confirm: false })
    const other: RemoteRoot = { ...root, projectId: 'p2', projectName: 'other', path: '/srv/other' }
    s.src.reply('read', read())
    s.src.reply('read', read())
    s.src.reply('read', read())
    const a = s.flow.open(root, 'a.ts').tab.id
    const b = s.flow.open(root, 'b.ts').tab.id
    const c = s.flow.open(other, 'c.ts').tab.id
    await settle()
    s.flow.setContent(a, 'x')
    s.flow.setContent(b, 'y')
    expect(await s.flow.closeProject(root)).toBeNull()
    expect(s.confirmClose).toHaveBeenCalledTimes(1)
    expect(s.flow.getState().tabs.map((t) => t.id)).toEqual([a, b, c])
    s.confirmClose.mockResolvedValue(true)
    expect(await s.flow.closeProject(root)).toEqual({ closed: [a, b] })
    expect(s.confirmClose).toHaveBeenCalledTimes(2)
    expect(s.flow.getState().tabs.map((t) => t.id)).toEqual([c])
    expect(Object.keys(s.flow.getState().buffers)).toEqual([c])
    // nothing unsaved: no question
    expect(await s.flow.closeProject(other)).toEqual({ closed: [c] })
    expect(s.confirmClose).toHaveBeenCalledTimes(2)
  })
})
