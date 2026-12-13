// `astera model-profiles list|show` (model profiles: a named model an OpenCode session can run on). The Host answers them
// (host/modelProfiles/commands.ts), as it answers `agent-profiles`; this file turns the line into its commands. `show`
// is the Host's `model-profiles-get`, which takes the profile's id or its name, and prints the profile itself.
// Nothing here changes a profile: that is the app's.
type Answer = { status: number; body: unknown }

const bad = (error: string): Answer => ({ status: 400, body: { error } })
const isAnswer = (r: unknown): r is Answer => typeof r === 'object' && r !== null && 'status' in r

export async function modelProfilesCommand<R extends object>(a: {
  cmd: string
  args: Record<string, unknown>
  /** The request id this invocation carries. */
  request: string | undefined
  call: (cmd: string, args: Record<string, unknown>, request: string | undefined) => Promise<R>
}): Promise<R | Answer> {
  if (a.cmd === 'model-profiles-list') return a.call('model-profiles-list', {}, a.request)
  if (a.cmd === 'model-profiles-show') {
    if (a.args.id === undefined) return bad('--id is required: the profile id or name (from `model-profiles list`)')
    if (typeof a.args.id !== 'string' || a.args.id === '') return bad('--id needs a value: the profile id or name')
    const r = await a.call('model-profiles-get', { id: a.args.id }, a.request)
    if (!isAnswer(r) || r.status !== 200) return r
    const profile = (r.body as { profile?: unknown } | null)?.profile
    return profile === undefined ? r : { ...r, body: profile }
  }
  return bad(`${a.cmd} is not a model-profiles command`)
}
