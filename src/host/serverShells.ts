// The Host's server shells (server terminal and Git writes design, Part 1): a shell a paired computer opened in one of
// this Host's projects. Each is a pty of kind `shell` in the registry, noted with the pairing that opened it, so the
// link's subscribe gate lets that pairing alone read it and no local app is told of it (host/ptyHost.ts). Nothing typed
// into one is logged.
import { randomUUID } from 'node:crypto'
import type { ShellSpawn } from '../core/terminal/shell'
import { SERVER_SHELLS_PER_PAIRING, type ServerShellHeld, type ServerShellRow, type ServerShellsEvery, type ServerShellsPort } from '../core/remote/serverShells'
import type { PtyRegistry } from './registry'

type Held = { id: string; owner: string; ptyId: string; projectId: string; title: string }

export function createServerShells(d: {
  ptys: Pick<PtyRegistry, 'open' | 'write' | 'resizeFor' | 'kill' | 'list' | 'exitCodeOf'>
  /** The shell to start (core/remote/serverShells.ts loginShellSpawn). */
  spawn: () => Promise<ShellSpawn>
  /** The environment it starts from: the Host's worker base (core/host/spawn.ts hostWorkerBaseEnv). */
  env: () => NodeJS.ProcessEnv
  log: (m: string) => void
  newId?: () => string
}): ServerShellsPort & ServerShellsEvery {
  const newId = d.newId ?? randomUUID
  /** In the order they were opened. */
  const held = new Map<string, Held>()

  /** How the registry has it now: null once it no longer keeps the pty (it is then forgotten here too). */
  const stateOf = (h: Held): { alive: boolean; exitCode: number | null } | null => {
    const entry = d.ptys.list().find((e) => e.id === h.ptyId)
    if (!entry) return null
    return { alive: entry.alive, exitCode: entry.alive ? null : (d.ptys.exitCodeOf(h.ptyId)?.code ?? null) }
  }
  const mine = (owner: string, id: string): Held | null => {
    const h = held.get(id)
    return h && h.owner === owner ? h : null
  }
  const liveOf = (owner: string): number => [...held.values()].filter((h) => h.owner === owner && stateOf(h)?.alive === true).length

  const endAndForget = (h: Held): void => {
    if (stateOf(h)?.alive === true) d.ptys.kill(h.ptyId)
    held.delete(h.id)
  }

  return {
    async open(o) {
      if (liveOf(o.owner) >= SERVER_SHELLS_PER_PAIRING)
        return { ok: false, code: 'RUNTIME_BUSY', message: `at most ${SERVER_SHELLS_PER_PAIRING} terminals per pairing on this server` }
      let shell: ShellSpawn
      try {
        shell = await d.spawn()
      } catch (e) {
        return { ok: false, code: 'SPAWN_FAILED', message: e instanceof Error ? e.message : String(e) }
      }
      const key = newId()
      const h: Held = { id: `sh_${key}`, owner: o.owner, ptyId: `shell-${key}`, projectId: o.projectId, title: o.title }
      const opened = d.ptys.open({
        id: h.ptyId,
        file: shell.file,
        args: shell.args,
        opts: { cwd: o.root, cols: o.cols, rows: o.rows, env: { ...d.env(), TERM: 'xterm-256color' } },
        meta: { kind: 'shell', id: h.id, restore: { owner: h.owner, projectId: h.projectId, title: h.title } }
      })
      if (!opened.ok) return { ok: false, code: 'SPAWN_FAILED', message: opened.error }
      held.set(h.id, h)
      return { ok: true, row: { id: h.id, ptyId: h.ptyId, projectId: h.projectId, title: h.title, alive: true, exitCode: null } }
    },
    list(owner) {
      const rows: ServerShellRow[] = []
      for (const h of [...held.values()]) {
        if (h.owner !== owner) continue
        const st = stateOf(h)
        if (!st) {
          held.delete(h.id)
          continue
        }
        rows.push({ id: h.id, ptyId: h.ptyId, projectId: h.projectId, title: h.title, ...st })
      }
      return rows
    },
    input(owner, id, data) {
      const h = mine(owner, id)
      if (!h) return 'not-found'
      if (stateOf(h)?.alive !== true) return 'ended'
      d.ptys.write(h.ptyId, data, { person: true, side: `controller:${owner}` })
      return 'ok'
    },
    resize(owner, id, cols, rows) {
      const h = mine(owner, id)
      if (!h) return 'not-found'
      if (stateOf(h)?.alive !== true) return 'ended'
      d.ptys.resizeFor(h.ptyId, `controller:${owner}`, cols, rows, { free: true })
      return 'ok'
    },
    close(owner, id) {
      const h = mine(owner, id)
      if (!h) return false
      endAndForget(h)
      return true
    },
    endAllOf(owner) {
      const of = [...held.values()].filter((h) => h.owner === owner)
      for (const h of of) endAndForget(h)
      if (of.length > 0) d.log(`server terminals: ${of.length} of a revoked pairing ended`)
      return of.length
    },
    all() {
      const rows: ServerShellHeld[] = []
      for (const h of held.values()) if (stateOf(h)?.alive === true) rows.push({ id: h.id, owner: h.owner, ptyId: h.ptyId, title: h.title })
      return rows
    },
    endEvery() {
      const live = [...held.values()].filter((h) => stateOf(h)?.alive === true)
      for (const h of [...held.values()]) endAndForget(h)
      if (live.length > 0) d.log(`server terminals: ${live.length} ended by stop-all`)
      return live.length
    }
  }
}
