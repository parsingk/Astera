// The sentence a person is asked with when an external agent wants to do something (externalWork.ts), and what it asks for
// out of it again: a phone says who asks in its own words, in its own language, and shows this alone.
import type { AcpPermissionRequest } from '../../acp/client'
import { CATALOGS, LANGS, t, type Lang } from '../../i18n'

/** The kind is always said, `other` as ACP has it where the agent says none: so what is behind the last space of a title is never
 *  its own. */
export const permissionText = (lang: Lang, agent: string, { title, kind }: Pick<AcpPermissionRequest, 'title' | 'kind'>): string =>
  t(lang, 'jobs.permissionAsk.question', { agent, what: title ? `${title} (${kind || 'other'})` : kind || t(lang, 'jobs.permissionAsk.unknown') })

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** Of every language: a question stays in the one it was asked in. What is asked for ends the sentence in each of them. */
const SENTENCES = LANGS.map((lang) => {
  const [before, between] = CATALOGS[lang].messages['jobs.permissionAsk.question']!.split(/\{agent\}|\{what\}/)
  return new RegExp(`^${escapeRegExp(before)}[^\\n]*?${escapeRegExp(between)}([\\s\\S]*?)(?: \\([^()\\s]+\\))?$`)
})
export const askedFor = (question: string): string => {
  for (const sentence of SENTENCES) {
    const what = sentence.exec(question)?.[1]
    if (what !== undefined) return what
  }
  return question
}
