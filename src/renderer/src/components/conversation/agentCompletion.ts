// The parts of an agent chat's `@` and `/` completion that are plain logic (no React, no Electron), so they are tested
// directly: which picked files go with a send as links, and how a path is named from the session folder.

/** `AcpAttachment`'s link (core/acp/connection.ts, which the renderer does not import: it is node's). */
export interface LinkAttachment {
  kind: 'link'
  path: string
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The link attachments of a send: every file picked from the `@` list whose `@relPath` is still a word of `text`, once
 *  each, in the order the text names them. A path only typed by hand was never picked, so it is not here: it goes as the
 *  text it is. `picked` maps the relative path that went on the line to the absolute path that was picked. */
export function linksForSend(text: string, picked: ReadonlyMap<string, string>): LinkAttachment[] {
  const found: { at: number; path: string }[] = []
  for (const [rel, abs] of picked) {
    const m = new RegExp(`(?:^|\\s)@${escapeRe(rel)}(?=\\s|$)`).exec(text)
    if (m !== null) found.push({ at: m.index, path: abs })
  }
  found.sort((a, b) => a.at - b.at)
  const seen = new Set<string>()
  const links: LinkAttachment[] = []
  for (const f of found) {
    if (seen.has(f.path)) continue
    seen.add(f.path)
    links.push({ kind: 'link', path: f.path })
  }
  return links
}

/** `abs` named from `root` with forward slashes, or null when it is not under it. */
export function relativeToRoot(root: string, abs: string): string | null {
  const r = root.replaceAll('\\', '/').replace(/\/+$/, '')
  const a = abs.replaceAll('\\', '/')
  return a.startsWith(`${r}/`) ? a.slice(r.length + 1) : null
}
