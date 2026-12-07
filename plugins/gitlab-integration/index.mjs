// @ts-check
// GitLab Integration: GitLab issues as Job proposals and a job source, a completion check on the pipeline GitLab ran for
// the Task's commit, and agent tools, answered here in its Host code (batch C design). Every request to GitLab goes through
// Astera's broker (`ctx.net`), with the token as a panel secret Astera fills in and never hands to this code. Panel and
// Host code talk through `window.astera.host.send` (answered by onPanelMessage) and `ctx.panels.post`.
//
// Plain JavaScript with no dependency, so its folder installs as it is. The types are the plugin SDK's, for your editor
// and tsc only: Astera never loads @astera-app/plugin-sdk, and a plain object is the plugin `definePlugin` would have
// returned.

/** @typedef {import('@astera-app/plugin-sdk').PluginDefinition & import('@astera-app/plugin-sdk').JobSourceProvider & import('@astera-app/plugin-sdk').CompletionCheckProvider & import('@astera-app/plugin-sdk').AgentToolProvider} PluginDefinition */

const NOT_RUNNING = 'GitLab Integration is not running'

/** @type {PluginDefinition} */
export default {
  activate() {},
  deactivate() {},
  async listItems() {
    throw new Error(NOT_RUNNING)
  },
  async getItem() {
    throw new Error(NOT_RUNNING)
  },
  async buildJobContext() {
    throw new Error(NOT_RUNNING)
  },
  async runCheck() {
    return { status: 'error', summary: NOT_RUNNING }
  },
  async callTool() {
    return { refused: { problem: 'not-running', detail: NOT_RUNNING } }
  },
  async onPanelMessage() {
    return { v: 1, ok: false, problem: 'failed', detail: NOT_RUNNING }
  }
}
