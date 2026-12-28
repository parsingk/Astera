// Server runs (server runs design §5.3): the capability a Host's hello names when a paired computer may read and change
// its projects' run configurations and run them there, and the commands that need it. The app's Runtime client asks
// none of them of a Host whose hello lacks it.
import type { RunConfigType } from '../run/types'

export const SERVER_RUN_CAPABILITY = 'remote.run'

/** The most runs live at once on one server, across its projects: a press past it is refused, not queued. */
export const SERVER_RUNS_LIVE_MAX = 16

/** The kinds a paired computer neither makes nor changes (the person chose the command-line kinds, 2026-12-23): the Host
 *  refuses them new or changed, and the app's editor offers none and shows a stored one read-only. */
export const SERVER_DOCKER_KINDS = ['compose', 'dockerfile'] as const satisfies readonly RunConfigType[]

export const SERVER_RUN_READS = ['run-configs-get', 'run-configs-helpers', 'consoles-watch', 'consoles-output', 'consoles-link'] as const
export const SERVER_RUN_CONTROLS = ['run-configs-set', 'consoles-start', 'consoles-stop', 'consoles-dismiss', 'consoles-input', 'consoles-resize'] as const

/** Server tests (design §5.9, §5.10): a server project's test results listed, and a configuration rerun whole or only
 *  its failures. Their own capability, so a Host that runs configurations but keeps no results is asked neither. */
export const SERVER_TESTS_CAPABILITY = 'remote.tests'
export const SERVER_TESTS_READS = ['tests-list'] as const
export const SERVER_TESTS_CONTROLS = ['tests-rerun'] as const

/** The longest a `consoles-watch` waits on the Host for a change. */
export const CONSOLES_WATCH_MAX = 25_000
