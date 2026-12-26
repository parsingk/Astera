// What a paired Runtime offers a controller at all (remote runtime design §3.4, X1-14): exactly what its controller
// gate lets through, at either permission. The CLI and MCP refuse everything else with RUNTIME_CAPABILITY_MISSING
// before any local call or file read, so `--runtime` never falls back to this machine.
import { CONTROLLER_CONTROL_COMMANDS, CONTROLLER_FULL_READS, CONTROLLER_READ_COMMANDS } from '../host/controllerGate'
import { SERVER_GIT_READS, SERVER_GIT_WRITES } from './serverGit'

const OFFERED: ReadonlySet<string> = new Set<string>([...CONTROLLER_READ_COMMANDS, ...CONTROLLER_FULL_READS, ...CONTROLLER_CONTROL_COMMANDS])
const CONTROL: ReadonlySet<string> = new Set<string>(CONTROLLER_CONTROL_COMMANDS)

export const remoteTarget = (cmd: string): 'yes' | 'no' => (OFFERED.has(cmd) ? 'yes' : 'no')

/** The `files` commands (remote files design): a sandboxed session sends none of them, read or write, since its sandbox
 *  decides what it reaches and a Runtime's files are past it. The `git` commands (server Git writes, design Part 2) read
 *  and write the same files, so they are here too. */
const FILE_COMMANDS: ReadonlySet<string> = new Set([
  'files-list',
  'files-read',
  'files-write',
  'files-search',
  'files-find',
  'files-changes',
  'files-diff',
  'files-image',
  'files-mkdir',
  'files-rename',
  'files-rm',
  'files-history',
  'files-restore',
  'files-watch',
  'files-chunk',
  ...SERVER_GIT_READS,
  ...SERVER_GIT_WRITES
])
export const remoteFileCommand = (cmd: string): boolean => FILE_COMMANDS.has(cmd)

/** A command that changes something on the Runtime: it carries a request id, so a resend never runs it twice (§3.9). */
export const remoteMutation = (cmd: string): boolean => CONTROL.has(cmd)
