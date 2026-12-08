// @ts-check
// Hello tools: the smallest agent tool plugin (docs/plugin-api.md, AgentToolProvider). Agents call its two tools
// through Astera (`list_plugin_tools`, `call_plugin_tool`, `astera plugins call`): `greet` reads the greeting it keeps,
// and `set_greeting` changes it, but only once the person approves the request in the plugin's own panel. Astera tells
// the person a call is waiting; a panel that opens later asks for the requests still pending. A request nobody answers
// is refused when Astera says its approval ends (`call.approveBy`).
//
// Plain JavaScript with no dependency: the plugin SDK's types are named in JSDoc for an editor and tsc only.

/** @typedef {{ greeting: string, by: string, resolve(r: import('@astera-app/plugin-sdk').AgentToolResult): void, timer: ReturnType<typeof setTimeout> }} Pending */
/** The change requests waiting for the person, by call id. @type {Map<string, Pending>} */
const pending = new Map()

const requests = () => [...pending].map(([id, p]) => ({ id, greeting: p.greeting, by: p.by }))

/** @param {import('@astera-app/plugin-sdk').PluginContext} ctx */
const greetingOf = async (ctx) => {
  const kept = await ctx.storage.get('greeting')
  return typeof kept === 'string' ? kept : 'Hello'
}

/** @type {import('@astera-app/plugin-sdk').AgentToolProvider} */
export default {
  async callTool(name, input, call, ctx) {
    if (name === 'greet') {
      const where = call.project?.name ?? 'no project'
      return { summary: `greeted ${where}`, data: { greeting: `${await greetingOf(ctx)} from ${where}` } }
    }
    if (name === 'set_greeting') {
      const greeting = String(input.greeting)
      const by = call.agent ? `${call.agent.name} · ${call.agent.vendor}` : 'your own terminal'
      return new Promise((resolve) => {
        const left = call.approveBy === null ? 0 : Math.max(0, Date.parse(call.approveBy) - Date.now())
        const timer = setTimeout(() => {
          if (pending.delete(call.id)) {
            void ctx.panels.post({ type: 'pending', requests: requests() })
            resolve({ refused: { problem: 'not-approved', detail: 'nobody approved it in time' } })
          }
        }, left)
        pending.set(call.id, { greeting, by, resolve, timer })
        void ctx.panels.post({ type: 'pending', requests: requests() })
      })
    }
    return { refused: { problem: 'unknown-tool', detail: `Hello tools has no tool ${name}` } }
  },

  async onPanelMessage(message, _from, ctx) {
    const m = /** @type {{ type?: unknown, id?: unknown, approve?: unknown }} */ (message ?? {})
    if (m.type === 'pending') return { requests: requests() }
    if (m.type === 'greeting') return { greeting: await greetingOf(ctx) }
    if (m.type === 'decide' && typeof m.id === 'string') {
      const p = pending.get(m.id)
      if (!p) return { ok: false }
      pending.delete(m.id)
      clearTimeout(p.timer)
      if (m.approve === true) {
        await ctx.storage.set('greeting', p.greeting)
        p.resolve({ summary: `greeting set to ${p.greeting}`, data: { greeting: p.greeting } })
      } else p.resolve({ refused: { problem: 'declined', detail: 'the person declined it in the Hello tools panel' } })
      void ctx.panels.post({ type: 'pending', requests: requests() })
      return { ok: true }
    }
    return { ok: false }
  }
}
