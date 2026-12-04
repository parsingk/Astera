// @ts-check
// The SonarQube Quality Gate check, not built yet: the real check comes with lib/check.mjs.

/** @typedef {import('@astera-app/plugin-sdk').CompletionCheckProvider} CompletionCheckProvider */

/** @type {CompletionCheckProvider} */
export default {
  async runCheck() {
    return { status: 'unknown', summary: 'not built yet' }
  }
}
