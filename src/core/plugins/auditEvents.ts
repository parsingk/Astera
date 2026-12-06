// The kinds of plugin audit record (Phase 2 gate), node-free so the renderer's Plugin Inspector names each in words.
export const AUDIT_EVENTS = [
  'installed',
  'updated',
  'enabled',
  'disabled',
  'removed',
  'configured',
  'change-refused',
  'started',
  'exited',
  'stopped',
  'failed',
  'call',
  'call-refused',
  'panel-opened',
  'bridge-refused',
  'attach-refused',
  // The panel broker (PE-B part 1)
  'access-granted',
  'access-removed',
  'network',
  'network-refused',
  'file-saved',
  // Plugin panel theme design: a panel wrote the clipboard (its size, never its text)
  'clipboard-written',
  // Batch C design §1b: a panel opened Astera's window for making a job from one of its plugin's items
  'source-job-opened',
  // The install transaction (PE-D part 1): a new copy's health check, and the rollback of a failed update
  'activated',
  'activation-failed',
  'rolled-back',
  // PE-E part 1: an install or a catalog download a person cancelled
  'cancelled',
  // Plugin agent tools design §2: an agent called one of the plugin's tools (the tool, its effect, the session, the outcome)
  'agent-call'
] as const
