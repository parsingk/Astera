import { describe, it, expect, vi } from 'vitest'
import {
  SlackInbox,
  SlackInboxController,
  inboxTargetFor,
  reconnectDelayMs,
  RECONNECT_BASE_MS,
  RECONNECT_CAP_MS,
  type SlackInboxDeps,
  type SlackInboxControllerDeps,
  type SocketClient
} from './inbox'
import { MAX_INJECT_CHARS } from './inbound'
import { t } from '../i18n'
import { ENTER_QUIET_MS } from '../sessions/sessionDriver'
import type { ChatRequest } from '../chat/types'
import type { AgentInputResult } from '../sessions/agentInput'

const CH = 'C-target'
const ME = 'U-owner' // 허용된 Member ID — Slack은 메시지 이벤트의 user 필드로 보낸다

/** 가짜 SocketModeClient — 등록된 리스너를 직접 호출해 이벤트를 흘린다 (실제 연결 없음) */
function fakeClient(): {
  client: SocketClient
  emit: (event: string, arg: unknown) => void
  started: () => boolean
} {
  const listeners = new Map<string, (arg: never) => void>()
  let started = false
  const client: SocketClient = {
    on: (event, listener) => listeners.set(event, listener),
    start: async () => {
      started = true
      return {}
    },
    disconnect: async () => {}
  }
  return {
    client,
    emit: (event, arg) => listeners.get(event)?.(arg as never),
    started: () => started
  }
}

function setup(over: Partial<SlackInboxDeps> = {}): {
  inbox: SlackInbox
  writes: { sessionId: string; data: string }[]
  notes: { threadTs: string; text: string }[]
  logs: string[]
  deps: SlackInboxDeps
} {
  const writes: { sessionId: string; data: string }[] = []
  const notes: { threadTs: string; text: string }[] = []
  const logs: string[] = []
  const deps: SlackInboxDeps = {
    channelId: CH,
    memberId: () => ME,
    // 스레드 안내 문장은 i18n을 타므로 언어를 고정한다 — 아래 단정들이 ko 문구를 그대로 쓴다.
    lang: () => 'ko',
    resolveSession: (ts) => (ts === 'T-live' ? 's-1' : null),
    write: (sessionId, data) => {
      writes.push({ sessionId, data })
      return true
    },
    postNote: async (threadTs, text) => {
      notes.push({ threadTs, text })
    },
    isOwnMessage: () => false,
    log: (m) => logs.push(m),
    ...over
  }
  return { inbox: new SlackInbox(deps), writes, notes, logs, deps }
}

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

const message = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  channel: CH,
  text: '계속 진행해',
  thread_ts: 'T-live',
  ts: '1700000500.000200',
  user: ME,
  ...over
})

describe('SlackInbox 주입', () => {
  it('a message handler that fails is logged, never an unhandled rejection (R3)', async () => {
    const seen: unknown[] = []
    const on = (e: unknown): void => {
      seen.push(e)
    }
    process.on('unhandledRejection', on)
    try {
      const h = setup({
        resolveSession: () => {
          throw new Error('boom')
        }
      })
      const f = fakeClient()
      await h.inbox.start(f.client)
      f.emit('message', { ack: async () => {}, event: message() })
      await new Promise((r) => setTimeout(r, 10))
      expect(seen).toEqual([])
      expect(h.logs.join('\n')).toMatch(/slack inbound failed/)
    } finally {
      process.off('unhandledRejection', on)
    }
  })

  it('스레드 답장을 해당 세션 PTY에 넣는다 — 텍스트를 먼저 쓰고 Enter는 지연 후 별도로 보낸다', async () => {
    vi.useFakeTimers()
    try {
      const h = setup()
      const f = fakeClient()
      await h.inbox.start(f.client)

      let acked = false
      f.emit('message', { ack: async () => void (acked = true), event: message() })
      await vi.advanceTimersByTimeAsync(0)

      expect(acked).toBe(true) // ack 없으면 Slack이 재전송한다
      expect(h.writes).toEqual([{ sessionId: 's-1', data: '계속 진행해' }]) // Enter는 아직
      expect(h.notes).toEqual([])

      await vi.advanceTimersByTimeAsync(150) // ENTER_DELAY_MS

      expect(h.writes).toEqual([
        { sessionId: 's-1', data: '계속 진행해' },
        { sessionId: 's-1', data: '\r' }
      ])
    } finally {
      vi.useRealTimers()
    }
  })

  // Codex swallows an Enter that comes right after a long text (openai/codex#56982): with the session's output to go
  // by, the reply's Enter waits until the session has drawn the reply and gone quiet, as `sessions send` does
  it('holds the reply’s Enter until the session has drawn it and gone quiet', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(0)
      let last: number | null = -1000
      const at: Array<[number, string]> = []
      const h = setup({
        write: (_sid, data) => {
          at.push([Date.now(), data])
          return true
        },
        lastOutputAt: () => last
      })
      const f = fakeClient()
      await h.inbox.start(f.client)
      f.emit('message', { ack: async () => {}, event: message() })
      await vi.advanceTimersByTimeAsync(0)
      // The session draws the reply until 300 ms
      for (const t of [50, 180, 300]) {
        await vi.advanceTimersByTimeAsync(t - Date.now())
        last = t
      }
      await vi.advanceTimersByTimeAsync(ENTER_QUIET_MS - 1)
      expect(at.map(([, d]) => d)).toEqual(['계속 진행해'])
      await vi.advanceTimersByTimeAsync(1)
      expect(at).toEqual([
        [0, '계속 진행해'],
        [300 + ENTER_QUIET_MS, '\r']
      ])
    } finally {
      vi.useRealTimers()
    }
  })

  // Mobile M3b design §4.1: a Codex menu loses the reply, and its Enter picks the menu's first choice
  it('types no reply into a session that asks a person something, and says so in the thread', async () => {
    vi.useFakeTimers()
    try {
      const h = setup({ asks: async (sid) => sid === 's-1' })
      const f = fakeClient()
      await h.inbox.start(f.client)
      f.emit('message', { ack: async () => {}, event: message() })
      await vi.advanceTimersByTimeAsync(1_000)
      expect(h.writes).toEqual([])
      expect(h.notes).toEqual([{ threadTs: 'T-live', text: t('ko', 'slack.inbox.asks') }])
    } finally {
      vi.useRealTimers()
    }
  })

  it('a menu that opened over the reply gets no Enter, and the thread is told where the reply is', async () => {
    vi.useFakeTimers()
    try {
      const h = setup()
      h.deps.asks = async () => h.writes.length > 0
      const f = fakeClient()
      await h.inbox.start(f.client)
      f.emit('message', { ack: async () => {}, event: message() })
      await vi.advanceTimersByTimeAsync(1_000)
      expect(h.writes).toEqual([{ sessionId: 's-1', data: '계속 진행해' }])
      expect(h.notes).toEqual([{ threadTs: 'T-live', text: t('ko', 'slack.agentTypedNotSent') }])
    } finally {
      vi.useRealTimers()
    }
  })

  it('여러 줄 답장은 Alt+Enter로 개행하고, 지연 후 Enter로 제출한다', async () => {
    vi.useFakeTimers()
    try {
      const h = setup()
      const f = fakeClient()
      await h.inbox.start(f.client)

      f.emit('message', { ack: async () => {}, event: message({ text: '첫 줄\n두 번째' }) })
      await vi.advanceTimersByTimeAsync(150)

      expect(h.writes).toEqual([
        { sessionId: 's-1', data: '첫 줄\x1b\r두 번째' },
        { sessionId: 's-1', data: '\r' }
      ])
    } finally {
      vi.useRealTimers()
    }
  })

  it('Enter 지연 중 세션이 죽어 write가 실패해도 텍스트는 이미 들어갔으므로 추가 안내는 남기지 않는다', async () => {
    vi.useFakeTimers()
    try {
      let calls = 0
      const writesLog: { sessionId: string; data: string }[] = []
      const h = setup({
        write: (sessionId, data) => {
          calls++
          writesLog.push({ sessionId, data })
          return calls === 1 // 첫 호출(텍스트)만 성공, Enter 시도 때는 세션이 죽어 실패
        }
      })
      const f = fakeClient()
      await h.inbox.start(f.client)

      f.emit('message', { ack: async () => {}, event: message() })
      await vi.advanceTimersByTimeAsync(150)

      expect(calls).toBe(2) // 텍스트 시도 + Enter 시도(둘 다 호출은 됐다)
      expect(writesLog).toEqual([
        { sessionId: 's-1', data: '계속 진행해' },
        { sessionId: 's-1', data: '\r' }
      ])
      expect(h.notes).toEqual([]) // 텍스트 주입 자체는 성공했으므로 추가 안내는 없다
    } finally {
      vi.useRealTimers()
    }
  })

  it('봇 자신의 메시지는 주입하지 않는다 — 무한 루프 차단', async () => {
    const h = setup()
    const f = fakeClient()
    await h.inbox.start(f.client)

    f.emit('message', { ack: async () => {}, event: message({ bot_id: 'B1' }) })
    await flush()

    expect(h.writes).toEqual([])
    // 봇 메시지는 매 알림마다 돌아오므로 로그도 남기지 않는다
    expect(h.logs.some((l) => l.includes('ignored'))).toBe(false)
  })

  it('우리가 게시한 ts로 오는 이벤트는 무시한다 — bot_id가 빠지는 경로에 대한 2차 방어', async () => {
    const h = setup({ isOwnMessage: (ts) => ts === 'OUR-TS' })
    const f = fakeClient()
    await h.inbox.start(f.client)

    f.emit('message', { ack: async () => {}, event: message({ ts: 'OUR-TS', bot_id: undefined }) })
    await flush()

    expect(h.writes).toEqual([])
  })

  it('ack 실패로 인한 재전송은 두 번째부터 무시한다 — 이중 주입 방지', async () => {
    const h = setup()
    const f = fakeClient()
    await h.inbox.start(f.client)

    const ev = message({ ts: 'DUP-1' })
    f.emit('message', {
      ack: async () => {
        throw new Error('ack failed')
      },
      event: ev
    })
    await flush()
    f.emit('message', { ack: async () => {}, event: ev }) // Slack이 같은 envelope을 재전송
    await flush()

    expect(h.writes.filter((w) => w.data === '계속 진행해')).toHaveLength(1)
  })

  it('설정된 채널이 아닌 이벤트는 주입하지 않는다', async () => {
    const h = setup()
    const f = fakeClient()
    await h.inbox.start(f.client)

    f.emit('message', { ack: async () => {}, event: message({ channel: 'C-other' }) })
    await flush()

    expect(h.writes).toEqual([])
    expect(h.logs.some((l) => l.includes('other-channel'))).toBe(true)
  })

  it('스레드 답장이 아닌 채널 메시지는 주입하지 않는다', async () => {
    const h = setup()
    const f = fakeClient()
    await h.inbox.start(f.client)

    f.emit('message', { ack: async () => {}, event: message({ thread_ts: undefined }) })
    await flush()

    expect(h.writes).toEqual([])
    expect(h.logs.some((l) => l.includes('not-thread-reply'))).toBe(true)
  })

  it('너무 긴 답장은 주입하지 않고 스레드에 안내한다', async () => {
    const h = setup()
    const f = fakeClient()
    await h.inbox.start(f.client)

    f.emit('message', { ack: async () => {}, event: message({ text: 'x'.repeat(MAX_INJECT_CHARS + 1) }) })
    await flush()

    expect(h.writes).toEqual([])
    expect(h.notes).toHaveLength(1)
    expect(h.notes[0].threadTs).toBe('T-live')
    expect(h.notes[0].text).toContain('너무 길어')
  })

  it('매핑 없는 스레드(종료된 세션)에는 안내 답글을 남긴다', async () => {
    const h = setup()
    const f = fakeClient()
    await h.inbox.start(f.client)

    f.emit('message', { ack: async () => {}, event: message({ thread_ts: 'T-dead' }) })
    await flush()

    expect(h.writes).toEqual([])
    expect(h.notes).toHaveLength(1)
    expect(h.notes[0].threadTs).toBe('T-dead')
    expect(h.notes[0].text).toContain('종료')
  })

  it('스레드는 매핑돼 있지만 write가 false(세션 종료)를 돌려주면 안내 답글을 남긴다', async () => {
    const h = setup({ write: () => false })
    const f = fakeClient()
    await h.inbox.start(f.client)

    f.emit('message', { ack: async () => {}, event: message() })
    await flush()

    expect(h.notes).toHaveLength(1)
    expect(h.notes[0].text).toContain('종료')
    expect(h.logs.some((l) => l.includes('session exited'))).toBe(true)
  })

  it('주입이 던지면 로그를 남기고 스레드에 알린다 — 폰에서는 터미널을 볼 수 없다', async () => {
    const h = setup({
      write: () => {
        throw new Error('write failed')
      }
    })
    const f = fakeClient()
    await h.inbox.start(f.client)

    f.emit('message', { ack: async () => {}, event: message() })
    await flush()

    expect(h.notes).toHaveLength(1)
    expect(h.logs.some((l) => l.includes('injection failed'))).toBe(true)
  })

  it('ack가 실패해도 주입은 계속한다', async () => {
    const h = setup()
    const f = fakeClient()
    await h.inbox.start(f.client)

    f.emit('message', {
      ack: async () => {
        throw new Error('ack failed')
      },
      event: message()
    })
    await flush()

    expect(h.writes).toHaveLength(1)
  })

  it('event가 없는 페이로드도 던지지 않는다', async () => {
    const h = setup()
    const f = fakeClient()
    await h.inbox.start(f.client)

    f.emit('message', { ack: async () => {} })
    await flush()

    expect(h.writes).toEqual([])
  })
})

describe('SlackInbox — Member ID 제한', () => {
  it('허용된 Member ID가 아닌 사람의 답장은 주입하지 않고 스레드에도 남기지 않는다', async () => {
    const h = setup()
    const f = fakeClient()
    await h.inbox.start(f.client)

    f.emit('message', { ack: async () => {}, event: message({ user: 'U-stranger' }) })
    await flush()

    expect(h.writes).toEqual([])
    expect(h.notes).toEqual([]) // 외부인에게 봇이 반응하면 안 된다
    // 거절된 id를 함께 남긴다 — 본인 ID 오타를 이 값으로 바로 고칠 수 있다
    expect(h.logs.some((l) => l.includes('not-allowed-user') && l.includes('U-stranger'))).toBe(true)
  })

  it('Member ID가 설정돼 있지 않으면 주입하지 않는다 — 로그가 미설정임을 밝힌다', async () => {
    const h = setup({ memberId: () => null })
    const f = fakeClient()
    await h.inbox.start(f.client)

    f.emit('message', { ack: async () => {}, event: message() })
    await flush()

    expect(h.writes).toEqual([])
    expect(h.notes).toEqual([])
    expect(h.logs.some((l) => l.includes('member-id-unset'))).toBe(true)
  })

  it('허용되지 않은 사람의 너무 긴 답장에도 스레드 안내를 남기지 않는다', async () => {
    const h = setup()
    const f = fakeClient()
    await h.inbox.start(f.client)

    f.emit('message', {
      ack: async () => {},
      event: message({ user: 'U-stranger', text: 'x'.repeat(MAX_INJECT_CHARS + 1) })
    })
    await flush()

    expect(h.writes).toEqual([])
    expect(h.notes).toEqual([])
  })

  it('memberId는 매 이벤트마다 다시 읽는다 — 설정 변경이 재연결 없이 반영돼야 한다', async () => {
    let allowed: string | null = 'U-old'
    const h = setup({ memberId: () => allowed })
    const f = fakeClient()
    await h.inbox.start(f.client)

    f.emit('message', { ack: async () => {}, event: message({ ts: 'TS-1' }) })
    await flush()
    expect(h.writes).toEqual([]) // ME는 아직 허용 대상이 아니다

    allowed = ME // 설정 화면에서 저장한 상황 — 소켓은 그대로다
    f.emit('message', { ack: async () => {}, event: message({ ts: 'TS-2' }) })
    await flush()

    expect(h.writes).toEqual([{ sessionId: 's-1', data: '계속 진행해' }])
  })
})

describe('SlackInbox 연결', () => {
  it('start가 클라이언트를 시작한다', async () => {
    const h = setup()
    const f = fakeClient()

    await h.inbox.start(f.client)

    expect(f.started()).toBe(true)
  })

  it('연결 실패는 로그만 남기고 던지지 않는다 — 알림 전송은 계속돼야 한다', async () => {
    const h = setup()
    const client: SocketClient = {
      on: () => {},
      start: async () => {
        throw new TypeError('invalid_auth xapp-secret')
      },
      disconnect: async () => {}
    }

    await h.inbox.start(client) // 던지지 않는다

    expect(h.logs.some((l) => l.includes('start failed'))).toBe(true)
    // 앱 토큰이 섞인 message는 남기지 않는다 — 이름만
    expect(h.logs.some((l) => l.includes('xapp-'))).toBe(false)
  })

  it('연결 실패 로그는 botErrorReason(name:code:data.error)을 쓴다 — err.name만이 아니다', async () => {
    const h = setup()
    class PlatformError extends Error {
      code = 'slack_webapi_platform_error'
      data = { error: 'invalid_auth' }
      constructor() {
        super('An API error occurred: invalid_auth')
        this.name = 'WebAPIPlatformError'
      }
    }
    const client: SocketClient = {
      on: () => {},
      start: async () => {
        throw new PlatformError()
      },
      disconnect: async () => {}
    }

    await h.inbox.start(client)

    expect(h.logs.some((l) => l.includes('WebAPIPlatformError:slack_webapi_platform_error:invalid_auth'))).toBe(
      true
    )
  })

  it('stop은 클라이언트를 끊고, 두 번 불러도 안전하다', async () => {
    const h = setup()
    let disconnects = 0
    const client: SocketClient = {
      on: () => {},
      start: async () => ({}),
      disconnect: async () => void disconnects++
    }
    await h.inbox.start(client)

    await h.inbox.stop()
    await h.inbox.stop()

    expect(disconnects).toBe(1)
  })
})

describe('inboxTargetFor', () => {
  it('appToken·botToken·channelId가 모두 있어야 대상이 된다', () => {
    expect(inboxTargetFor({ appToken: 'xapp', botToken: 'xoxb', channelId: 'C1' })).toEqual({
      channelId: 'C1',
      appToken: 'xapp'
    })
    expect(inboxTargetFor({ appToken: null, botToken: 'xoxb', channelId: 'C1' })).toBeNull()
    expect(inboxTargetFor({ appToken: 'xapp', botToken: null, channelId: 'C1' })).toBeNull()
    expect(inboxTargetFor({ appToken: 'xapp', botToken: 'xoxb', channelId: null })).toBeNull()
  })
})

describe('SlackInboxController — 설정 변경 시 재구성', () => {
  interface FakeSocket {
    channelId: string
    appToken: string
    starts: number
    disconnects: number
  }

  function setupController(): {
    controller: SlackInboxController
    sockets: FakeSocket[]
    quitting: { value: boolean }
    /** 마지막으로 소켓에 넘어간 memberId getter — 재연결 없이 갱신되는지 확인하는 데 쓴다 */
    memberIdOf: () => string | null
  } {
    const sockets: FakeSocket[] = []
    const quitting = { value: false }
    let lastChannelId = ''
    let lastMemberId: () => string | null = () => null
    const deps: SlackInboxControllerDeps = {
      makeDeps: (channelId, memberId) => {
        lastChannelId = channelId
        lastMemberId = memberId
        return {
          channelId,
          memberId,
          lang: () => 'ko' as const,
          resolveSession: () => null,
          write: () => true,
          postNote: async () => {},
          isOwnMessage: () => false,
          log: () => {}
        }
      },
      createClient: (appToken) => {
        const entry: FakeSocket = { channelId: lastChannelId, appToken, starts: 0, disconnects: 0 }
        sockets.push(entry)
        const client: SocketClient = {
          on: () => {},
          start: async () => {
            entry.starts++
            return {}
          },
          disconnect: async () => void entry.disconnects++
        }
        return client
      },
      isQuitting: () => quitting.value
    }
    return {
      controller: new SlackInboxController(deps),
      sockets,
      quitting,
      memberIdOf: () => lastMemberId()
    }
  }

  it('토큰·채널·앱토큰 중 하나라도 없으면 연결하지 않는다', async () => {
    const h = setupController()
    await h.controller.apply({ appToken: null, botToken: 'xoxb', channelId: 'C1', memberId: ME })
    expect(h.sockets).toHaveLength(0)
  })

  it('셋 다 있으면 연결한다', async () => {
    const h = setupController()
    await h.controller.apply({ appToken: 'xapp-1', botToken: 'xoxb-1', channelId: 'C1', memberId: ME })
    expect(h.sockets).toHaveLength(1)
    expect(h.sockets[0]).toMatchObject({ channelId: 'C1', appToken: 'xapp-1', starts: 1 })
  })

  it('봇 모드를 끄면(필드 제거) 기존 소켓을 끊고 새로 열지 않는다', async () => {
    const h = setupController()
    await h.controller.apply({ appToken: 'xapp-1', botToken: 'xoxb-1', channelId: 'C1', memberId: ME })
    await h.controller.apply({ appToken: null, botToken: null, channelId: null, memberId: null })

    expect(h.sockets).toHaveLength(1)
    expect(h.sockets[0].disconnects).toBe(1)
  })

  it('채널이 바뀌면 옛 소켓을 끊고 새 채널로 다시 연다', async () => {
    const h = setupController()
    await h.controller.apply({ appToken: 'xapp-1', botToken: 'xoxb-1', channelId: 'C1', memberId: ME })
    await h.controller.apply({ appToken: 'xapp-1', botToken: 'xoxb-1', channelId: 'C2', memberId: ME })

    expect(h.sockets).toHaveLength(2)
    expect(h.sockets[0].disconnects).toBe(1)
    expect(h.sockets[1]).toMatchObject({ channelId: 'C2', starts: 1 })
  })

  it('같은 설정을 다시 적용해도 재연결하지 않는다', async () => {
    const h = setupController()
    const cfg = { appToken: 'xapp-1', botToken: 'xoxb-1', channelId: 'C1', memberId: ME }
    await h.controller.apply(cfg)
    await h.controller.apply({ ...cfg })

    expect(h.sockets).toHaveLength(1)
    expect(h.sockets[0].disconnects).toBe(0)
  })

  it('종료 중이면 새 소켓을 열지 않는다 — config load가 종료 이후 resolve되는 레이스', async () => {
    const h = setupController()
    h.quitting.value = true
    await h.controller.apply({ appToken: 'xapp-1', botToken: 'xoxb-1', channelId: 'C1', memberId: ME })

    expect(h.sockets).toHaveLength(0)
  })

  it('stop()은 열려 있는 소켓을 끊는다', async () => {
    const h = setupController()
    await h.controller.apply({ appToken: 'xapp-1', botToken: 'xoxb-1', channelId: 'C1', memberId: ME })
    await h.controller.stop()

    expect(h.sockets[0].disconnects).toBe(1)
  })

  it('memberId만 바뀌면 재연결하지 않는다 — 소켓과 무관한 값이다', async () => {
    const h = setupController()
    await h.controller.apply({
      appToken: 'xapp-1',
      botToken: 'xoxb-1',
      channelId: 'C1',
      memberId: 'U-old'
    })
    await h.controller.apply({
      appToken: 'xapp-1',
      botToken: 'xoxb-1',
      channelId: 'C1',
      memberId: 'U-new'
    })

    expect(h.sockets).toHaveLength(1)
    expect(h.sockets[0].disconnects).toBe(0)
  })

  it('재연결하지 않아도 새 memberId가 살아있는 소켓에 반영된다 — 값이 아니라 getter로 넘기는 이유', async () => {
    // 값으로 넘기면 재연결 키(appToken+channelId)가 그대로이므로 이 변경은 영원히 반영되지 않는다.
    const h = setupController()
    await h.controller.apply({
      appToken: 'xapp-1',
      botToken: 'xoxb-1',
      channelId: 'C1',
      memberId: 'U-old'
    })
    expect(h.memberIdOf()).toBe('U-old')

    await h.controller.apply({
      appToken: 'xapp-1',
      botToken: 'xoxb-1',
      channelId: 'C1',
      memberId: 'U-new'
    })

    expect(h.sockets).toHaveLength(1) // 재연결은 없었다
    expect(h.memberIdOf()).toBe('U-new') // 그런데도 새 값이 보인다
  })

  it('봇 모드를 끄면 memberId getter도 null로 수렴한다', async () => {
    const h = setupController()
    await h.controller.apply({
      appToken: 'xapp-1',
      botToken: 'xoxb-1',
      channelId: 'C1',
      memberId: 'U-old'
    })
    await h.controller.apply({ appToken: null, botToken: null, channelId: null, memberId: null })

    expect(h.memberIdOf()).toBeNull()
  })

  it('apply 호출이 겹쳐도(레이스) 순서대로 직렬 처리된다', async () => {
    const h = setupController()
    const p1 = h.controller.apply({ appToken: 'xapp-1', botToken: 'xoxb-1', channelId: 'C1', memberId: ME })
    const p2 = h.controller.apply({ appToken: 'xapp-1', botToken: 'xoxb-1', channelId: 'C2', memberId: ME })
    await Promise.all([p1, p2])

    expect(h.sockets).toHaveLength(2)
    expect(h.sockets[0].disconnects).toBe(1) // C1 소켓은 끊겼다
    expect(h.sockets[1].disconnects).toBe(0) // 최종적으로 C2 소켓만 살아있다
  })
})

describe('chat sessions', () => {
  function chatDeps(over: Partial<SlackInboxDeps> = {}): ReturnType<typeof setup> & {
    delivered: string[]
    answered: Array<{ requestId: string; answer: unknown }>
    setPending: (r: ChatRequest | null) => void
  } {
    const delivered: string[] = []
    const answered: Array<{ requestId: string; answer: unknown }> = []
    let pending: ChatRequest | null = null
    const h = setup({
      isChat: () => true,
      pendingRequest: () => pending,
      deliverChat: async (_id, text) => {
        delivered.push(text)
      },
      answerChat: async (_id, requestId, answer) => {
        answered.push({ requestId, answer })
      },
      ...over
    })
    return { ...h, delivered, answered, setPending: (r) => { pending = r } }
  }

  const form = {
    questions: [
      {
        header: 'F',
        question: 'How?',
        multiSelect: false,
        options: [
          { label: 'A', description: null },
          { label: 'B', description: null }
        ]
      },
      {
        header: 'S',
        question: 'Which?',
        multiSelect: true,
        options: [
          { label: 'X', description: null },
          { label: 'Y', description: null }
        ]
      }
    ]
  }

  it('with no card open, the reply is one chat turn — no Enter, no pty write', async () => {
    const h = chatDeps()
    const c = fakeClient()
    await h.inbox.start(c.client)

    c.emit('message', { ack: async () => {}, event: message({ text: 'do the thing', thread_ts: 'T-live' }) })
    await flush()

    expect(h.delivered).toEqual(['do the thing'])
    expect(h.writes).toEqual([])
  })

  it('a question card: the reply becomes the card’s answers', async () => {
    const h = chatDeps()
    h.setPending({ id: 'q1', kind: 'question', form })
    const c = fakeClient()
    await h.inbox.start(c.client)

    c.emit('message', { ack: async () => {}, event: message({ text: '2 / 1,2', thread_ts: 'T-live' }) })
    await flush()

    expect(h.answered).toEqual([
      {
        requestId: 'q1',
        answer: {
          kind: 'question',
          answers: [
            { picks: [1], other: '' },
            { picks: [0, 1], other: '' }
          ]
        }
      }
    ])
    expect(h.delivered).toEqual([])
  })

  it('a malformed question reply posts the reason and answers nothing', async () => {
    const h = chatDeps()
    h.setPending({ id: 'q1', kind: 'question', form })
    const c = fakeClient()
    await h.inbox.start(c.client)

    c.emit('message', { ack: async () => {}, event: message({ text: '2', thread_ts: 'T-live' }) })
    await flush()

    expect(h.answered).toEqual([])
    // exact ko text of slack.choice.countMismatch (src/core/i18n/messages/ko.ts)
    expect(h.notes.map((n) => n.text)).toEqual([
      "⚠️ 질문이 2개인데 답은 1개입니다. 질문마다 '/'로 구분해 주세요 (예: 1,3 / 2)"
    ])
  })

  it('an approval card: 허용 / 항상 허용 / 거절 decide it; an unknown word posts the hint', async () => {
    const h = chatDeps()
    h.setPending({
      id: 'a1',
      kind: 'approval',
      about: { tool: 'Write', lines: ['p'] },
      decisions: ['accept', 'acceptForSession', 'decline']
    })
    const c = fakeClient()
    await h.inbox.start(c.client)

    c.emit('message', { ack: async () => {}, event: message({ text: '항상 허용', thread_ts: 'T-live', ts: '1' }) })
    await flush()

    expect(h.answered).toEqual([{ requestId: 'a1', answer: { kind: 'approval', decision: 'acceptForSession' } }])

    c.emit('message', { ack: async () => {}, event: message({ text: 'maybe', thread_ts: 'T-live', ts: '2' }) })
    await flush()

    expect(h.answered).toHaveLength(1)
    expect(h.notes.map((n) => n.text)).toEqual(['⚠️ 허용, 항상 허용 또는 거절로 답장해 주세요'])
  })

  it('a refused turn posts the CLI’s reason', async () => {
    const h = chatDeps({
      deliverChat: async () => {
        throw new Error('turn in progress')
      }
    })
    const c = fakeClient()
    await h.inbox.start(c.client)

    c.emit('message', { ack: async () => {}, event: message({ text: 'hi', thread_ts: 'T-live' }) })
    await flush()

    expect(h.notes.map((n) => n.text)).toEqual(['⚠️ CLI가 메시지를 받지 않았습니다: turn in progress'])
  })

  it('a terminal session takes the pty path exactly as before', async () => {
    const h = chatDeps({ isChat: () => false })
    const c = fakeClient()
    await h.inbox.start(c.client)

    c.emit('message', { ack: async () => {}, event: message({ text: 'ls', thread_ts: 'T-live' }) })
    await flush()

    expect(h.writes.map((w) => w.data)).toEqual(['ls'])
    expect(h.delivered).toEqual([])
  })
})

// Final review C1: the SDK's own reconnect is switched off (autoReconnectEnabled: false), because its
// promise was dropped and a failed reconnect ended the Host. SlackInbox reconnects itself, with a backoff,
// and every start it makes ends in a catch.
describe('SlackInbox reconnects itself (final review C1)', () => {
  type Outcome = 'ok' | 'pending' | Error
  interface Built {
    emit(event: string, arg?: unknown): void
    starts: number
    disconnects: number
    resolve(): void
    reject(err: unknown): void
  }
  /** A client factory whose n-th client's start behaves as `outcomes[n]` (the last one repeats). */
  function factory(outcomes: Outcome[]): { next: () => SocketClient; built: Built[] } {
    const built: Built[] = []
    const next = (): SocketClient => {
      const outcome = outcomes[Math.min(built.length, outcomes.length - 1)]
      const listeners = new Map<string, Array<(arg: never) => void>>()
      let resolve = (): void => {}
      let reject = (_err: unknown): void => {}
      const b: Built = {
        emit: (event, arg) => (listeners.get(event) ?? []).forEach((l) => l(arg as never)),
        starts: 0,
        disconnects: 0,
        resolve: () => resolve(),
        reject: (err) => reject(err)
      }
      built.push(b)
      return {
        on: (event, listener) => listeners.set(event, [...(listeners.get(event) ?? []), listener]),
        start: () => {
          b.starts++
          if (outcome === 'ok') return Promise.resolve({})
          if (outcome === 'pending')
            return new Promise((res, rej) => {
              resolve = () => res({})
              reject = rej
            })
          return Promise.reject(outcome)
        },
        disconnect: async () => {
          b.disconnects++
        }
      }
    }
    return { next, built }
  }
  const platformError = (code: string): Error => Object.assign(new Error(`An API error occurred: ${code}`), { name: 'Error', code: 'slack_webapi_platform_error', data: { error: code } })
  const realTick = (): Promise<void> => new Promise((r) => setTimeout(r, 20))

  it('a reconnect whose start rejects neither throws nor leaves an unhandled rejection, and it tries again', async () => {
    const seen: unknown[] = []
    const on = (e: unknown): void => {
      seen.push(e)
    }
    process.on('unhandledRejection', on)
    vi.useFakeTimers()
    try {
      const h = setup()
      const f = factory(['ok', new Error('ECONNRESET'), 'ok'])
      await h.inbox.start(f.next(), f.next)
      f.built[0].emit('disconnected')
      await vi.advanceTimersByTimeAsync(RECONNECT_BASE_MS)
      expect(f.built).toHaveLength(2)
      expect(f.built[1].starts).toBe(1)
      await vi.advanceTimersByTimeAsync(2 * RECONNECT_BASE_MS)
      expect(f.built).toHaveLength(3)
      vi.useRealTimers()
      await realTick()
      expect(seen).toEqual([])
      expect(h.logs.join('\n')).toMatch(/slack socket start failed\(Error\)/)
    } finally {
      vi.useRealTimers()
      process.off('unhandledRejection', on)
    }
  })

  it('the backoff grows with each failure and is capped at five minutes', async () => {
    expect([0, 1, 2, 3].map(reconnectDelayMs)).toEqual([1_000, 2_000, 4_000, 8_000])
    expect(reconnectDelayMs(9)).toBe(RECONNECT_CAP_MS)
    expect(reconnectDelayMs(500)).toBe(RECONNECT_CAP_MS)
    expect(RECONNECT_CAP_MS).toBe(5 * 60_000)
    vi.useFakeTimers()
    try {
      const h = setup()
      const f = factory([new Error('ECONNRESET')])
      await h.inbox.start(f.next(), f.next)
      // Failures 1, 2 and 3 wait 1 s, 2 s and 4 s: one tick short of each, nothing new is built.
      for (const [wait, count] of [[1_000, 2], [2_000, 3], [4_000, 4]] as const) {
        await vi.advanceTimersByTimeAsync(wait - 1)
        expect(f.built).toHaveLength(count - 1)
        await vi.advanceTimersByTimeAsync(1)
        expect(f.built).toHaveLength(count)
      }
    } finally {
      vi.useRealTimers()
    }
  })

  it('a stop while a retry is pending cancels it: no socket is built afterwards', async () => {
    vi.useFakeTimers()
    try {
      const h = setup()
      const f = factory(['ok'])
      await h.inbox.start(f.next(), f.next)
      f.built[0].emit('disconnected')
      expect(h.logs.join('\n')).toMatch(/slack socket reconnecting in 1 s/)
      await h.inbox.stop()
      await vi.advanceTimersByTimeAsync(RECONNECT_CAP_MS * 2)
      expect(f.built).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('a start that resolves after a stop is closed, and its messages reach nobody', async () => {
    const h = setup()
    const f = factory(['pending'])
    const started = h.inbox.start(f.next(), f.next)
    await h.inbox.stop()
    expect(f.built[0].disconnects).toBe(1)
    f.built[0].resolve()
    await started
    await flush()
    expect(f.built[0].disconnects).toBe(2)
    f.built[0].emit('message', { ack: async () => {}, event: message() })
    await flush()
    expect(h.writes).toEqual([])
  })

  it('invalid_auth stops the retries and says so, until the config is applied again', async () => {
    vi.useFakeTimers()
    try {
      const sockets: Built[] = []
      const f = factory(['ok', platformError('invalid_auth'), 'ok'])
      const logs: string[] = []
      const controller = new SlackInboxController({
        makeDeps: (channelId, memberId) => ({ ...setup().deps, channelId, memberId, log: (m) => logs.push(m) }),
        createClient: () => {
          const c = f.next()
          sockets.push(f.built[f.built.length - 1])
          return c
        },
        isQuitting: () => false
      })
      const cfg = { appToken: 'xapp-1', botToken: 'xoxb-1', channelId: 'C1', memberId: ME }
      await controller.apply(cfg)
      sockets[0].emit('disconnected')
      await vi.advanceTimersByTimeAsync(RECONNECT_BASE_MS)
      expect(sockets).toHaveLength(2)
      await vi.advanceTimersByTimeAsync(RECONNECT_CAP_MS * 3)
      expect(sockets).toHaveLength(2)
      expect(logs.join('\n')).toMatch(/invalid_auth.*not retrying until the Slack settings are applied again/)
      // slack-reload (or a settings save) with the same token builds it again.
      await controller.apply({ ...cfg })
      expect(sockets).toHaveLength(3)
      expect(sockets[2].starts).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('the controller does not hold a stop behind a start that is still retrying', async () => {
    const f = factory(['pending'])
    const controller = new SlackInboxController({
      makeDeps: (channelId, memberId) => ({ ...setup().deps, channelId, memberId }),
      createClient: () => f.next(),
      isQuitting: () => false
    })
    await controller.apply({ appToken: 'xapp-1', botToken: 'xoxb-1', channelId: 'C1', memberId: ME })
    await controller.stop()
    expect(f.built[0].disconnects).toBe(1)
    f.built[0].resolve()
    await flush()
    await flush()
    expect(f.built[0].disconnects).toBe(2)
  })
})

// Release step 5: a reply in an Antigravity or OpenCode session's thread goes only through the Host's agentInput, which
// types it only while the agent is free. An Enter at the agent's prompt would approve it (spec §2), so the reply never
// takes the pty, choice-key or card-answer routes, whatever they would offer.
describe('agent sessions (release step 5)', () => {
  function agentDeps(answer: AgentInputResult | (() => Promise<AgentInputResult>), over: Partial<SlackInboxDeps> = {}) {
    const delivered: Array<[string, string]> = []
    const answered: unknown[] = []
    const chatTurns: string[] = []
    const h = setup({
      isAgent: (id) => id === 's-1',
      deliverAgent: async (id, text) => {
        delivered.push([id, text])
        return typeof answer === 'function' ? answer() : answer
      },
      // What the other routes would offer this session: an open card, a choice screen, a chat turn
      isChat: () => true,
      pendingRequest: () => ({ id: 'a1', kind: 'approval', about: { tool: 'Bash', lines: ['rm -rf x'] }, decisions: ['accept', 'decline'] }),
      answerChat: async (_id, requestId, a) => {
        answered.push({ requestId, a })
      },
      deliverChat: async (_id, text) => {
        chatTurns.push(text)
      },
      pendingChoiceShape: () => [{ multiSelect: false, optionCount: 2 }],
      ...over
    })
    return { ...h, delivered, answered, chatTurns }
  }
  const NOT_TYPED = '입력하지 않았습니다: 세션이 일하는 중이거나 확인을 기다리고 있습니다. 확인은 앱에서 해 주세요.'
  const TYPED_NOT_SENT = '입력칸에 넣었지만 보내지 않았습니다: 그사이 확인 창이 떴거나 세션이 바빠졌습니다. 앱에서 확인해 주세요.'
  const ENDED = '⚠️ 이 세션은 종료되어 입력을 전달하지 못했습니다'

  it('a reply is typed only through deliverAgent: no pty write, no Enter, no key, no card answer, no chat turn, no note', async () => {
    vi.useFakeTimers()
    try {
      const h = agentDeps({ ok: true })
      const c = fakeClient()
      await h.inbox.start(c.client)
      c.emit('message', { ack: async () => {}, event: message({ text: 'run the tests' }) })
      await vi.advanceTimersByTimeAsync(10_000)
      expect(h.delivered).toEqual([['s-1', 'run the tests']])
      expect(h.writes).toEqual([])
      expect(h.answered).toEqual([])
      expect(h.chatTurns).toEqual([])
      expect(h.notes).toEqual([])
      expect(h.logs.join('\n')).not.toContain('run the tests')
    } finally {
      vi.useRealTimers()
    }
  })

  // Review Focus 3.
  it('a reply the agent is not free for is not typed and the thread is told: 1, y and allow answer nothing, an empty line is dropped', async () => {
    const h = agentDeps({ ok: false, code: 'BUSY', reason: 'prompt' })
    const c = fakeClient()
    await h.inbox.start(c.client)
    for (const [i, text] of ['1', 'y', 'allow', '', '   '].entries()) c.emit('message', { ack: async () => {}, event: message({ text, ts: `9.${i}` }) })
    await flush()
    expect(h.delivered.map(([, t]) => t)).toEqual(['1', 'y', 'allow'])
    expect(h.answered).toEqual([])
    expect(h.chatTurns).toEqual([])
    expect(h.writes).toEqual([])
    expect(h.notes).toEqual([1, 2, 3].map(() => ({ threadTs: 'T-live', text: NOT_TYPED })))
  })

  // Task 1's `typed: true`: the text sits in the agent's input box with its Enter withheld, so "not typed" would be false.
  it('typed but not sent says so, not "not typed"', async () => {
    const answers: AgentInputResult[] = [
      { ok: false, code: 'BUSY', reason: 'prompt', typed: true },
      { ok: false, code: 'ENDED', typed: true }
    ]
    const h = agentDeps(async () => answers.shift()!)
    const c = fakeClient()
    await h.inbox.start(c.client)
    c.emit('message', { ack: async () => {}, event: message({ text: 'a', ts: '9.1' }) })
    c.emit('message', { ack: async () => {}, event: message({ text: 'b', ts: '9.2' }) })
    await flush()
    expect(h.notes.map((n) => n.text)).toEqual([TYPED_NOT_SENT, TYPED_NOT_SENT])
  })

  it('a reply to an ended or unknown agent session gets the session-ended note', async () => {
    const answers: AgentInputResult[] = [{ ok: false, code: 'ENDED' }, { ok: false, code: 'NOT_FOUND' }]
    const h = agentDeps(async () => answers.shift()!)
    const c = fakeClient()
    await h.inbox.start(c.client)
    c.emit('message', { ack: async () => {}, event: message({ text: 'a', ts: '9.1' }) })
    c.emit('message', { ack: async () => {}, event: message({ text: 'b', ts: '9.2' }) })
    await flush()
    expect(h.notes.map((n) => n.text)).toEqual([ENDED, ENDED])
  })

  it('a route that throws, finds nothing to type, or is missing is told as not delivered, never typed some other way', async () => {
    const thrown = agentDeps(async () => {
      throw new Error('the Host went away')
    })
    const empty = agentDeps({ ok: false, code: 'EMPTY' })
    const missing = agentDeps({ ok: true }, { deliverAgent: undefined })
    for (const h of [thrown, empty, missing]) {
      const c = fakeClient()
      await h.inbox.start(c.client)
      c.emit('message', { ack: async () => {}, event: message({ text: 'go on' }) })
      await flush()
      expect(h.notes.map((n) => n.text)).toEqual(['⚠️ 입력을 전달하지 못했습니다'])
      expect(h.writes).toEqual([])
      expect(h.answered).toEqual([])
      expect(h.chatTurns).toEqual([])
    }
    expect(thrown.logs.join('\n')).toMatch(/slack agent reply failed\(Error\) session=s-1/)
  })
})
