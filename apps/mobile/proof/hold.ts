// Notices, and the app at work off the screen (Mobile M4 design §5): Android's, on a phone that may be put to sleep, killed and
// started again. `drive.mjs --hold` is the computer's side.
import { Linking } from 'react-native'
import Link from '../modules/astera-link'
import { createPlatform } from '../src/platform'
import { NEXT, type Start } from './cases'

const LASTING = { title: 'PC와 연결 중', text: '작업실 PC', link: 'astera://proof/hold' }

/** Answers every line of the computer's, and connects again where the connection went: what the app is held for. */
export async function beat({ port, pin, over }: Start): Promise<void> {
  const platform = createPlatform()
  for (;;) {
    try {
      const wire = await platform.connect({ address: over!, port, pin })
      await new Promise<void>((gone) => {
        wire.onEnd(gone)
        wire.onLine((l) => wire.send(l))
        wire.send(JSON.stringify({ want: 'beat' }))
      })
    } catch {
      /* it is tried again */
    }
    await new Promise<void>((r) => platform.after(500, r))
  }
}

/** Android takes a notice in a moment after it was given one. */
const settled = async (read: () => unknown, want: unknown): Promise<unknown> => {
  for (let i = 0; ; i++) {
    const is = await read()
    if (JSON.stringify(is) === JSON.stringify(want) || i === 20) return is
    await new Promise((r) => setTimeout(r, 100))
  }
}

type Say = { held(name: string, run: () => Promise<string | void>): Promise<void>; done(does: object): Promise<any>; same(is: unknown, want: unknown): void }

export async function notices({ held, done, same }: Say): Promise<void> {
  Link.noticeNames({ asks: '답이 필요할 때', ends: 'Job이 끝났을 때', replies: '보낸 메시지에 답이 왔을 때', hold: '연결 상태' })
  const up = async (want: object[]): Promise<void> => same(await settled(() => done({ do: 'notices' }), want), want)
  const keys = async (want: string[]): Promise<void> => same(await settled(() => Link.noticeKeys(), want), want)
  const show = (over: object = {}): void =>
    Link.noticeShow({ key: 'job:1', channel: 'asks', title: 'Astera', text: '작업에 응답이 필요합니다', link: 'astera://notice/pc?row=ev_1', at: Date.now(), plain: true, ...over })
  await held('the person is asked for notices, once', async () => {
    same(Link.noticeState(), 'ask')
    const said = Link.noticeAsk()
    await done({ do: 'allow' })
    same([await said, Link.noticeState()], [true, 'on'])
  })
  await held('a notice is shown as it was said', async () => {
    show()
    await keys(['job:1'])
    await up([{ key: 'job:1', channel: 'asks', title: 'Astera', text: '작업에 응답이 필요합니다' }])
  })
  await held('another of the same key takes its place', async () => {
    show({ channel: 'ends', text: '작업이 끝났습니다' })
    await up([{ key: 'job:1', channel: 'ends', title: 'Astera', text: '작업이 끝났습니다' }])
  })
  await held('one is taken back, and the other stays', async () => {
    show({ key: 'job:2' })
    Link.noticeDrop(['job:1', 'nobody'])
    await keys(['job:2'])
  })
  await held('a press opens what it is of', async () => {
    let opened = ''
    const heard = Linking.addEventListener('url', (e) => void (opened = e.url))
    await done({ do: 'press', text: '작업에 응답이 필요합니다' })
    for (let i = 0; i < 40 && opened === ''; i++) await new Promise((r) => setTimeout(r, 100))
    heard.remove()
    same(opened, 'astera://notice/pc?row=ev_1')
    await keys([])
  })
}

export async function hold(start: Start, { held, done, same }: Say): Promise<void> {
  const went = async (does: object): Promise<string> => {
    const r = await done(does)
    if (r.failed) throw new Error(r.failed)
    return r.said
  }
  await held('it is held, and says so', async () => {
    same(Link.holding(), false)
    const told: boolean[] = []
    const heard = Link.addListener('held', (e) => void told.push(e.on))
    same(Link.hold(LASTING), true)
    for (let i = 0; i < 40 && told.length === 0; i++) await new Promise((r) => setTimeout(r, 100))
    heard.remove()
    same([told, Link.holding()], [[true], true])
    return went({ do: 'lasting', title: LASTING.title, text: LASTING.text })
  })
  void beat(start)
  await held('off the screen and asleep every line comes', () => went({ do: 'asleep', seconds: 60 }))
  await held('swiped away it goes on', () => went({ do: 'swiped', seconds: 20 }))
  // What it does from here on it does with nobody to ask: this start of the app is over with the next case
  await Link.write(NEXT, JSON.stringify({ ...start, part: 'held' }))
  await done({ do: 'alone' })
}
