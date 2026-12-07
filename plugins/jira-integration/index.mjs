// @ts-check
// Jira Integration: Jira Cloud issues as Job proposals and a job source, a report back to an issue when a Run of a Job made
// from it ends (sent only when the person presses), and agent tools, answered here in its Host code (batch D design).
// Every request to Jira goes through Astera's broker (`ctx.net`), with the API token as a panel secret Astera turns into
// Basic auth (`{{basic:<secret>:<email>}}`) and never hands to this code.
//
// Plain JavaScript with no dependency, so its folder installs as it is. The types are the plugin SDK's, for your editor
// and tsc only: Astera never loads @astera-app/plugin-sdk, and a plain object is the plugin `definePlugin` would have
// returned.

/** @typedef {import('@astera-app/plugin-sdk').PluginDefinition & import('@astera-app/plugin-sdk').JobSourceProvider & import('@astera-app/plugin-sdk').AgentToolProvider} PluginDefinition */

const NOT_RUNNING = 'Jira Integration is not running'

/** @type {PluginDefinition} */
export default {
  activate() {},
  async listItems() {
    throw new Error(NOT_RUNNING)
  },
  async getItem() {
    throw new Error(NOT_RUNNING)
  },
  async buildJobContext() {
    throw new Error(NOT_RUNNING)
  },
  async callTool() {
    throw new Error(NOT_RUNNING)
  }
}
