// OSC 7577, program resume: a terminal program says which command brings it back, as
//   ESC ] 7577 ; pid=<n>:time=<n>:argv=<base64>(,<base64>)*(:cwd=<base64>):mac=<hex> (BEL | ESC \)
// `mac` is the sha256 of what comes before it and a token the program took from its environment (OSC7577_TOKEN), so what
// only passes through the terminal (a file printed, a log) names no command. Kimi Code and Pi write it: for Kimi it is the
// one way to learn the conversation a terminal of it is on. https://www.superlogical.com/rex/docs/build/program-resume
import { createHash } from 'node:crypto'
import { createOscScanner } from './oscFrames'

const MAX_FRAME = 4096
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/

/** The command of one frame's body; null for one not signed with `token`, one that clears the command, or one not whole. */
function commandOf(body: string, token: string): string[] | null {
  const at = body.lastIndexOf(':mac=')
  if (at < 0) return null
  const signed = body.slice(0, at)
  if (body.slice(at + ':mac='.length) !== createHash('sha256').update(`${signed}:${token}`, 'utf8').digest('hex')) return null
  const argv = signed
    .split(':')
    .find((p) => p.startsWith('argv='))
    ?.slice('argv='.length)
    .split(',')
  if (argv === undefined || !argv.every((a) => BASE64.test(a))) return null
  return argv.map((a) => Buffer.from(a, 'base64').toString('utf8'))
}

/** One instance per pty: the commands a program that was given `token` says bring it back. */
export function createProgramResumeScanner(token: string): { push(chunk: string): string[][] } {
  const frames = createOscScanner('\x1b]7577;', MAX_FRAME)
  return {
    push: (chunk) =>
      frames.push(chunk).flatMap((body) => {
        const argv = commandOf(body, token)
        return argv === null ? [] : [argv]
      })
  }
}

/** The conversation such a command reopens; null when it names a file, or none. */
export function resumedConversation(argv: readonly string[]): string | null {
  const at = argv.findIndex((a) => a === '-r' || a === '--resume' || a === '--session')
  const id = at < 0 ? undefined : argv[at + 1]
  return id !== undefined && /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(id) ? id : null
}
