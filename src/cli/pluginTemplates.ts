// The plugins `astera plugins init` writes (Plugin Platform V2, Phase 2 step 4a, spec E4): one restricted UI plugin and
// four trusted ones, a Host plugin, a completion check, a job source and an agent tool plugin (plugin agent tools design),
// and two that add an agent (provider plugin SDK design §9), on a program of yours or a script. Each is the smallest plugin of its kind that
// installs and runs, in plain JavaScript with no dependency, so its folder installs as it is; the plugin SDK's types are
// named in JSDoc for an editor and tsc only, as the samples in examples/plugins do. cli/pluginTemplates.test.ts checks
// each passes the folder check an install makes. Each package.json names its license and pins, as a devDependency only,
// the plugin SDK this Astera build ships beside (PE-B part 3), and a LICENSE file goes with it (cli/licenseTexts.ts).
import { licenseText, type PluginLicense } from './licenseTexts'
import { AGENT_DECLARATION_LIMITS, AGENTS_MIN_ASTERA } from '../core/plugins/agentDeclarations'

export const PLUGIN_TEMPLATES = ['ui', 'host', 'check', 'source', 'tools', 'agent', 'adapter'] as const
export type PluginTemplate = (typeof PLUGIN_TEMPLATES)[number]

/** The name people see: the npm name's last part, its dashes as spaces, its first letter capital. */
export function displayNameOf(name: string): string {
  const last = name.split('/').pop() ?? name
  const words = last.replace(/[-_.]+/g, ' ').trim()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** The plugin SDK version this build ships beside, which a new plugin pins. A build without it is a broken build, said
 *  so, rather than a plugin pinned to a guess. */
export function pluginSdkVersion(): string {
  if (typeof __PLUGIN_SDK_VERSION__ !== 'string' || __PLUGIN_SDK_VERSION__ === '') throw new Error('this Astera build does not know its plugin SDK version')
  return __PLUGIN_SDK_VERSION__
}

/** What a template is written with: the license its package.json names and its LICENSE holds. */
export interface TemplateLicense {
  id: PluginLicense
  holder?: string
  year: number
}

const lines = (...l: string[]): string => l.join('\n') + '\n'
const json = (v: unknown): string => JSON.stringify(v, null, 2) + '\n'

const readme = (display: string, about: string, use: string[]): string =>
  lines(
    `# ${display}`,
    '',
    about,
    '',
    '## Try it',
    '',
    'Check the folder as an install would, then install it from a terminal of your own with the Astera app running:',
    '',
    '```sh',
    'astera plugins validate --path .',
    'astera plugins install --path . --yes',
    '```',
    '',
    ...use,
    '',
    '`npm install` gives an editor the plugin SDK\'s types; the plugin runs without it.',
    '',
    'The plugin guide (docs/plugins.md in the Astera repository) says what each field of package.json means and what the',
    'plugin may do.'
  )

function ui(name: string, display: string): Record<string, string> {
  return {
    'package.json': json({
      name,
      version: '0.1.0',
      displayName: display,
      description: `${display}: a panel in Astera.`,
      astera: {
        apiVersion: '2',
        ui: 'ui/index.html',
        permissions: ['commands.register', 'panels.register', 'workspace.read'],
        contributes: { panels: [{ id: 'main', title: display }], commands: [{ id: 'open', title: `Open ${display}`, panel: 'main' }] }
      }
    }),
    'ui/index.html': lines(
      '<!doctype html>',
      '<html lang="en">',
      '  <head>',
      '    <meta charset="utf-8" />',
      `    <title>${display}</title>`,
      '    <link rel="stylesheet" href="panel.css" />',
      '    <script src="panel.js" defer></script>',
      '  </head>',
      '  <body>',
      `    <h1>${display}</h1>`,
      '    <p id="project">…</p>',
      '  </body>',
      '</html>'
    ),
    'ui/panel.js': lines(
      '// @ts-check',
      '/// <reference types="@astera-app/plugin-sdk/panel" />',
      "// The panel's page. It runs in a sandboxed panel of its own: no Node, no network, no inline script, and one bridge,",
      '// window.astera, whose context() says which plugin and panel this is and, with workspace.read, which project is open.',
      'window.astera.context().then(',
      '  (ctx) => {',
      "    document.getElementById('project').textContent = ctx.project ? `Project: ${ctx.project.name}` : 'No project was open'",
      '  },',
      "  (err) => (document.getElementById('project').textContent = `Astera did not answer: ${err.message}`)",
      ')'
    ),
    'ui/panel.css': lines(
      '/* The page draws only from the theme Astera hands a panel (the --astera-* variables), so it looks like the app in',
      '   every theme; each has a fallback for where Astera is not. Every Astera theme is dark. */',
      ':root {',
      '  color-scheme: dark;',
      '}',
      'body {',
      '  margin: 0;',
      '  padding: 24px;',
      '  background: var(--astera-bg, #0a0a0a);',
      '  color: var(--astera-text, #fafafa);',
      '  font: 13px/1.5 var(--astera-font-sans, system-ui, sans-serif);',
      '  letter-spacing: var(--astera-tracking, 0);',
      '}',
      'button {',
      '  padding: 3px 9px;',
      '  font: 12px var(--astera-font-sans, system-ui, sans-serif);',
      '  color: var(--astera-text, #fafafa);',
      '  background: var(--astera-elevated, #262626);',
      '  border: 1px solid var(--astera-line-soft, rgba(255, 255, 255, 0.07));',
      '  border-radius: var(--astera-radius, 10px);',
      '}',
      'button:focus-visible {',
      '  outline: none;',
      '  border-color: var(--astera-accent, #4c7ef3);',
      '  box-shadow: 0 0 0 2px var(--astera-ring, rgba(76, 126, 243, 0.35));',
      '}',
      'button.primary {',
      '  font-weight: 600;',
      '  color: var(--astera-accent-ink, #06122b);',
      '  background: var(--astera-accent, #4c7ef3);',
      '  border-color: var(--astera-accent, #4c7ef3);',
      '}',
      'input,',
      'textarea {',
      '  font: inherit;',
      '  color: var(--astera-text, #fafafa);',
      '  background: var(--astera-bg, #0a0a0a);',
      '  border: 1px solid var(--astera-line-soft, rgba(255, 255, 255, 0.07));',
      '  border-radius: var(--astera-radius, 10px);',
      '}'
    ),
    'README.md': readme(display, 'A restricted UI plugin: one panel, opened from the command palette. It starts no program on your machine.', [
      `Then open the command palette (Ctrl+Shift+P, Cmd+Shift+P on macOS) and run **Open ${display}**.`
    ])
  }
}

function host(name: string, display: string): Record<string, string> {
  return {
    'package.json': json({
      name,
      version: '0.1.0',
      displayName: display,
      description: `${display}: a plugin Astera runs.`,
      type: 'module',
      astera: { apiVersion: '1', entry: 'index.mjs', permissions: ['projects.read'] }
    }),
    'index.mjs': lines(
      '// @ts-check',
      '// A plugin Astera runs as a program of its own, with your rights on this machine. It asks Astera only for what its',
      '// permissions name: here, the list of projects.',
      '',
      "/** @type {import('@astera-app/plugin-sdk').PluginDefinition} */",
      'export default {',
      '  async activate(ctx) {',
      "    // A call can be refused (the person may grant less than it asks): say so and keep running",
      '    try {',
      '      const { items } = await ctx.astera.projects.list()',
      '      ctx.log.info(`Astera has ${items.length} projects`)',
      '    } catch (err) {',
      '      ctx.log.warn(`could not list the projects: ${err instanceof Error ? err.message : String(err)}`)',
      '    }',
      '  }',
      '}'
    ),
    'README.md': readme(display, 'A plugin Astera runs: trusted code, which can do anything you can on this machine.', [
      `Then read its log: \`astera plugins logs --id ${name}\`.`
    ])
  }
}

function check(name: string, display: string): Record<string, string> {
  return {
    'package.json': json({
      name,
      version: '0.1.0',
      displayName: display,
      description: `${display}: a completion check for Tasks.`,
      type: 'module',
      astera: { apiVersion: '1', entry: 'index.mjs', capabilities: ['completion-check'], permissions: [] }
    }),
    'index.mjs': lines(
      '// @ts-check',
      "// A completion check: Astera asks it whether a Task's work is done, in the folder the Task's checks run in. It",
      '// only answers Astera, so it needs no permission. A plain object is the provider defineCompletionCheckProvider would',
      '// have returned.',
      '',
      "/** @type {import('@astera-app/plugin-sdk').CompletionCheckProvider} */",
      'export default {',
      '  async runCheck({ workspace }) {',
      '    // Look at what the Task changed under workspace.root, then pass or fail with what a worker should fix',
      "    return { status: 'passed', summary: `nothing to check yet in ${workspace.root}` }",
      '  }',
      '}'
    ),
    'README.md': readme(display, "A completion check: Astera asks it whether a Task's work is done.", [
      `Then name it among a Task's checks: \`--validate plugin:${name}\`.`
    ])
  }
}

function source(name: string, display: string): Record<string, string> {
  return {
    'package.json': json({
      name,
      version: '0.1.0',
      displayName: display,
      description: `${display}: a job source.`,
      type: 'module',
      astera: { apiVersion: '1', entry: 'index.mjs', capabilities: ['job-source'], permissions: [] }
    }),
    'index.mjs': lines(
      '// @ts-check',
      '// A job source: Astera lists its items, reads one whole, and makes a Job from it. It only answers Astera, so it',
      '// needs no permission. A plain object is the provider defineJobSourceProvider would have returned.',
      '',
      "const items = [{ id: 'ITEM-1', title: 'A first item', body: 'What the Job is for.' }]",
      '',
      '/** @param {string} id */',
      'const item = (id) => {',
      '  const found = items.find((i) => i.id === id)',
      '  if (!found) throw new Error(`there is no item ${id}`)',
      '  return found',
      '}',
      '',
      "/** @type {import('@astera-app/plugin-sdk').JobSourceProvider} */",
      'export default {',
      '  listItems({ query }) {',
      '    const found = items.filter((i) => query === undefined || i.title.includes(query))',
      '    return { items: found.map(({ id, title }) => ({ id, title })) }',
      '  },',
      '  getItem(id) {',
      '    const { title, body } = item(id)',
      '    return { id, title, body }',
      '  },',
      '  buildJobContext(id) {',
      '    const { title, body } = item(id)',
      `    return { objective: title, sourceLabel: \`${display} \${id}\`, evidence: [{ label: 'Description', content: body }] }`,
      '  }',
      '}'
    ),
    'README.md': readme(display, 'A job source: its items are listed in Astera, and a Job can be made from one.', [
      `Then list its items: \`astera sources items --source ${name}\`.`
    ])
  }
}

function tools(name: string, display: string): Record<string, string> {
  return {
    'package.json': json({
      name,
      version: '0.1.0',
      displayName: display,
      description: `${display}: tools for agents.`,
      type: 'module',
      astera: {
        apiVersion: '1',
        entry: 'index.mjs',
        capabilities: ['agent-tool'],
        permissions: [],
        agentTools: [{ name: 'greet', title: 'Greet', description: "A greeting addressed to the calling session's project.", effect: 'read', input: { type: 'object', properties: {} } }]
      }
    }),
    'index.mjs': lines(
      '// @ts-check',
      '// Tools for agents: Astera lists them to agents (list_plugin_tools) and calls them (call_plugin_tool, astera plugins',
      "// call), checking each call's input against the tool's schema first. A tool whose effect is change asks the person",
      "// in the plugin's own panel before it runs: see examples/plugins/hello-tools. What it answers is data to the agent.",
      '',
      "/** @type {import('@astera-app/plugin-sdk').AgentToolProvider} */",
      'export default {',
      '  callTool(name, _input, call) {',
      "    if (name === 'greet') return { summary: 'greeted', data: { greeting: `Hello from ${call.project?.name ?? 'no project'}` } }",
      "    return { refused: { problem: 'unknown-tool', detail: `no tool ${name}` } }",
      '  }',
      '}'
    ),
    'README.md': readme(display, 'Tools agents call through Astera.', [`Then call one: \`astera plugins call --plugin ${name} --tool greet\`.`])
  }
}

/** The Echo sample's agent (examples/plugins/echo-adapter/dist/echo.mjs, byte for byte: cli/pluginTemplates.test.ts
 *  checks it), the adapter template's starting point. */
const ECHO_ADAPTER = lines(
  '// An agent that says back what it is told, one word at a time, over the Agent Client Protocol (ACP): JSON-RPC messages',
  '// on standard input and output, one per line. It is the smallest agent a plugin can add. Astera starts it with its own',
  '// Node when a chat with it opens (the agent\'s `script` in package.json) and ends it when the chat closes; it needs no',
  '// package, only Node\'s own modules. To make it your adapter, answer a prompt in answer() from your program instead.',
  'import { createInterface } from \'node:readline\'',
  '',
  '/** How long it waits between two words, so a long message can be cancelled half way. */',
  'const WORD_MS = 50',
  'let sessions = 0',
  '/** The turn in flight: its prompt\'s request id, and whether a cancel asked it to stop. */',
  'let turn = null',
  '',
  'const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: \'2.0\', ...message }) + \'\\n\')',
  'const reply = (id, result) => send({ id, result })',
  'const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))',
  '',
  '/** The text of a prompt\'s text blocks; anything else it was given (a file, an image) is left out. */',
  'const textOf = (prompt) =>',
  '  (Array.isArray(prompt) ? prompt : [])',
  '    .filter((block) => block?.type === \'text\' && typeof block.text === \'string\')',
  '    .map((block) => block.text)',
  '    .join(\'\\n\')',
  '',
  'async function answer(id, sessionId, prompt) {',
  '  const t = { id, cancelled: false }',
  '  turn = t',
  '  const words = textOf(prompt).match(/\\s*\\S+/g) ?? [\'(nothing to say back)\']',
  '  for (const word of words) {',
  '    if (t.cancelled) break',
  '    send({ method: \'session/update\', params: { sessionId, update: { sessionUpdate: \'agent_message_chunk\', content: { type: \'text\', text: word } } } })',
  '    await sleep(WORD_MS)',
  '  }',
  '  turn = null',
  '  reply(id, { stopReason: t.cancelled ? \'cancelled\' : \'end_turn\' })',
  '}',
  '',
  'function onRequest({ id, method, params }) {',
  '  switch (method) {',
  '    case \'initialize\':',
  '      return reply(id, { protocolVersion: 1, agentCapabilities: { loadSession: false }, agentInfo: { name: \'echo\', title: \'Echo\', version: \'0.1.0\' }, authMethods: [] })',
  '    case \'session/new\':',
  '      return reply(id, { sessionId: `echo-${++sessions}` })',
  '    case \'session/prompt\':',
  '      if (turn !== null) return send({ id, error: { code: -32602, message: \'a turn is already running\' } })',
  '      return void answer(id, params?.sessionId, params?.prompt)',
  '    default:',
  '      return send({ id, error: { code: -32601, message: `method not found: ${method}` } })',
  '  }',
  '}',
  '',
  'const lines = createInterface({ input: process.stdin })',
  'lines.on(\'line\', (line) => {',
  '  let message',
  '  try {',
  '    message = JSON.parse(line)',
  '  } catch {',
  '    return',
  '  }',
  '  if (typeof message !== \'object\' || message === null || typeof message.method !== \'string\') return',
  '  if (message.id !== undefined && message.id !== null) return onRequest(message)',
  '  // A notification: session/cancel stops the turn in flight at its next word',
  '  if (message.method === \'session/cancel\' && turn !== null) turn.cancelled = true',
  '})',
  '// Astera went away, or closed the chat: so does the agent',
  'lines.on(\'close\', () => process.exit(0))'
)

/** The manifest of a template that adds one agent, `main`, named as the plugin is (as long as an agent's name may be). */
function agentPackage(name: string, display: string, description: string, agent: Record<string, unknown>): string {
  const shown = display.slice(0, AGENT_DECLARATION_LIMITS.name).trim()
  return json({
    name,
    version: '0.1.0',
    displayName: display,
    description,
    engines: { astera: `>=${AGENTS_MIN_ASTERA}` },
    astera: { apiVersion: '2', permissions: ['agents.register'], contributes: { agents: [{ id: 'main', name: shown, publisher: shown, ...agent }] } }
  })
}

function agent(name: string, display: string): Record<string, string> {
  const command = name.split('/').pop() ?? name
  return {
    'package.json': agentPackage(name, display, `${display}: an agent Astera starts from a program of yours.`, {
      command,
      version: { args: ['--version'] },
      roles: ['interactive', 'worker'],
      acp: { args: ['acp'] }
    }),
    'README.md': readme(display, `An agent Astera starts itself: a chat runs \`${command} acp\`, a program of yours on PATH that speaks the Agent Client Protocol (ACP). Astera runs it as you, as trusted code.`, [
      `\`astera plugins test --path .\` looks for \`${command}\`, reads its version and asks its chat what a chat asks. Then add the agent in Settings, Agents.`,
      '',
      'Change `command` and `acp.args` to what your program takes; a `terminal` side, accounts (`account`) and the rest are in the guide.'
    ])
  }
}

function adapter(name: string, display: string): Record<string, string> {
  return {
    'package.json': agentPackage(name, display, `${display}: an agent whose adapter is a script Astera runs.`, { script: 'agent.mjs', roles: ['interactive'], acp: { args: [] } }),
    'agent.mjs': ECHO_ADAPTER,
    'README.md': readme(display, "An agent whose program is `agent.mjs`, a script Astera runs with its own Node when a chat opens. As written it says back what it is told, over the Agent Client Protocol (ACP); answer a prompt from your program in its answer().", [
      '`astera plugins test --path .` asks it what a chat asks: initialize, a new session, a prompt, a cancel. Then add the agent in Settings, Agents.'
    ])
  }
}

/** The files of the `kind` template for the npm name `name`, by their path in the plugin folder: the kind's own, its
 *  package.json given the license and the SDK pin, and the LICENSE. */
export function pluginTemplate(kind: PluginTemplate, name: string, license: TemplateLicense): Record<string, string> {
  const display = displayNameOf(name)
  const files = { ui, host, check, source, tools, agent, adapter }[kind](name, display)
  // The license beside the description, as npm init places it; the SDK last, after the manifest it types
  const { name: n, version, displayName, description, ...rest } = JSON.parse(files['package.json']) as Record<string, unknown>
  const pkg = { name: n, version, displayName, description, license: license.id, ...rest, devDependencies: { '@astera-app/plugin-sdk': pluginSdkVersion() } }
  return { ...files, 'package.json': json(pkg), LICENSE: licenseText(license) }
}
