// The icons a plugin's sidebar view may name for its rail button (plugin rail icons, 2026-12-08). Astera draws each from
// its own icon set: no plugin code, SVG or image reaches the app document (Phase 2 remaining design, non-goals). None reads
// as one of the rail's own buttons (home, sessions, files, Jobs, How It Works, Kubernetes, the terminal, Settings), so a
// plugin cannot pass for Astera; a name it does not know installs and draws the puzzle, so a plugin naming an icon a newer
// Astera adds still installs here.
export const SIDEBAR_ICONS = [
  'activity',
  'bell',
  'book',
  'box',
  'braces',
  'bug',
  'chart',
  'cloud',
  'code',
  'container',
  'cpu',
  'database',
  'file-code',
  'file-text',
  'flask',
  'git-branch',
  'git-merge',
  'globe',
  'image',
  'kanban',
  'key',
  'layers',
  'list-checks',
  'lock',
  'network',
  'package',
  'palette',
  'radar',
  'send',
  'server',
  'shield',
  'shield-check',
  'table',
  'test-tube',
  'ticket',
  'webhook',
  'workflow'
] as const

export type SidebarIconName = (typeof SIDEBAR_ICONS)[number]

/** Whether `v` names an icon Astera draws for a sidebar view. */
export const isSidebarIcon = (v: unknown): v is SidebarIconName => typeof v === 'string' && (SIDEBAR_ICONS as readonly string[]).includes(v)
