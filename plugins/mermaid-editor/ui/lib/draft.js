// The Mermaid editor's drafts (PE-F design): a panel cannot stop its own close (turning the plugin off, updating or
// removing it closes its panels), so unsaved source is kept in the panel's storage and offered back when that file opens
// again. A draft is keyed by the revision it was edited against and its block. One storage write carries at most
// 64 KiB of JSON and the bridge answers 20 calls a second, so each draft is a key of its own, listed in one small index
// key. A classic script with no DOM: tested in Node (test/draft.test.ts).
'use strict'
;(() => {
  const DRAFT_MAX_JSON = 60000
  const DRAFTS_KEPT = 20
  const INDEX_KEY = 'drafts:index'

  const draftKey = (revision, index) => `draft:${revision}:${index}`

  /** A draft to store, with its index entry; too large when one storage write could not carry it. */
  function makeDraft(d) {
    const key = draftKey(d.revision, d.index)
    const value = { v: 1, name: d.name, revision: d.revision, index: d.index, line: d.line, source: d.source, savedAt: d.now }
    if (JSON.stringify(value).length > DRAFT_MAX_JSON) return { ok: false, reason: 'too-large' }
    return { ok: true, key, value, entry: { key, name: d.name, revision: d.revision, index: d.index, line: d.line, savedAt: d.now } }
  }

  const isEntry = (e) =>
    e !== null &&
    typeof e === 'object' &&
    typeof e.key === 'string' &&
    typeof e.name === 'string' &&
    typeof e.revision === 'string' &&
    Number.isInteger(e.index) &&
    Number.isInteger(e.line) &&
    typeof e.savedAt === 'number'

  /** The index as storage answered it, which may be missing or written by another version: its well-formed entries. */
  const readIndex = (value) =>
    Array.isArray(value)
      ? value.filter(isEntry).map((e) => ({ key: e.key, name: e.name, revision: e.revision, index: e.index, line: e.line, savedAt: e.savedAt }))
      : []

  const newestFirst = (a, b) => b.savedAt - a.savedAt

  /** The index with `entry` written: one entry per key, newest first, at most DRAFTS_KEPT; `drop` names the keys pushed
   *  out, whose drafts the panel deletes. */
  function indexAfterWrite(index, entry) {
    const all = [entry, ...index.filter((e) => e.key !== entry.key)].sort(newestFirst)
    return { index: all.slice(0, DRAFTS_KEPT), drop: all.slice(DRAFTS_KEPT).map((e) => e.key) }
  }

  const indexAfterRemove = (index, key) => index.filter((e) => e.key !== key)

  /** The drafts to offer for a file just opened: those edited against this very revision, and those of a file of the
   *  same name edited against another (the file changed since, or it is another file of that name), newest first. */
  function draftsFor(index, file) {
    const mine = index.filter((e) => e.name === file.name).sort(newestFirst)
    return { exact: mine.filter((e) => e.revision === file.revision), older: mine.filter((e) => e.revision !== file.revision) }
  }

  ;(globalThis.mermaidEditor ??= {}).draft = {
    DRAFT_MAX_JSON,
    DRAFTS_KEPT,
    INDEX_KEY,
    draftKey,
    makeDraft,
    readIndex,
    indexAfterWrite,
    indexAfterRemove,
    draftsFor
  }
})()
