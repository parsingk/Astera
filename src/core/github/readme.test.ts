// The README presents the GitHub lifecycle in every language it is written in (GitHub lifecycle G8): Astera carries a
// Job from a GitHub issue to a pull request, and the merge stays the person's call. The README is a short landing page
// since 2026-12-01, so the New Job switch and Settings › GitHub are named in the guide on astera.run, which the entry
// links.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'
import type { Lang } from '../i18n'

const READMES: [string, Lang][] = [
  ['README.md', 'en'],
  ['README.ko.md', 'ko'],
  ['README.ja.md', 'ja'],
  ['README.es.md', 'es']
]

/** What the entry promises a person, in each README: Astera stops at the pull request, and merging is up to them. */
const MERGE_IS_YOURS: Record<Lang, string> = {
  en: 'Merging stays your call',
  ko: '병합은 직접 결정합니다',
  ja: 'マージするかどうかは自分で決めます',
  es: 'La fusión sigue siendo decisión tuya'
}

/** A README wraps its lines anywhere, so whitespace is dropped before comparing. */
const squash = (s: string): string => s.replace(/\s+/g, '')

describe('the README’s GitHub lifecycle entry', () => {
  it.each(READMES)('%s leaves the merge to the person and links the guide’s GitHub lifecycle section', (file, lang) => {
    const readme = squash(readFileSync(path.join(__dirname, '../../..', file), 'utf8'))
    expect(readme).toContain(squash(MERGE_IS_YOURS[lang]))
    expect(readme).toContain('#github-lifecycle)')
  })
})
