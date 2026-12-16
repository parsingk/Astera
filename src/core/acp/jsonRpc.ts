// JSON-RPC 2.0 over lines: one JSON object per line, both directions. Just the framing the ACP client
// needs (spec 3.3): numeric request ids from 1, responses matched by String(id) because some agents echo
// a number as a string, and a line that is not JSON skipped instead of breaking the stream.

export interface LineTransport {
  write(line: string): void
  onLine(cb: (line: string) => void): void
}

export class JsonRpcError extends Error {
  constructor(public code: number, message: string, public data?: unknown) {
    super(message)
    this.name = 'JsonRpcError'
  }
}

export class JsonRpcTimeout extends Error {
  constructor(method: string, ms: number) {
    super(`${method} did not answer within ${ms} ms`)
    this.name = 'JsonRpcTimeout'
  }
}

/** The ACP callers' limits (S5): the longest line read, requests waiting for an answer, requests of the other side in flight. */
export const JSONRPC_LINE_MAX_CHARS = 8 * 1024 * 1024
export const JSONRPC_PENDING_MAX = 64
export const JSONRPC_INCOMING_MAX = 16

/** A request refused because maxPending requests already wait for an answer; nothing was written. */
export class JsonRpcLimit extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'JsonRpcLimit'
  }
}

export interface JsonRpcPeerOptions {
  log?(m: string): void
  /** Requests waiting for an answer; one more rejects with JsonRpcLimit. Unset means no limit. */
  maxPending?: number
  /** Requests of the other side being handled; one more is answered -32603. Unset means no limit. */
  maxIncoming?: number
  /** A longer line is not parsed. Unset means no limit. */
  maxLineChars?: number
  onViolation?(v: { kind: 'oversize'; chars: number }): void
}

/** What the other side answered a request: its result or its error. */
export type JsonRpcAnswer = { result: unknown } | { error: JsonRpcError }

export interface JsonRpcRequestOptions {
  timeoutMs?: number
  /** Runs synchronously as the answer's line is read: before the request's promise settles and before any later line, even
   *  one of the same read, is handled. Whatever must hold for the other side's next message is set here (S5 Task 3: the end
   *  of a session/load replay). A throw is logged; the request settles as it would have. Not called on a timeout or a close. */
  onAnswer?(a: JsonRpcAnswer): void
}

export interface JsonRpcPeer {
  request<T = unknown>(method: string, params: unknown, o?: JsonRpcRequestOptions): Promise<T>
  notify(method: string, params: unknown): void
  /** One handler for the other side's requests, given the request's id as sent. Throw JsonRpcError to answer with that error;
   *  any other throw answers -32603. */
  onRequest(h: (method: string, params: unknown, id: string | number) => Promise<unknown> | unknown): void
  onNotification(h: (method: string, params: unknown) => void): void
  /** Rejects every pending request with `reason`; a later request rejects at once. Idempotent. */
  close(reason: string): void
}

interface Pending {
  method: string
  resolve(v: unknown): void
  reject(e: Error): void
  timer: NodeJS.Timeout | null
  onAnswer?(a: JsonRpcAnswer): void
}

const METHOD_NOT_FOUND = -32601
const INTERNAL_ERROR = -32603
const INVALID_REQUEST = -32600
/** How many answered ids are remembered to tell a duplicate response from an unknown one. */
const ANSWERED_KEPT = 256

export function createJsonRpcPeer(t: LineTransport, o: JsonRpcPeerOptions = {}): JsonRpcPeer {
  const pending = new Map<string, Pending>()
  const answered = new Set<string>()
  let incoming = 0
  let nextId = 1
  let closedReason: string | null = null
  let requestHandler: (method: string, params: unknown, id: string | number) => Promise<unknown> | unknown = () => {
    throw new JsonRpcError(METHOD_NOT_FOUND, 'method not found')
  }
  let notificationHandler: (method: string, params: unknown) => void = () => {}

  const send = (msg: Record<string, unknown>): void => t.write(JSON.stringify({ jsonrpc: '2.0', ...msg }))

  const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))

  const answer = async (id: string | number, method: string, params: unknown): Promise<void> => {
    incoming++
    try {
      const result = await requestHandler(method, params, id)
      send({ id, result: result ?? null })
    } catch (e) {
      if (e instanceof JsonRpcError) send({ id, error: { code: e.code, message: e.message, ...(e.data !== undefined ? { data: e.data } : {}) } })
      else send({ id, error: { code: INTERNAL_ERROR, message: e instanceof Error ? e.message : 'internal error' } })
    } finally {
      incoming--
    }
  }

  // The other side's lines arrive on the driver's thread (the Host's own): nothing they cause may escape the line
  // callback, neither a handler's throw nor a send that fails, in the answer or in the error answer after it (final fix
  // wave D1)
  const answerSafely = (id: string | number, method: string, params: unknown): void => {
    answer(id, method, params).catch((e: unknown) => o.log?.(`could not answer ${method.slice(0, 60)}: ${messageOf(e)}`))
  }

  const remember = (key: string): void => {
    answered.add(key)
    if (answered.size > ANSWERED_KEPT) answered.delete(answered.values().next().value as string)
  }

  const safely = (f: () => void, method: string): void => {
    try {
      f()
    } catch (e) {
      o.log?.(`could not answer ${method.slice(0, 60)}: ${messageOf(e)}`)
    }
  }

  t.onLine((line) => {
    if (o.maxLineChars !== undefined && line.length > o.maxLineChars) {
      o.log?.(`dropped a line of ${line.length} characters`)
      o.onViolation?.({ kind: 'oversize', chars: line.length })
      return
    }
    let msg: unknown
    try {
      msg = JSON.parse(line)
    } catch {
      msg = undefined
    }
    if (typeof msg !== 'object' || msg === null || Array.isArray(msg)) {
      o.log?.('ignored a line that is not JSON')
      return
    }
    const m = msg as Record<string, unknown>
    const hasId = m.id !== undefined && m.id !== null
    if (typeof m.method === 'string') {
      if (hasId) {
        if (typeof m.id !== 'string' && typeof m.id !== 'number') {
          safely(() => send({ id: null, error: { code: INVALID_REQUEST, message: 'invalid request id' } }), m.method)
        } else if (o.maxIncoming !== undefined && incoming >= o.maxIncoming) {
          safely(() => send({ id: m.id, error: { code: INTERNAL_ERROR, message: 'too many requests in flight' } }), m.method)
        } else answerSafely(m.id, m.method, m.params)
      } else {
        try {
          notificationHandler(m.method, m.params)
        } catch (e) {
          o.log?.(`a ${m.method.slice(0, 60)} notification could not be handled: ${messageOf(e)}`)
        }
      }
      return
    }
    if (!hasId) return
    const key = String(m.id)
    const p = pending.get(key)
    if (!p) {
      o.log?.(answered.has(key) ? `duplicate response to ${key.slice(0, 40)}` : `response to unknown id ${key.slice(0, 40)}`)
      return
    }
    pending.delete(key)
    remember(key)
    if (p.timer) clearTimeout(p.timer)
    const err = m.error
    let answer: JsonRpcAnswer
    if (typeof err === 'object' && err !== null) {
      const e = err as Record<string, unknown>
      answer = { error: new JsonRpcError(typeof e.code === 'number' ? e.code : INTERNAL_ERROR, typeof e.message === 'string' ? e.message : 'error', e.data) }
    } else answer = { result: m.result }
    if (p.onAnswer) {
      try {
        p.onAnswer(answer)
      } catch (e) {
        o.log?.(`onAnswer of ${p.method.slice(0, 60)} failed: ${messageOf(e)}`)
      }
    }
    if ('error' in answer) p.reject(answer.error)
    else p.resolve(answer.result)
  })

  return {
    request<T = unknown>(method: string, params: unknown, opts?: JsonRpcRequestOptions): Promise<T> {
      if (closedReason !== null) return Promise.reject(new Error(closedReason))
      if (o.maxPending !== undefined && pending.size >= o.maxPending) return Promise.reject(new JsonRpcLimit(`${method} refused: ${pending.size} requests already wait for an answer`))
      const id = nextId++
      return new Promise<T>((resolve, reject) => {
        const key = String(id)
        const timer =
          opts?.timeoutMs === undefined
            ? null
            : setTimeout(() => {
                pending.delete(key)
                reject(new JsonRpcTimeout(method, opts.timeoutMs as number))
              }, opts.timeoutMs)
        pending.set(key, { method, resolve: resolve as (v: unknown) => void, reject, timer, onAnswer: opts?.onAnswer })
        try {
          send({ id, method, params })
        } catch (e) {
          pending.delete(key)
          if (timer) clearTimeout(timer)
          reject(e instanceof Error ? e : new Error(String(e)))
        }
      })
    },
    notify: (method, params) => send({ method, params }),
    onRequest: (h) => {
      requestHandler = h
    },
    onNotification: (h) => {
      notificationHandler = h
    },
    close(reason) {
      if (closedReason !== null) return
      closedReason = reason
      for (const p of pending.values()) {
        if (p.timer) clearTimeout(p.timer)
        p.reject(new Error(reason))
      }
      pending.clear()
    }
  }
}
