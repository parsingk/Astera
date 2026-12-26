// Whether this computer reaches what its agents and its projects need (remote logs and diagnosis design §5.9): a
// connection and a TLS handshake with the address's name, closed at once. No request is made, so nothing of a person, an
// account or a project is sent. Asked only when a person opens a remote's detail, presses 다시 점검 there, or runs
// `astera runtime diagnose`; `astera runtime status` never does.
import https from 'node:https'
import path from 'node:path'
import type { TLSSocket } from 'node:tls'
import { parseGitHubRemote } from '../github/remote'
import type { StatusCheck } from './statusChecks'

/** The whole try, the name's lookup in it: a name server that never answers must not hold the asker. */
export const TRY_MS = 5_000
const CLAUDE = 'api.anthropic.com'
/** Which one Codex talks to depends on how the account signed in, and that is in a file Astera does not open. */
const CODEX = ['api.openai.com', 'chatgpt.com'] as const
const GITHUB = 'github.com'

/** Whether `host` answers a TLS handshake on 443. Its certificate is not judged: a company's own proxy signs with its own,
 *  and each agent's CLI has its own rules for that. `HTTPS_PROXY` and `NO_PROXY` count, as they do for the agents. */
export function tryAddress(host: string, o: { env: NodeJS.ProcessEnv; timeoutMs?: number; port?: number }): Promise<boolean> {
  return new Promise((resolve) => {
    const agent = new https.Agent({ proxyEnv: o.env })
    let req: ReturnType<typeof https.request> | null = null
    const end = (reached: boolean): void => {
      clearTimeout(timer)
      req?.destroy()
      agent.destroy()
      resolve(reached)
    }
    const timer = setTimeout(() => end(false), o.timeoutMs ?? TRY_MS)
    try {
      // Never sent: without end() or a write the request's head stays here, and the socket goes once it is secure
      req = https.request({ host, port: o.port ?? 443, servername: host, agent, rejectUnauthorized: false })
      req.on('error', () => end(false))
      req.on('socket', (socket) => {
        const s = socket as TLSSocket
        // Through a proxy it comes with its handshake done; else it is about to begin
        if (s.getPeerFinished() !== undefined) end(true)
        else s.once('secureConnect', () => end(true))
      })
    } catch {
      end(false)
    }
  })
}

export type InternetCheck = Omit<StatusCheck, 'id'> & { id: 'network' }

export async function internetChecks(d: {
  /** The providers that have an account here which talks to the provider's own address (signIns.ts `elsewhere`). */
  providers: { claude: boolean; codex: boolean }
  /** A registered project has a remote on github.com. */
  github: boolean
  tryAddress(host: string): Promise<boolean>
}): Promise<InternetCheck[]> {
  const hosts = [...(d.providers.claude ? [CLAUDE] : []), ...(d.providers.codex ? CODEX : []), ...(d.github ? [GITHUB] : [])]
  if (hosts.length === 0) return [{ id: 'network', status: 'skipped', message: 'no account and no GitHub project here needs an address Astera knows' }]
  const reached = new Map(await Promise.all(hosts.map(async (h) => [h, await d.tryAddress(h).catch(() => false)] as const)))
  const down = (h: string): boolean => reached.get(h) === false
  const out: InternetCheck[] = []
  const fix = 'open the way to it on this network, or set HTTPS_PROXY where the Host starts'
  if (down(CLAUDE))
    out.push({ id: 'network', status: 'fail', message: `${CLAUDE} could not be reached, so Claude agents cannot work`, fix, code: 'network.agent', params: { host: CLAUDE, agent: 'Claude' } })
  const codex = CODEX.filter(down)
  if (codex.length > 0) {
    const host = codex.join(', ')
    const all = codex.length === CODEX.length
    out.push({
      id: 'network',
      status: all ? 'fail' : 'warn',
      message: `${host} could not be reached, so Codex agents ${all ? 'cannot' : 'may not'} work`,
      fix,
      code: all ? 'network.agent' : 'network.agentSome',
      params: { host, agent: 'Codex' }
    })
  }
  if (down(GITHUB)) out.push({ id: 'network', status: 'warn', message: `${GITHUB} could not be reached, so pushes and pull requests fail`, fix, code: 'network.github', params: { host: GITHUB } })
  return out.length > 0 ? out : [{ id: 'network', status: 'ok', message: `reached: ${hosts.join(', ')}` }]
}

/** Whether one of the projects at `roots` has a remote on github.com, by its repository's own config file. */
export async function projectOnGitHub(roots: readonly string[], readText: (p: string) => Promise<string | null>): Promise<boolean> {
  for (const root of roots) {
    const config = await readText(path.join(root, '.git', 'config')).catch(() => null)
    for (const m of (config ?? '').matchAll(/^[ \t]*url[ \t]*=[ \t]*(\S+)[ \t]*$/gm)) if (parseGitHubRemote(m[1])?.host === GITHUB) return true
  }
  return false
}

/** `fn`, whose calls made while one runs get that one's answer. */
export function shareTry<T>(fn: () => Promise<T>): () => Promise<T> {
  let running: Promise<T> | null = null
  return () => (running ??= fn().finally(() => (running = null)))
}
