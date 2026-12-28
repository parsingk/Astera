// The debugging protocol, as far as the app check speaks it: one connection to one page, one web view or the main process.
export async function connect(url) {
  const ws = new WebSocket(url)
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true })
    ws.addEventListener('error', () => reject(new Error(`no debugging connection to ${url}`)), { once: true })
  })
  const waiting = new Map()
  const heard = new Map()
  let id = 0
  const c = { closed: false }
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data)
    if (m.id !== undefined) {
      const w = waiting.get(m.id)
      waiting.delete(m.id)
      if (m.error) w?.reject(new Error(`${w.method}: ${m.error.message}`))
      else w?.resolve(m.result)
    } else for (const fn of heard.get(m.method) ?? []) fn(m.params)
  })
  ws.addEventListener('close', () => {
    c.closed = true
    for (const w of waiting.values()) w.reject(new Error(`${w.method}: the page is gone`))
    waiting.clear()
  })
  c.send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      if (c.closed) return reject(new Error(`${method}: the page is gone`))
      waiting.set(++id, { method, resolve, reject })
      ws.send(JSON.stringify({ id, method, params }))
    })
  c.on = (method, fn) => void heard.set(method, [...(heard.get(method) ?? []), fn])
  /** The value of an expression, waited for when it is a promise. An error of the page's is this call's. */
  c.ev = async (expression, more = {}) => {
    const r = await c.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true, ...more })
    if (r.exceptionDetails) throw new Error(`in the page: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}\n  of ${expression.slice(0, 300)}`)
    return r.result.value
  }
  c.close = () => ws.close()
  return c
}
