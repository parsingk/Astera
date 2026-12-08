// Why the Host says a plugin does not run while Safe Mode is on (PE-D part 3). The Host puts these in a plugin's
// `reason`, which the CLI shows as it is; the app knows them by these exact words and says them in the person's
// language (2026-12-08 Mac check), so both sides read them from here.

/** Safe Mode is on, so the plugin was not started. */
export const SAFE_MODE_REASON = 'Safe Mode is on: no plugin runs'

/** Safe Mode was turned on while the plugin was running, and the Host has not stopped it. */
export const SAFE_MODE_STILL_RUNNING =
  'Safe Mode is on, but this plugin was already running: turn Safe Mode off and on again, or restart the Host, to stop it'
