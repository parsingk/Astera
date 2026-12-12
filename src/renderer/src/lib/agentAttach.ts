// What an agent chat does with a file dropped on it, pasted into it or picked with its "+" button (the Claude chat's
// ConversationPane attachFile, for a session whose prompt takes links and images): plain logic, tested directly.

/** `AcpAttachment` (core/acp/connection.ts, which the renderer does not import: it is node's). */
export type AgentAttachment = { kind: 'link'; path: string } | { kind: 'image'; path: string; mime: string }

/** The Host's own limits on an image attachment (core/orchestration/command.ts ACP_IMAGE_MAX_BYTES, ACP_IMAGE_MIMES). */
const IMAGE_MAX_BYTES = 6 * 1024 * 1024
const IMAGE_MIMES: ReadonlySet<string> = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The attachment a file becomes. One with a path on disk is a link to it, an image file too. One with none (a pasted
 *  image) has been saved by `conversation.attach` at `savedPath`: an image when the agent takes images and the file is
 *  one the Host accepts, else a link to the saved copy. */
export function agentAttachmentOf(file: { path: string | null; size: number; type: string }, savedPath: string | null, canImage: boolean): AgentAttachment {
  if (file.path !== null && file.path !== '') return { kind: 'link', path: file.path }
  if (savedPath === null || savedPath === '') throw new Error('a file with no path was not saved')
  if (canImage && file.size <= IMAGE_MAX_BYTES && IMAGE_MIMES.has(file.type)) return { kind: 'image', path: savedPath, mime: file.type }
  return { kind: 'link', path: savedPath }
}

/** What goes into the composer for a path: forward slashes and a space after, as the Claude chat's. It is also the key
 *  the attachment is remembered under. */
export function composerPathText(path: string): string {
  return `${path.replaceAll('\\', '/')} `
}

/** The attachments of a send: `already` (the `@` picks, as links), then every remembered file whose path text (its key) is
 *  still a word of `text`, in the order the text names them; one per path. A path whose text was edited away is not sent. */
export function attachmentsForSend(text: string, remembered: ReadonlyMap<string, AgentAttachment>, already: readonly AgentAttachment[] = []): AgentAttachment[] {
  const found: { at: number; attachment: AgentAttachment }[] = []
  for (const [key, attachment] of remembered) {
    const m = new RegExp(`(?:^|\\s)${escapeRe(key)}(?=\\s|$)`).exec(text)
    if (m !== null) found.push({ at: m.index, attachment })
  }
  found.sort((a, b) => a.at - b.at)
  const seen = new Set<string>()
  const out: AgentAttachment[] = []
  for (const a of [...already, ...found.map((f) => f.attachment)]) {
    if (seen.has(a.path)) continue
    seen.add(a.path)
    out.push(a)
  }
  return out
}

/** The Host's refusal of an attachment its agent cannot take (409 ATTACHMENT_UNSUPPORTED), in its own words; null for any
 *  other answer. */
export function attachRefusalText(r: { status: number; body: unknown }): string | null {
  const b = r.body
  if (typeof b !== 'object' || b === null) return null
  const o = b as { code?: unknown; error?: unknown }
  return o.code === 'ATTACHMENT_UNSUPPORTED' && typeof o.error === 'string' && o.error !== '' ? o.error : null
}
