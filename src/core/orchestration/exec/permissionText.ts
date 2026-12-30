// The sentence a person is asked with when an external agent wants to do something (externalWork.ts), and what it asks for
// out of it again: a phone says who asks in its own words, in its own language, and shows this alone.
import type { AcpPermissionRequest } from '../../acp/client'

const OF = '의 권한 요청: '
/** The kind is always said, `other` as ACP has it where the agent says none: so what is behind the last space of a title is never
 *  its own. */
export const permissionText = (agent: string, { title, kind }: Pick<AcpPermissionRequest, 'title' | 'kind'>): string =>
  `외부 에이전트 ${agent}${OF}${title ? `${title} (${kind || 'other'})` : kind || '알 수 없는 작업'}`

const SENTENCE = new RegExp(`^외부 에이전트 [^\\n]*?${OF}([\\s\\S]*?)(?: \\([^()\\s]+\\))?$`)
export const askedFor = (question: string): string => SENTENCE.exec(question)?.[1] ?? question
