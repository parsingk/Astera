// Pi runs every tool without asking (its docs/security.md), so Astera has it ask: an extension of Astera's own, given to
// each Pi it starts unless the person chose to run without asking. Pi loads it by its path (`-e`), so it is kept here as
// text and written to a file where a session starts (piAdapter.ts). Node-free.
//
// In a terminal it is Pi's own list of choices. In a chat pi-acp hands the question on as a permission request with the
// title and the choices for its only words, so the title carries what dialect.ts reads: which call, which tool, on what.

export const PI_ASK_TITLE = 'astera-ask '
export const PI_ASK_CHOICES = { once: 'Allow', session: 'Allow for this session', reject: 'Reject' } as const
/** Set to `acp` for a Pi that is spoken to through pi-acp. */
export const PI_ASK_VARIABLE = 'ASTERA_PI_ASK'
export const PI_SHELL_TOOLS: readonly string[] = ['bash', 'powershell']

/** Written for Pi 1.6.1 up, which says in its status that the question is for a permission (`blockedKind`). A handler that throws blocks the call (docs/extensions.md), so a failure of it runs nothing. */
export const PI_ASK_EXTENSION = `// Written by Astera: asks before a tool runs. Changes made here are lost.
const READS = ['read', 'grep', 'find', 'ls']
const SHELLS = ${JSON.stringify(PI_SHELL_TOOLS)}
const { once, session, reject } = ${JSON.stringify(PI_ASK_CHOICES)}
const textOf = (v) => (typeof v === 'string' && v !== '' ? v : null)

export default function (pi) {
  const allowed = new Set()
  pi.on('tool_call', async (event, ctx) => {
    const tool = event.toolName
    if (READS.includes(tool)) return undefined
    const input = event.input ?? {}
    const whole = textOf(input.command) ?? textOf(input.path) ?? textOf(input.file_path) ?? JSON.stringify(input)
    const what = whole.length > 4000 ? whole.slice(0, 4000) + '\\n… (' + (whole.length - 4000) + ' more characters not shown)' : whole
    const key = SHELLS.includes(tool) ? JSON.stringify([tool, input]) : tool
    if (allowed.has(key)) return undefined
    if (!ctx.hasUI) return { block: true, reason: 'Nobody is here to allow this.' }
    const title = process.env.${PI_ASK_VARIABLE} === 'acp' ? ${JSON.stringify(PI_ASK_TITLE)} + JSON.stringify({ id: event.toolCallId, tool, what }) : 'Allow ' + tool + '?\\n' + what
    const answer = await ctx.ui.select(title, [once, session, reject], { blockedKind: 'permission', signal: ctx.signal })
    if (answer === session) allowed.add(key)
    return answer === once || answer === session ? undefined : { block: true, reason: 'The person declined this.' }
  })
}
`
