// A fixture SonarQube for the check's tests: an HTTP server on 127.0.0.1 that answers each path from a table and records
// every request it gets (method, path, query and the authorization header), so a test can say what the check asked.
import http from 'node:http'
import type { AddressInfo } from 'node:net'

export interface FixtureAnswer {
  status?: number
  json?: unknown
  text?: string
  headers?: Record<string, string>
  /** Never answer: the request stays open until the client gives up or the fixture closes. */
  hang?: boolean
}
export type FixtureRoute = (query: Record<string, string>, headers: http.IncomingHttpHeaders) => FixtureAnswer
export interface FixtureRequest {
  method: string
  path: string
  query: Record<string, string>
  authorization: string | undefined
}

/** Starts the fixture; a path with no route answers 404 as SonarQube does. `prefix` is a context path (`/sonar`). */
export async function fixtureSonar(routes: Record<string, FixtureRoute>, prefix = ''): Promise<{ url: string; requests: FixtureRequest[]; close: () => Promise<void> }> {
  const requests: FixtureRequest[] = []
  const server = http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1')
    const query = Object.fromEntries(u.searchParams)
    requests.push({ method: req.method ?? '', path: u.pathname, query, authorization: req.headers.authorization })
    const route = u.pathname.startsWith(`${prefix}/`) ? routes[u.pathname.slice(prefix.length)] : undefined
    const answer: FixtureAnswer = route === undefined ? { status: 404, json: { errors: [{ msg: `Unknown url : ${u.pathname}` }] } } : route(query, req.headers)
    if (answer.hang === true) return
    const body = answer.json !== undefined ? JSON.stringify(answer.json) : (answer.text ?? '')
    const type = answer.json !== undefined ? 'application/json' : 'text/plain'
    res.writeHead(answer.status ?? 200, { 'content-type': type, ...answer.headers })
    res.end(body)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${port}${prefix}`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      })
  }
}

/** A port on 127.0.0.1 nothing listens on: one the system gave out a moment ago and that was closed again. */
export async function closedPort(): Promise<number> {
  const server = http.createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return port
}
