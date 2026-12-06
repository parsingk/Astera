// @ts-check
// Planning an action (PE-04 stage 2). The panel asks for a plan; the person sees its exact command, its context and
// endpoint and what it does, and approves; the panel then names the plan, and the Host code runs that plan's own
// arguments. So what runs is what was shown. Every value from the panel is checked before any process starts; every
// command is pinned to the context the person saw (`--context`) and refused when the current context changed since.
// Nothing here removes an image or a volume: `down` is never given -v, --volumes or --rmi. An agent's action (plugin agent
// tools design §7) names its context: its plan is pinned to that one, and refused when that context's endpoint changed.
import path from 'node:path'
import { status } from './docker.mjs'
import { COMPOSE_FILES, insideRoot } from './compose.mjs'

export const ACTIONS = /** @type {const} */ (['start', 'stop', 'restart', 'up', 'down'])
export const ACTION_TIMEOUT_MS = { start: 120_000, stop: 120_000, restart: 120_000, up: 1_800_000, down: 300_000 }
/** How long an approval may take before its plan is gone. */
export const PLAN_LIFETIME_MS = 120_000

const CONTAINER_ID = /^[0-9a-f]{12,64}$/
const PROJECT_NAME = /^[a-z0-9][a-z0-9_-]{0,62}$/
const NAME_MAX = 200

/** @typedef {(typeof ACTIONS)[number]} Action */
/** @typedef {import('./docker.mjs').Ctx} Ctx */
/** @typedef {import('./docker.mjs').Problem} Problem */
/** @typedef {import('./compose.mjs').FsLike} FsLike */
/**
 * @typedef {{ kind: 'container', id: string, name: string } | { kind: 'file', file: string } | { kind: 'project', name: string, configFiles: string[] }} Target
 */
/**
 * @typedef {{ id: string, action: Action, target: Target, context: Ctx, remote: boolean, args: string[], command: string, expiresAt: number, cwd?: string,
 *   pinned: boolean, agentRequest?: string }} Plan
 */

/** @param {unknown} x @returns {x is Record<string, unknown>} */
const isObject = (x) => typeof x === 'object' && x !== null && !Array.isArray(x)
/** @param {string} detail */
const badInput = (detail) => /** @type {const} */ ({ ok: false, problem: 'bad-input', detail })

/**
 * The command as a person reads it: `docker` and each argument, one with a space or a quote in double quotes.
 * @param {string[]} args
 */
export function commandLine(args) {
  return ['docker', ...args.map((a) => (a === '' || /[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a))].join(' ')
}

/**
 * @param {{ runner: Pick<import('./process.mjs').Runner, 'run'>, env: NodeJS.ProcessEnv, fs: FsLike, platform: string, now(): number, newId(): string, emptyDir(): Promise<string> }} deps
 */
export function createPlanner(deps) {
  const P = deps.platform === 'win32' ? path.win32 : path.posix
  /** @type {Map<string, Plan>} */
  const plans = new Map()

  /** @param {string} f */
  const present = async (f) => {
    try {
      return (await deps.fs.stat(f)).isFile()
    } catch {
      return false
    }
  }

  /**
   * The target checked against the action, with the arguments after `--context <name>` and the folder to run in when it
   * is not the plugin's own; or why not.
   * @param {Action} action
   * @param {unknown} target
   * @param {unknown} root
   * @returns {Promise<{ ok: true, target: Target, rest: string[], cwd?: string } | { ok: false, problem: 'bad-input' | 'elsewhere', detail: string }>}
   */
  async function check(action, target, root) {
    if (!isObject(target)) return badInput('a target is an object')
    if (target.kind === 'container') {
      if (action !== 'start' && action !== 'stop' && action !== 'restart') return badInput(`${action} is not done to a container`)
      if (typeof target.id !== 'string' || !CONTAINER_ID.test(target.id)) return badInput('a container is named by its id: 12 to 64 lowercase hex digits')
      const name = typeof target.name === 'string' ? target.name.slice(0, NAME_MAX) : ''
      return { ok: true, target: { kind: 'container', id: target.id, name }, rest: [action, target.id] }
    }
    if (action !== 'up' && action !== 'down') return badInput(`${action} is done to a container`)
    const tail = action === 'up' ? ['up', '-d'] : ['down']
    if (target.kind === 'file') {
      const file = target.file
      if (typeof file !== 'string' || !P.isAbsolute(file)) return badInput('a Compose file is a full path')
      if (!(/** @type {readonly string[]} */ (COMPOSE_FILES).includes(P.basename(file)))) return badInput(`a Compose file is named ${COMPOSE_FILES.join(', ')}`)
      if (typeof root !== 'string' || root === '') return badInput('a Compose file is run from the open project')
      if (!(await insideRoot(root, file, deps.fs, deps.platform))) return badInput('the Compose file is not inside the open project')
      return { ok: true, target: { kind: 'file', file }, rest: ['compose', '-f', file, '--project-directory', P.dirname(file), ...tail] }
    }
    if (target.kind === 'project') {
      if (typeof target.name !== 'string' || !PROJECT_NAME.test(target.name)) return badInput('a Compose project name is lowercase letters, digits, - and _')
      const files = target.configFiles
      if (!Array.isArray(files) || !files.every((f) => typeof f === 'string')) return badInput('a Compose project names its files as a list')
      if (action === 'down') {
        const t = /** @type {Target} */ ({ kind: 'project', name: target.name, configFiles: files })
        // With its files when every one is here; otherwise by its name alone, run in an empty folder: with no -f,
        // Compose takes a file in the folder it runs in, or one above it, as the project's model (final review M7)
        let all = files.length > 0
        for (const f of files) if (!P.isAbsolute(f) || !(await present(f))) all = false
        if (all) return { ok: true, target: t, rest: ['compose', '-p', target.name, ...files.flatMap((f) => ['-f', f]), 'down'] }
        return { ok: true, target: t, rest: ['compose', '-p', target.name, 'down'], cwd: await deps.emptyDir() }
      }
      if (files.length === 0 || !files.every((f) => P.isAbsolute(f))) return badInput('a Compose project is started from its files, each a full path')
      for (const f of files) if (!(await present(f))) return { ok: false, problem: 'elsewhere', detail: `its Compose files are not on this computer (${f})` }
      return {
        ok: true,
        target: { kind: 'project', name: target.name, configFiles: files },
        rest: ['compose', '-p', target.name, ...files.flatMap((f) => ['-f', f]), ...tail]
      }
    }
    return badInput('a target is a container, a Compose file or a Compose project')
  }

  /**
   * The current context, or the one named, or why it cannot be acted on.
   * @param {string | null} name
   * @returns {Promise<{ ok: true, context: Ctx } | { ok: false, problem: Problem, detail: string }>}
   */
  async function contextNamed(name) {
    const s = await status(deps.runner, deps.env)
    if (!s.ok) return s
    if (name === null) {
      if (s.problem !== undefined) return { ok: false, ...s.problem }
      return { ok: true, context: s.context }
    }
    const c = s.contexts.find((x) => x.name === name)
    return c === undefined ? { ok: false, problem: 'failed', detail: `there is no Docker context ${name}` } : { ok: true, context: { name: c.name, endpoint: c.endpoint, local: c.local } }
  }

  return {
    /**
     * @param {{ action: unknown, target: unknown, root: unknown, context?: string }} input
     * @returns {Promise<{ ok: true, plan: Plan } | { ok: false, problem: 'bad-input' | 'elsewhere' | Problem, detail: string }>}
     */
    async plan(input) {
      const action = /** @type {Action} */ (input.action)
      if (typeof action !== 'string' || !(/** @type {readonly string[]} */ (ACTIONS)).includes(action)) return badInput(`the actions are ${ACTIONS.join(', ')}`)
      const checked = await check(action, input.target, input.root)
      if (!checked.ok) return checked
      const ctx = await contextNamed(input.context ?? null)
      if (!ctx.ok) return ctx
      const args = ['--context', ctx.context.name, ...checked.rest]
      /** @type {Plan} */
      const plan = {
        id: deps.newId(),
        action,
        target: checked.target,
        context: ctx.context,
        remote: !ctx.context.local,
        args,
        command: commandLine(args),
        expiresAt: deps.now() + PLAN_LIFETIME_MS,
        pinned: input.context !== undefined,
        ...(checked.cwd !== undefined ? { cwd: checked.cwd } : {})
      }
      const t = deps.now()
      for (const [id, p] of plans) if (p.expiresAt < t) plans.delete(id)
      plans.set(plan.id, plan)
      return { ok: true, plan }
    },

    /**
     * The plan the person approved, once; refused when it is gone or the context changed since it was made.
     * @param {unknown} planId
     * @returns {Promise<{ ok: true, plan: Plan } | { ok: false, problem: 'no-plan' | 'context-changed' | Problem, detail: string, now?: Ctx, agentRequest?: string }>}
     */
    async take(planId) {
      const plan = typeof planId === 'string' ? plans.get(planId) : undefined
      if (plan === undefined) return { ok: false, problem: 'no-plan', detail: 'that approval is no longer open: ask again' }
      plans.delete(plan.id)
      const agent = plan.agentRequest !== undefined ? { agentRequest: plan.agentRequest } : {}
      if (deps.now() > plan.expiresAt) return { ok: false, problem: 'no-plan', detail: 'that approval waited too long: ask again', ...agent }
      const ctx = await contextNamed(plan.pinned ? plan.context.name : null)
      if (!ctx.ok) return { ...ctx, ...agent }
      if (ctx.context.name !== plan.context.name || ctx.context.endpoint !== plan.context.endpoint)
        return { ok: false, problem: 'context-changed', detail: `the Docker context is now ${ctx.context.name} (${ctx.context.endpoint})`, now: ctx.context, ...agent }
      return { ok: true, plan }
    }
  }
}
