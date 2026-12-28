// A stand-in for React's hooks, for tests that press what a component draws: this suite has no DOM, so the component is called
// as a function and what it returned is searched. Effects run after each call whose dependencies changed, as React's do.
//
//   vi.mock('react', async (real) => ({ ...(await real<typeof import('react')>()), ...(await import('../lib/testHooks')).hooks }))
import type React from 'react'

let slots: unknown[] = []
let at = 0
let effects: Array<{ run: () => unknown; deps?: unknown[] }> = []
let mounted: Array<{ deps?: unknown[]; cleanup: unknown }> = []

const slot = <T,>(init: () => T): number => {
  const k = at++
  if (!(k in slots)) slots[k] = init()
  return k
}

export const hooks = {
  useState<T>(init: T | (() => T)): [T, (v: T | ((old: T) => T)) => void] {
    const k = slot(() => (typeof init === 'function' ? (init as () => T)() : init))
    return [slots[k] as T, (v) => void (slots[k] = typeof v === 'function' ? (v as (old: T) => T)(slots[k] as T) : v)]
  },
  useEffect(run: () => unknown, deps?: unknown[]): void {
    effects.push({ run, deps })
  },
  useRef<T>(init: T): { current: T } {
    return slots[slot(() => ({ current: init }))] as { current: T }
  }
}

/** Forgets the component drawn so far. */
export function unmount(): void {
  slots = []
  mounted = []
}

export function draw<R>(component: () => R): R {
  at = 0
  effects = []
  const out = component()
  effects.forEach((e, k) => {
    const last = mounted[k]
    if (last !== undefined && e.deps !== undefined && last.deps !== undefined && e.deps.every((d, j) => Object.is(d, last.deps![j]))) return
    if (typeof last?.cleanup === 'function') (last.cleanup as () => void)()
    mounted[k] = { deps: e.deps, cleanup: e.run() }
  })
  return out
}

export type El = React.ReactElement<Record<string, unknown>>
/** Every element of what was drawn, the ones inside the others included. A component's own elements are not: it is not called. */
export function elements(node: unknown): El[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (node === null || typeof node !== 'object' || !('props' in node)) return []
  const el = node as El
  return [el, ...elements(el.props.children)]
}

export const settle = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await Promise.resolve()
}
