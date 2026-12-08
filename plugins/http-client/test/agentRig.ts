// A test rig for the HTTP client's agent tools: the plugin's storage holding a project's collections and environments as
// the panel keeps them, a fake broker (`ctx.net`) that records what it was handed, and the calls agents make.
import { loadUi } from './loadUi'

const ui = loadUi(['lib/request.js', 'lib/mask.js', 'lib/store.js'])

export const ROOT = 'C:\\Work\\shop'
export const A = 'https://api.example.com'
export const B = 'https://other.example.com'
export const L = 'http://localhost:3000'

export const call = (over: Record<string, unknown> = {}) => ({
  id: 'call-1',
  effect: 'read',
  approveBy: null,
  project: { root: ROOT, name: 'shop' },
  agent: { session: 'ses-1', name: 'backend-fix', vendor: 'claude' },
  ...over
})

export const draft = (over: Record<string, unknown> = {}) => ({ method: 'GET', url: '', params: [], headers: [], bodyKind: 'none', body: '', timeoutS: 30, ...over })

export interface Saved {
  name: string
  requests: Array<{ name: string; draft: Record<string, unknown> }>
}

/** The storage as the panel writes it for project ROOT, and the allowances agents use. */
export function storeWith(o: { collections?: Saved[]; environments?: Array<{ name: string; vars: Array<{ name: string; value: string }> }>; allowed?: unknown[] } = {}) {
  const K = ui.store.keys(ui.store.projectKey(ROOT))
  const kept: Record<string, unknown> = {}
  if (o.collections) {
    kept[K.collections] = o.collections.map((c, i) => ({ id: `c${i}`, name: c.name }))
    o.collections.forEach((c, i) => {
      kept[K.collection(`c${i}`)] = { v: 1, id: `c${i}`, name: c.name, requests: c.requests.map((r, j) => ({ id: `r${j}`, name: r.name, draft: r.draft })) }
    })
  }
  if (o.environments) kept[K.environments] = o.environments.map((e, i) => ({ id: `e${i}`, name: e.name, vars: e.vars }))
  if (o.allowed) kept['agents:origins'] = o.allowed
  return {
    kept,
    get: async (k: string) => kept[k],
    set: async (k: string, v: unknown) => void (kept[k] = v),
    delete: async (k: string) => void delete kept[k],
    keys: async () => Object.keys(kept)
  }
}

export interface NetCall {
  req: { method: string; url: string; headers: Record<string, string>; body?: string; timeoutMs?: number }
  options?: { signal?: AbortSignal; origins?: string[] }
}

/** A broker that records each request and answers with `answer`, or throws what it returns as an Error. */
export function fakeNet(o: { held?: unknown[]; secrets?: unknown[]; answer?: (c: NetCall) => unknown } = {}) {
  const seen: NetCall[] = []
  return {
    seen,
    origins: async () => o.held ?? [{ origin: A, access: 'send', private: false, grantedAt: 5 }],
    secrets: async () => o.secrets ?? [],
    request: async (req: NetCall['req'], options?: NetCall['options']) => {
      const c = { req, ...(options ? { options } : {}) }
      seen.push(c)
      const a = o.answer ? o.answer(c) : { status: 200, headers: { 'content-type': 'application/json' }, body: '{"ok":true}', bodyEncoding: 'text', ms: 12 }
      if (a instanceof Error) throw a
      return a
    }
  }
}

export const allowA = [{ origin: A, private: false, grantedAt: 5 }]
