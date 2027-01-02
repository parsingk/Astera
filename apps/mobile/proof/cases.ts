import { createElement, type ReactNode } from 'react'
import { AppState, Image, Platform } from 'react-native'
import { createMobileClient, diffRead, filesRead, outputRead, outputPiece, sessionModels, taskOutputs, taskResult, type ComputerView, type PairStep, type Talk, type TaskResult, type Wire } from '../../../packages/mobile-client/src'
import Link, { FilmView, type FilmPlayer, type FilmViewProps } from '../modules/astera-link'
import { openFilm, type OpenFilm } from '../src/film'
import { PIECE, type FilmState } from '../src/lib/film'
import { createSave, type SaveState } from '../src/lib/save'
import { createPlatform } from '../src/platform'
import { hold, notices } from './hold'

const HOST = '127.0.0.1'
/** Nothing here takes as long: a case that waits longer has failed. */
const LONGEST_MS = 20_000
/** But for another app to come up over this one, the first time on a simulator that was made for this. */
const COVERED_MS = 60_000

/** Where the computer's side is, and what this start of the app is for. */
export interface Start {
  port: number
  pin: string
  /** `again`: the app was stopped and started anew, and what it kept is all it has. `tour`: its screens, for a picture of each.
   *  `hold`: notices, and the app off the screen; `held`: started by the phone, with no screen. */
  part: 'first' | 'again' | 'tour' | 'hold' | 'held'
  /** Of the last two: where the computer is for the connection that is looked at. */
  over?: string
}
/** The app's own record of its next start, which is told nothing. */
export const NEXT = 'proof'

export async function prove({ part, ...at }: Start, show: (line: string) => void, put: (film: ReactNode) => void): Promise<void> {
  const platform = createPlatform()
  const to = (over: { port?: number; pin?: string } = {}): Promise<Wire> => platform.connect({ address: HOST, ...at, ...over })
  const hex = async (text: string): Promise<string> => [...(await platform.sha256(text))].map((b) => b.toString(16).padStart(2, '0')).join('')

  /** Reads a connection one line at a time. */
  const reader = (wire: Wire) => {
    const lines: string[] = []
    let ends = 0
    let look = (): void => {}
    wire.onEnd(() => (ends++, look()))
    wire.onLine((l) => (lines.push(l), look()))
    const when = <T>(what: string, read: () => T | undefined, ms = LONGEST_MS): Promise<T> =>
      new Promise((give, fail) => {
        const late = setTimeout(() => fail(new Error(`waited for ${what}: ${lines.length} lines, ${ends} ends`)), ms)
        look = () => {
          const v = read()
          if (v === undefined) return
          clearTimeout(late)
          look = () => {}
          give(v)
        }
        look()
      })
    return { lines, ends: () => ends, next: (ms?: number) => when('a line', () => lines.shift(), ms), when }
  }
  /** Asks the computer's side for one kind of connection. */
  const ask = async (want: object): Promise<{ wire: Wire } & ReturnType<typeof reader>> => {
    const wire = await to()
    const r = reader(wire)
    wire.send(JSON.stringify(want))
    return { wire, ...r }
  }
  const code = (p: Promise<unknown>): Promise<unknown> => p.then(() => 'connected', (e: { code?: string }) => e.code)
  const same = (is: unknown, want: unknown): void => {
    if (JSON.stringify(is) !== JSON.stringify(want)) throw new Error(`${JSON.stringify(is)}, not ${JSON.stringify(want)}`)
  }
  const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

  // Who this app reports to, and asks for what only a computer can do
  const desk = await ask({ want: 'desk' })
  const say = (line: string): void => {
    show(line)
    desk.wire.send(JSON.stringify({ do: 'say', text: line }))
  }
  const done = async (does: object, ms?: number): Promise<any> => {
    desk.wire.send(JSON.stringify(does))
    return JSON.parse(await desk.next(ms))
  }
  const held = async (name: string, run: () => Promise<string | void>): Promise<void> => {
    const from = Date.now()
    try {
      const more = await run()
      say(`OK ${name}${more ? `: ${more}` : ''} (${Date.now() - from} ms)`)
    } catch (e) {
      say(`FAILED ${name}: ${(e as Error)?.message ?? String(e)}`)
    }
  }

  const next = async (part: Start['part']): Promise<void> => {
    await platform.store.set(NEXT, JSON.stringify({ ...at, part }))
    desk.wire.send(JSON.stringify({ do: 'again' }))
  }
  const client = createMobileClient({ platform, version: '0.1.0', os: Platform.OS === 'ios' ? 'ios' : 'android' })
  const until = <T>(what: string, read: (c: ComputerView | undefined) => T | undefined | false | null, ms = LONGEST_MS): Promise<T> =>
    new Promise((give, fail) => {
      const now = (): string => JSON.stringify(client.computers().map((c) => [c.state, c.jobs.problem, c.sessions.problem]))
      const late = setTimeout(() => (off(), fail(new Error(`waited for ${what}: ${now()}`))), ms)
      const look = (): void => {
        const v = read(client.computers()[0])
        if (!v) return
        clearTimeout(late)
        off()
        give(v)
      }
      const off = client.on(look)
      look()
    })
  const live = (ms?: number): Promise<unknown> => until('live', (c) => c?.state.at === 'live', ms)

  if (part === 'hold') {
    await notices({ held, done, same })
    return hold({ ...at, part }, { held, done, same })
  }
  if (part === 'again') {
    await held('started anew, it knows its computer and signs in', async () => {
      await client.load()
      same(client.computers().length, 1)
      await live()
    })
    await held('a computer is removed, and nothing of it is kept', async () => {
      await client.remove(client.computers()[0].runtimeId)
      same([client.computers().length, JSON.parse((await platform.store.get('computers'))!).computers], [0, []])
    })
    if (await done({ do: 'shots' })) return next('tour')
    desk.wire.send(JSON.stringify({ do: 'end' }))
    return
  }

  await held('Object.hasOwn is there', async () => same([Object.hasOwn({ a: 1 }, 'a'), Object.hasOwn({}, 'toString')], [true, false]))
  await held('another key is refused before anything is sent', async () => {
    const before = await done({ do: 'count' })
    same(await code(to({ pin: 'A'.repeat(43) })), 'OTHER_COMPUTER')
    await pause(300)
    same(await done({ do: 'count' }), before)
  })
  await held('nobody at the port', async () => same(await code(to({ port: 1 })), 'UNREACHABLE'))
  await held('2,000 lines come in order', async () => {
    const c = await ask({ want: 'lines', n: 2000 })
    await c.when('2,000 lines', () => (c.lines.length === 2000 ? true : undefined))
    same(c.lines.findIndex((l, i) => l !== `{"i":${i}}`), -1)
    c.wire.close()
  })
  await held('the longest line, its letters cut between reads', async () => {
    const c = await ask({ want: 'long' })
    const line = await c.next()
    same(await hex(line), await c.next())
    c.wire.close()
    return `${line.length} letters`
  })
  await held('what is sent arrives in order, long lines too', async () => {
    const c = await ask({ want: 'echo' })
    const sent = [...Array.from({ length: 1000 }, (_, i) => `"${i}"`), `"${'가'.repeat(300_000)}"`, '"last"']
    for (const l of sent) c.wire.send(l)
    await c.when('its echo', () => (c.lines.length === sent.length ? true : undefined))
    same(c.lines.findIndex((l, i) => l !== sent[i]), -1)
    c.wire.close()
  })
  await held('an end is told once, after the lines before it', async () => {
    const c = await ask({ want: 'end' })
    await c.when('its end', () => (c.ends() ? true : undefined))
    await pause(300)
    same([c.lines, c.ends()], [['"bye"'], 1])
    c.wire.send('"to nobody"')
    c.wire.close()
    c.wire.close()
  })
  await held('half a line is not told, its end is', async () => {
    const c = await ask({ want: 'half' })
    await c.when('its end', () => (c.ends() ? true : undefined))
    same([c.lines, c.ends()], [['"whole"'], 1])
  })
  await held('a line longer than any of the protocol ends it', async () => {
    const c = await ask({ want: 'endless' })
    await c.when('its end', () => (c.ends() ? true : undefined))
    same([c.lines.length, c.ends()], [0, 1])
  })
  await held('50 connections leave nothing running', async () => {
    const before = await done({ do: 'held' })
    for (let i = 0; i < 50; i++) {
      const c = await ask({ want: 'lines', n: 3 })
      await c.next()
      c.wire.close()
    }
    Link.close('of nobody')
    await pause(500)
    same(await done({ do: 'held' }), before)
    return `${before.n} ${before.of}`
  })
  await held('nothing is told of one closed from here', async () => {
    const c = await ask({ want: 'lines', n: 1_000_000 })
    await c.when('some lines', () => (c.lines.length > 50 ? true : undefined))
    c.wire.close()
    const had = c.lines.length
    await pause(500)
    same([c.lines.length - had, c.ends()], [0, 0])
  })
  await held('a key signs and is dropped', async () => {
    const { publicKey } = await platform.keys.make('proof')
    const text = 'nonce 한글'
    same(await done({ do: 'verify', publicKey, text, signature: await platform.keys.sign('proof', text) }), true)
    await platform.keys.drop('proof')
    await platform.keys.drop('proof')
    same(await platform.keys.sign('proof', text).then(() => 'signed', () => 'refused'), 'refused')
  })
  await held('records are kept whole', async () => {
    const { store } = platform
    const text = '이름과 상태 '.repeat(50_000)
    same(await store.get('proof:a/b'), null)
    await store.set('proof:a/b', text)
    await store.set('proof:c', 'other')
    same((await store.get('proof:a/b')) === text, true)
    await store.set('proof:a/b', 'short')
    same(await store.get('proof:a/b'), 'short')
    for (const k of ['proof:a/b', 'proof:c', 'proof:c']) await store.drop(k)
    same([await store.get('proof:a/b'), await store.get('proof:c')], [null, null])
  })
  await held('a digest is that of the UTF-8', async () => same(await hex('한글 ok 👍'), await done({ do: 'digest', text: '한글 ok 👍' })))
  await held('ids differ', async () => same(new Set(Array.from({ length: 1000 }, () => platform.newId())).size, 1000))

  const pairing = await done({ do: 'pair' })
  await held('it pairs with an Astera', async () => {
    await client.load()
    for (const c of client.computers()) await client.remove(c.runtimeId)
    const steps: PairStep[] = []
    const { done: end } = client.pair(pairing.text, Link.phoneName(), (s) => {
      steps.push(s)
      if (s.at === 'confirm') desk.wire.send(JSON.stringify({ do: 'confirm', digits: s.digits }))
    })
    same((await end).at, 'paired')
    return steps.map((s) => s.at).join(', ')
  })
  await held('it is connected and its lists are read', async () => {
    await until('live', (c) => c?.state.at === 'live')
    const c = await until('lists', (c) => c?.projects.value && c.jobs.value && c.sessions.value && c)
    return `${c.projects.value!.length} projects, ${c.jobs.value!.length} jobs, ${c.sessions.value!.length} sessions`
  })
  await held('a conversation is read', async () => {
    const c = await until('a session', (c) => (c?.sessions.value?.length ? c : undefined))
    const talk = await new Promise<Talk>((give, fail) => {
      setTimeout(() => fail(new Error('no turns')), LONGEST_MS)
      c.conversation(c.sessions.value![0].id, (v) => v.value?.turns.length && give(v.value))
    })
    return `${talk.turns.length} turns`
  })
  const stage = (command: string, q: Record<string, string> = {}): Promise<any> => done({ do: 'stage', command, q })
  const act = async (cmd: string, args: Record<string, unknown>): Promise<string> => {
    const sent = client.computers()[0].run(cmd, args)
    const end = await sent.end
    return end.at === 'refused' ? `refused, ${end.said.say}` : end.at
  }
  await held('what it was not allowed is refused, and what it is allowed since is not', async () => {
    same(client.computers()[0].may('sessions-send')?.say, 'not-allowed')
    await stage('grant', { allow: 'reply,approve,control,start' })
    await until('its rights', (c) => c?.state.at === 'live' && c.may('sessions-send') === null)
  })
  await held('a message is taken, and is in its conversation once', async () => {
    const text = `이대로 진행해 줘 ${Date.now()}`
    let talk: Talk | null = null
    const open = client.computers()[0].conversation('s_deploy', (v) => void (talk = v.value))
    same(await act('sessions-send', { id: 's_deploy', text }), 'done')
    const said = (): number => (talk?.turns ?? []).filter((t) => JSON.stringify(t.parts).includes(text)).length
    for (const end = Date.now() + LONGEST_MS; said() === 0 && Date.now() < end; await pause(100));
    open.close()
    same(said(), 1)
  })
  await held('one whose answer is lost on the way is asked about, and not sent again', async () => {
    await stage('lose', { what: 'answer' })
    same([await act('sessions-send', { id: 's_limit', text: '한 번만' }), await stage('typed', { text: '한 번만' })], ['done', 1])
  })
  await held('one that never came is said not to have', async () => {
    await stage('lose', { what: 'text' })
    same([await act('sessions-send', { id: 's_shapes', text: '오지 않은 글' }), await stage('typed', { text: '오지 않은 글' })], ['not-landed', 0])
  })
  await held('and where the computer started again meanwhile, nobody can tell', async () => {
    await stage('lose', { what: 'boot' })
    same(await act('sessions-send', { id: 's_shapes', text: '알 수 없는 글' }), 'lost')
  })
  await held('a request is answered, and a second answer comes too late', async () => {
    const answer = { kind: 'approval', decision: 'accept' }
    same(await act('sessions-answer', { id: 's_db', request: 'r1', answer }), 'done')
    same(await act('sessions-answer', { id: 's_db', request: 'r1', answer }), 'answered-before')
  })
  await held('a turn is stopped', async () => same(await act('sessions-cancel', { id: 'ses_0_2_1' }), 'done'))
  await held('a Job is paused, and goes on', async () => {
    const job = await until('a Job that runs', (c) => c?.jobs.value?.find((j) => j.outcome === 'running' && j.runId))
    const is = (outcome: string): Promise<unknown> => until(outcome, (c) => c?.jobs.value?.find((j) => j.id === job.id)?.outcome === outcome)
    same(await act('runs-stop', { id: job.runId! }), 'done')
    await is('paused')
    same(await act('runs-resume', { id: job.runId! }), 'done')
    await is('running')
  })
  const read = async <T>(cmd: string, args: Record<string, unknown>, of: (body: unknown) => T | null): Promise<T> => {
    const got = await client.computers()[0].read(cmd, args, of)
    if ('problem' in got) throw new Error(`${cmd}: ${got.problem.say}`)
    return got.value
  }
  /** The only Task of a Job of the stage. */
  const taskOf = async (title: string): Promise<string> => (await until(title, (c) => c?.jobs.value?.find((j) => j.title === title))).id.replace('job', 'task') + '_0'
  const result = (id: string): Promise<TaskResult> => read('tasks-result', { id }, taskResult)
  const resultOnce = async (id: string, is: (r: TaskResult) => boolean): Promise<TaskResult> => {
    for (const end = Date.now() + LONGEST_MS; ; await pause(200)) {
      const r = await result(id)
      if (is(r)) return r
      if (Date.now() > end) throw new Error(`still ${r.status}, revision ${r.revision}`)
    }
  }
  await held('a result is read, with its files, a diff and what a check printed', async () => {
    const id = await taskOf('주문 API 정리')
    const r = await result(id)
    same([r.status, r.checks.map((c) => c.status), r.review?.verdict, r.commit.changed], ['completed', ['passed', 'passed'], 'approved', false])
    const { files } = await read('runs-changed-files', { id: r.runId, taskId: id }, filesRead)
    same(files.map((f) => f.path), ['src/errors.ts', 'src/orders/get.ts', 'src/orders/list.ts', 'test/errors.test.ts'])
    same((await read('runs-diff', { id: r.runId, taskId: id, file: files[0].id }, diffRead)).patch.includes("+    code: e.code ?? 'UNKNOWN',"), true)
    same((await read('tasks-check-output', { id: await taskOf('배송 상태 타입 정리'), check: 'c_types' }, outputRead)).includes('error TS2322'), true)
  })
  await held('a diff of thousands of lines', async () => {
    const id = await taskOf('상품 소개 영상 표지')
    const { runId } = await result(id)
    const { files } = await read('runs-changed-files', { id: runId, taskId: id }, filesRead)
    same(files.map((f) => [f.status, f.binary]), [['added', true], ['modified', true], ['deleted', false], ['modified', false], ['renamed', false]])
    const long = await read('runs-diff', { id: runId, taskId: id, file: files[3].id }, diffRead)
    same(long.cut, true)
    return `${long.patch.length} letters`
  })
  /** A film of the stage's, what was asked of it, and what its player said. */
  const film = async (name: string, ahead?: number) => {
    const id = await taskOf('상품 소개 영상')
    const { files } = await read('tasks-media', { id }, taskOutputs)
    const row = files.find((f) => f.rel === name)!
    const asked: number[] = []
    let state: FilmState | null = null
    const open: OpenFilm = await openFilm({
      name, size: row.size, ahead, after: platform.after, onState: (s) => void (state = s),
      read: (a) => (asked.push(a.offset), client.computers()[0].read('tasks-media-chunk', { id, file: name, ...a }, outputPiece))
    })
    const said: { ready?: number[]; at: number; waits: boolean[]; end: boolean; fail?: string } = { at: -1, waits: [], end: false }
    let player: FilmPlayer | null = null
    const props: FilmViewProps = {
      film: open.id, playing: false, at: 0, style: { width: 320, height: 180 },
      ref: (p) => void (player = p),
      onReady: ({ nativeEvent: e }) => void (said.ready = [e.durationMs, e.width, e.height]), onWait: (e) => void said.waits.push(e.nativeEvent.on), onAt: (e) => void (said.at = e.nativeEvent.ms), onEnd: () => void (said.end = true), onFail: (e) => void (said.fail = e.nativeEvent.why)
    }
    const show = (over: Partial<FilmViewProps>): void => put(createElement(FilmView, { key: open.id, ...props, ...over }))
    const is = async (what: string, ok: () => boolean): Promise<void> => {
      for (const end = Date.now() + LONGEST_MS; !ok(); await pause(50)) if (Date.now() > end || said.fail) throw new Error(`${what}: ${JSON.stringify([said, state, asked.length])}`)
    }
    const whole = (): boolean => state?.at === 'reading' && state.bytes === row.size
    return { open, row, asked, whole, seek: (ms: number) => player!.seek(ms), waiting: () => state?.at === 'waiting', said, show, is, mb: () => `${((asked.length * PIECE) / 1e6).toFixed(1)} of ${(row.size / 1e6).toFixed(1)} MB`, close: () => (put(null), open.close()) }
  }
  const size = (uri: string): Promise<number[] | null> => new Promise((give) => Image.getSize(uri, (w, h) => give([w, h]), () => give(null)))
  await held('a video plays while its end is not read', async () => {
    const f = await film('out/intro-final.mp4')
    f.show({ playing: true })
    await f.is('playing', () => f.said.at > 1000)
    // Its length to the second, as the screen has it: a phone may count the sound's last frame too
    const [ms, ...dots] = f.said.ready ?? []
    same([Math.round(ms / 1000), ...dots, f.asked.some((o) => o > f.row.size / 2)], [30, 1920, 1080, false])
    f.close()
    return f.mb()
  })
  await held('one with its index at the end plays', async () => {
    const f = await film('out/intro-teaser.mp4')
    f.show({ playing: true })
    await f.is('playing', () => f.said.at > 1000)
    same(f.asked.some((o) => o + PIECE >= f.row.size), true)
    f.close()
    return f.mb()
  })
  await held('a jump reads there', async () => {
    const f = await film('out/intro-final.mp4')
    f.show({ playing: true })
    await f.is('playing', () => f.said.at > 200)
    await f.seek(25_000)
    await f.is('playing from there', () => f.said.at > 25_500)
    same([f.asked.some((o) => o > f.row.size * 0.8), f.asked.some((o) => o > f.row.size * 0.4 && o < f.row.size * 0.6)], [true, false])
    await f.is('its end', () => f.said.end)
    f.close()
    return f.mb()
  })
  await held('the connection goes: it plays through what is here, waits, and goes on', async () => {
    const f = await film('out/intro-final.mp4')
    f.show({ playing: true, at: 10_000 })
    await f.is('playing from there', () => f.said.at > 10_200)
    await stage('unplug')
    let stood = 0
    try {
      await f.is('waiting', () => f.waiting() && f.said.waits.at(-1) === true)
      stood = f.said.at
    } finally {
      // Away for good, it would fail every case after this one
      await stage('plug')
    }
    await live()
    f.open.retry()
    await f.is('going on', () => f.said.at > stood + 1000 && f.said.waits.at(-1) === false)
    await f.close()
    return `${stood - 10_000} ms of it were here`
  })
  await held('its first picture is made of less than 4 MB', async () => {
    const f = await film('out/intro-final.mp4', 0)
    const picture = await Link.filmFirst(f.open.id)
    f.close()
    same([picture?.slice(0, 23), f.asked.length * PIECE < 4 << 20], ['data:image/jpeg;base64,', true])
    return `${f.mb()}, ${picture!.length} letters`
  })
  await held('closed, nothing is left in the cache', async () => {
    const f = await film('out/cover.jpg')
    f.open.need(0, f.row.size)
    await f.is('all of it', () => f.whole())
    same(await size(`file://${f.open.path}`), [1280, 720])
    same(await f.close(), true)
    same(await size(`file://${f.open.path}?gone`), null)
  })
  await held('a format the phone does not know is said', async () => {
    const f = await film('out/master.mov')
    f.show({})
    for (const end = Date.now() + LONGEST_MS; !f.said.fail && Date.now() < end; await pause(50));
    f.close()
    same([f.said.fail, f.said.ready], ['format', undefined])
  })
  /** Saves one of the stage's to the phone, and once some of it is there does this. */
  const save = async (name: string, during?: (s: { cancel(): void; retry(): void; now(): SaveState }) => Promise<void> | void): Promise<SaveState> => {
    const id = await taskOf('상품 소개 영상')
    const { files } = await read('tasks-media', { id }, taskOutputs)
    const { size } = files.find((f) => f.rel === name)!
    const s = createSave({
      phone: { start: (...a) => Link.saveStart(...a), put: (...a) => Link.savePut(...a), end: (x) => Link.saveEnd(x), drop: (x) => Link.saveDrop(x) },
      newId: () => Link.newId(), after: platform.after
    })
    const is = async (ok: (now: SaveState) => boolean): Promise<void> => {
      for (const end = Date.now() + 2 * LONGEST_MS; !ok(s.now()); await pause(20)) if (Date.now() > end) throw new Error(JSON.stringify(s.now()))
    }
    s.start({ runtimeId: 'pc', key: name, name, size, read: (a) => client.computers()[0].read('tasks-media-chunk', { id, file: name, ...a }, outputPiece) })
    await is((now) => now.at !== 'saving' || now.bytes > 0)
    await during?.({ ...s, retry: () => s.retry('pc') })
    await is((now) => now.at !== 'saving')
    return s.now()
  }
  const saved = (): Promise<string[]> => done({ do: 'saved' })
  await held('a video and an image are saved to the phone as the computer has them', async () => {
    const before = await saved()
    const from = Date.now()
    same((await save('out/intro-final.mp4')).at, 'saved')
    const took = Date.now() - from
    same((await save('out/cover.jpg')).at, 'saved')
    const now = await saved()
    const want = [await stage('made', { file: 'out/intro-final.mp4' }), await stage('made', { file: 'out/cover.jpg' })]
    same(now.filter((x) => !before.includes(x)).sort(), want.map((x) => x.sha256).sort())
    return `48 MB in ${took} ms`
  })
  await held('called off, it leaves nothing', async () => {
    const before = await saved()
    same((await save('out/intro-teaser.mp4', (s) => s.cancel())).at, 'none')
    await pause(300)
    same(await saved(), before)
  })
  await held('the connection goes while it is saved: it waits, and goes on', async () => {
    const before = await saved()
    let had = 0
    const { at } = await save('out/intro-teaser.mp4', async (s) => {
      await stage('unplug')
      for (const end = Date.now() + LONGEST_MS; Date.now() < end; await pause(50)) {
        const now = s.now()
        if (now.at !== 'saving') break
        had = now.bytes
        if (now.waits) break
      }
      await stage('plug')
      await live()
      s.retry()
    })
    same(at, 'saved')
    same((await saved()).filter((x) => !before.includes(x)), [(await stage('made', { file: 'out/intro-teaser.mp4' })).sha256])
    return `${(had / 1e6).toFixed(1)} MB were here`
  })
  await held('checks are run again, to their end', async () => {
    const id = await taskOf('로그인 오류 수정')
    same((await result(id)).commit.changed, true)
    same(await act('tasks-recheck', { task: id }), 'done')
    same((await result(id)).recheck !== undefined, true)
    same(await act('tasks-recheck', { task: id }), 'refused, not-now')
    await stage('checked', { codes: '0,1' })
    const r = await resultOnce(id, (r) => r.recheck === undefined)
    same([r.status, r.checks.map((c) => c.status), r.commit.changed], ['completed', ['passed', 'failed'], false])
  })
  await held('a Task is sent back once, though the answer to it is lost, and comes to another result', async () => {
    const id = await taskOf('이미지 용량 줄이기')
    await stage('lose', { what: 'answer' })
    same(await act('tasks-revise', { task: id, instruction: '투명한 PNG는 그대로 저장해 줘.' }), 'done')
    same((await resultOnce(id, (r) => r.status === 'dispatched')).revision, 2)
    same(await act('tasks-revise', { task: id, instruction: '한 번 더' }), 'refused, not-now')
    await stage('reported', { body: '투명한 PNG는 그대로 두었습니다.' })
    await stage('checked', { codes: '0,0' })
    const r = await resultOnce(id, (r) => r.status === 'completed')
    same([r.revision, r.report], [2, '투명한 PNG는 그대로 두었습니다.'])
  })
  await held('one that is in the project already is not', async () => same(await act('tasks-revise', { task: await taskOf('장바구니 저장 시점'), instruction: 'x' }), 'refused, not-now'))
  await held('the model of a conversation is changed, and stays where another is refused', async () => {
    const now = (): Promise<unknown> => read('sessions-models', { id: 's_shapes' }, sessionModels).then(({ model, effort }) => [model, effort])
    same(await now(), ['opus', 'high'])
    same(await act('sessions-model', { id: 's_shapes', model: 'sonnet', effort: 'low' }), 'done')
    same(await now(), ['sonnet', 'low'])
    same((await act('sessions-model', { id: 's_shapes', model: 'fable' })).split(',')[0], 'refused')
    same(await now(), ['sonnet', 'low'])
  })
  await held('a session is started', async () => {
    const c = client.computers()[0]
    same(await act('sessions-create', { project: c.projects.value![0].id, account: 'a1', prompt: '새 세션' }), 'done')
  })
  await held('the app is covered and uncovered', async () => {
    Link.cover(true)
    await pause(300)
    Link.uncover()
    Link.cover(false)
    return `the phone ${Link.lockable() ? 'has' : 'has no'} lock`
  })
  if (await done({ do: 'secure', on: true })) {
    const ask = (does: string): Promise<boolean> => {
      const answer = Link.unlock('Astera', 'x')
      desk.wire.send(JSON.stringify({ do: does }))
      return answer
    }
    await held('the phone’s own lock is asked, and only its PIN opens', async () => {
      same(Link.lockable(), true)
      same([await ask('giveUp'), await ask('enter')], [false, true])
    })
    await done({ do: 'secure', on: false })
    await held('and it is gone with the PIN', async () => same(Link.lockable(), false))
  }
  if (pairing.network)
    await held('the network goes and comes, and it is connected again', async () => {
      const told: string[] = []
      const heard = Link.addListener('network', (e) => void told.push(e.kind))
      let left = 0
      const off = client.on(() => void (client.computers()[0].state.at !== 'live' && left++))
      await done({ do: 'network', on: false })
      await done({ do: 'network', on: true })
      const from = Date.now()
      while (!told.some((k) => k !== 'none') && Date.now() - from < LONGEST_MS) await pause(50)
      await live(10_000)
      heard.remove()
      off()
      same([told.includes('none'), left > 0], [true, true])
      return told.join(', ')
    })
  await held('off screen its connection is closed, and it is back at once when shown', async () => {
    // Counted from when it is off the screen: what covers it may take as long to come up as the app stays connected
    const gone = new Promise<void>((give) => {
      const heard = AppState.addEventListener('change', (to) => void (to === 'background' && (heard.remove(), give())))
    })
    await done({ do: 'home' })
    await Promise.race([gone, pause(COVERED_MS).then(() => Promise.reject(new Error('the app is on the screen still')))])
    // The clock goes on while the app is off the screen, and what is late by it is the first to run after
    same(await done({ do: 'gone', seconds: 26 }, 26_000 + LONGEST_MS), false)
    const from = Date.now()
    await live(5000)
    return `live ${Date.now() - from} ms after`
  })
  client.close()
  await next('again')
}
