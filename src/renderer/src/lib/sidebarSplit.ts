// The edge between the sidebar's accounts and worktrees and its history (SidebarSplit). The accounts and worktrees take
// up to a share of the sidebar and history the rest, so history never shrinks to nothing under a long list above it.

/** Where the share a person dragged to is kept, like cm.sidebarWidth. */
export const SIDEBAR_SPLIT_KEY = 'cm.sidebarSplit'
/** The height history keeps however far down the edge goes: its header, its account filter and a row. */
export const HISTORY_MIN_PX = 120
/** The height the accounts and worktrees keep however far up the edge goes. */
export const TOP_MIN_PX = 60

const START = 0.5

/** The share of the sidebar the accounts and worktrees may take, from what was stored: half until a person drags it. */
export function storedSplit(raw: string | null): number {
  const v = Number(raw)
  return raw && v > 0 && v < 1 ? v : START
}

/** The share a drag to `y` gives, inside the sidebar's `box`, each side keeping its minimum height. */
export function splitAt(y: number, box: { top: number; height: number }): number {
  if (box.height <= 0) return START
  const px = Math.min(box.height - HISTORY_MIN_PX, Math.max(TOP_MIN_PX, y - box.top))
  return px / box.height
}
