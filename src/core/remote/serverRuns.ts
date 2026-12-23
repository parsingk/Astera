// Server runs (server runs design §5.3): the capability a Host's hello names when a paired computer may read and change
// its projects' run configurations and run them there, and the commands that need it. The app's Runtime client asks
// none of them of a Host whose hello lacks it.
export const SERVER_RUN_CAPABILITY = 'remote.run'

export const SERVER_RUN_READS = ['run-configs-get', 'run-configs-helpers', 'consoles-watch', 'consoles-output', 'consoles-link'] as const
export const SERVER_RUN_CONTROLS = ['run-configs-set', 'consoles-start', 'consoles-stop', 'consoles-dismiss', 'consoles-input', 'consoles-resize'] as const

/** The longest a `consoles-watch` waits on the Host for a change. */
export const CONSOLES_WATCH_MAX = 25_000
