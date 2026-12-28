import { useEffect, useState } from 'react'
import { TEXT_SEARCH_MAX_QUERY, type TextSearchAnswer } from '../../../core/files/textMatch'
import { pollTextSearch, type TextSearchState } from '../lib/textSearchPoll'
import type { ServerSource } from '../lib/serverSource'
import type { TextSearch } from './useTextSearch'

/** The local search's pause before a search is asked for (useTextSearch). */
const DEBOUNCE_MS = 150

/** One search of a server project's files (`files-search`): the Runtime answers once, done, its paths relative with `/`.
 *  A failure rejects, so the box says it cannot search; its code is kept on the error. */
export function searchAsk(source: ServerSource, query: string): () => Promise<TextSearchAnswer> {
  return async () => {
    const a = await source.search(query)
    if (!a.ok) throw Object.assign(new Error(a.failure.message || a.failure.code), { code: a.failure.code })
    return {
      matches: a.value.matches,
      searching: false,
      ...(a.value.truncated ? { truncated: true as const } : {}),
      ...(a.value.partial ? { partial: true as const } : {})
    }
  }
}

type Answered = TextSearchState & { answeredFor: string | null }
const NONE: Answered = { matches: [], searching: false, unavailable: false, answeredFor: null }
const searchable = (text: string): boolean => text !== '' && text.length <= TEXT_SEARCH_MAX_QUERY

/** The palette's text search on a server project (remote workspace screens design §2.6): one ask per query once typing
 *  pauses; an answer for a query no longer in the box is dropped (pollTextSearch's stop). */
export function useServerTextSearch(source: ServerSource | null, text: string, enabled: boolean): TextSearch {
  const [found, setFound] = useState<Answered>(NONE)
  const rootKey = source ? `${source.root.runtimeId}:${source.root.projectId}` : null
  const key = `${rootKey}\n${text}`
  useEffect(() => {
    if (!enabled || !source || !searchable(text)) {
      setFound(NONE)
      return
    }
    return pollTextSearch(
      searchAsk(source, text),
      (s) => setFound({ ...s, answeredFor: key }),
      () => setFound({ ...NONE, unavailable: true, answeredFor: key }),
      { delayMs: DEBOUNCE_MS, pollMs: DEBOUNCE_MS }
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rootKey, text, enabled])
  return {
    matches: found.matches,
    searching: found.searching,
    unavailable: found.unavailable,
    ...(found.truncated ? { truncated: true as const } : {}),
    ...(found.partial ? { partial: true as const } : {}),
    current: !enabled || source === null || !searchable(text) || found.answeredFor === key
  }
}
