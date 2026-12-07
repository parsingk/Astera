// @ts-check
// Report back (batch D design §6): when a Run of a Job made from one of this plugin's issues reaches completed or failed,
// a card offers to tell the issue: a comment the panel prefills from the evidence kept here (the Job's title, the Run's
// outcome and ordinal, its Tasks, the commit its work ended on, the pull request) in the person's language, which they
// can edit, and a transition they may pick (none is picked). Nothing goes to Jira until they press Send, and only through
// a connection Astera lets the plugin send to.
//
// A Job's outcome is not final (a retried Task or a new one turns it back to running, `jobs.run` starts a new Run), so a
// card belongs to one ending, kept by Run id and outcome: an unsent card follows its Run (replaced when the Run ends
// another way, withdrawn while it runs again), and an ending sent or dismissed is never offered again. A comment that went
// when the move after it failed is not posted again by the retry. Every write goes through one queue.
import { loadUi } from './ui.mjs'
import { projectKeyOf } from './watches.mjs'

export const CARDS_KEY = 'reports:cards'
export const DONE_KEY = 'reports:done'
export const DONE_MAX = 2000
/** When the plugin first looked for endings (epoch ms): a Run made before it is not offered. */
export const SINCE_KEY = 'reports:since'
export const CARDS_MAX = 100
const COMMENT_MAX = 10_000
const TASKS_MAX = 30
const ITEM = /^([A-Za-z0-9_-]{1,64}):(\d{1,18})$/
const ENDINGS = ['completed', 'failed']

/** @typedef {{ jobTitle: string, ordinal: number, outcome: string, tasks: { title: string, status: string }[], head?: string, prUrl?: string }} Evidence */
/** @typedef {{ id: string, projectKey: string, connectionId: string, issueId: string, key: string, jobId: string, runId: string, outcome: string, evidence: Evidence, state: 'open' | 'sending' | 'failed', error?: string, commentSent?: boolean }} Card */
/** @typedef {{ get(key: string): Promise<unknown>, set(key: string, value: unknown): Promise<void> }} Storage */
/** @typedef {{ status: number, headers: Record<string, string>, text: string, json?: unknown }} Answer */
/** @typedef {{ id: string }} Conn */

/** @param {unknown} x @returns {x is Record<string, unknown>} */
const isObject = (x) => typeof x === 'object' && x !== null && !Array.isArray(x)

/**
 * @param {{
 *   storage: Storage,
 *   connections: { get(id: string): Promise<Conn | undefined>, canSend(c: Conn): Promise<boolean>, request(c: Conn, r: { method: string, path: string, body?: unknown }): Promise<Answer> },
 *   astera: { jobs: { list(): Promise<{ items: readonly any[] }> }, runs: { list(f: { jobId: string }): Promise<{ items: readonly any[] }> }, tasks: { list(f: { runId: string, brief?: boolean }): Promise<{ items: readonly any[] }> } },
 *   pluginId: string,
 *   onCount: (open: number) => void,
 *   post: (message: unknown) => void,
 *   now: () => number
 * }} d
 */
export function createReports(d) {
  const jira = loadUi()
  /** The cards this process is sending now: a card stored as sending that is not here was left by a process that stopped. */
  /** @type {Set<string>} */
  const sendingNow = new Set()
  /** @type {Promise<unknown>} */
  let chain = Promise.resolve()
  /** @template T @param {() => Promise<T>} fn @returns {Promise<T>} */
  const serial = (fn) => {
    const r = chain.then(fn)
    chain = r.catch(() => {})
    return r
  }

  /** @returns {Promise<Card[]>} */
  async function readCards() {
    const v = await d.storage.get(CARDS_KEY)
    return Array.isArray(v) ? v.filter((x) => isObject(x) && typeof x.id === 'string' && typeof x.runId === 'string' && typeof x.issueId === 'string') : []
  }
  /** @returns {Promise<string[]>} */
  async function readDone() {
    const v = await d.storage.get(DONE_KEY)
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []
  }
  /** @param {Card[]} cards */
  async function count(cards) {
    d.onCount(cards.length)
  }
  /** @param {string} ending */
  const markDone = async (ending) => {
    const done = await readDone()
    if (!done.includes(ending)) await d.storage.set(DONE_KEY, [...done, ending].slice(-DONE_MAX))
  }

  /** The evidence of a Run's ending, from what the read permissions give. @param {any} job @param {any} run */
  async function evidenceOf(job, run) {
    const tasks = await d.astera.tasks.list({ runId: run.id, brief: true }).catch(() => ({ items: [] }))
    // The name Astera shows the Job by: the item's title its source keeps (the objective's first line is Astera's own
    // "Resolve Jira ENG-7 (address)." sentence), else that first line
    const objective = typeof job.objective === 'string' ? job.objective : ''
    const title = isObject(job.source) && typeof job.source.title === 'string' && job.source.title.trim() !== '' ? job.source.title : objective.split('\n', 1)[0]
    return {
      jobTitle: title.slice(0, 300),
      ordinal: typeof run.ordinal === 'number' ? run.ordinal : 1,
      outcome: String(run.outcome),
      tasks: (Array.isArray(tasks.items) ? tasks.items : [])
        .filter(isObject)
        .slice(0, TASKS_MAX)
        .map((t) => ({ title: String(t.title ?? '').slice(0, 200), status: String(t.status ?? '') })),
      ...(isObject(run.git) && typeof run.git.head === 'string' ? { head: run.git.head } : {}),
      ...(isObject(run.github) && isObject(run.github.pr) && typeof run.github.pr.url === 'string' ? { prUrl: run.github.pr.url } : {})
    }
  }

  /** The cards of every ending now: new ones for endings not offered before, unsent ones following their Run. A Run made
   *  before the plugin first looked (the history an install finds, or a reinstall that wiped storage) is not offered,
   *  and only an ending that gets a new card has its Tasks read. */
  async function refresh() {
    const stored = await d.storage.get(SINCE_KEY)
    const since = typeof stored === 'number' ? stored : d.now()
    if (typeof stored !== 'number') await d.storage.set(SINCE_KEY, since)
    const jobs = (await d.astera.jobs.list()).items.filter((j) => isObject(j) && isObject(j.source) && j.source.id === d.pluginId && typeof j.source.itemId === 'string')
    /** @type {Map<string, { job: any, run: any }>} */
    const runs = new Map()
    for (const job of jobs) for (const run of (await d.astera.runs.list({ jobId: job.id })).items) if (isObject(run) && typeof run.id === 'string') runs.set(run.id, { job, run })
    const doneBefore = new Set(await readDone())
    const cardedBefore = new Set((await readCards()).map((c) => c.id))
    /** @param {any} run */
    const wanted = (run) =>
      ENDINGS.includes(run.outcome) &&
      !doneBefore.has(`${run.id}:${run.outcome}`) &&
      !cardedBefore.has(`report:${run.id}:${run.outcome}`) &&
      !(typeof run.createdAt === 'string' && Date.parse(run.createdAt) < since)
    /** @type {Map<string, Evidence>} */
    const evidence = new Map()
    for (const { job, run } of runs.values()) if (wanted(run)) evidence.set(run.id, await evidenceOf(job, run))
    await serial(async () => {
      // An ending whose Run is gone is forgotten, so the list stays the size of the Runs there are
      const doneList = await readDone()
      const doneKept = doneList.filter((e) => runs.has(e.slice(0, e.lastIndexOf(':'))))
      if (doneKept.length !== doneList.length) await d.storage.set(DONE_KEY, doneKept)
      const done = new Set(doneKept)
      const before = await readCards()
      /** @type {Card[]} */
      const cards = []
      for (const stored of before) {
        // A send a stopped process left halfway is offered again as failed (a comment it may have posted is unknown)
        const c = stored.state === 'sending' && !sendingNow.has(stored.id) ? { ...stored, state: /** @type {'failed'} */ ('failed'), error: 'interrupted' } : stored
        const now = runs.get(c.runId)
        // A card being sent stays; one whose Run ended another way, runs again or is gone goes (its ending was not sent)
        if (c.state === 'sending' || (now && now.run.outcome === c.outcome)) cards.push(c)
      }
      for (const { job, run } of runs.values()) {
        if (!ENDINGS.includes(run.outcome)) continue
        const id = `report:${run.id}:${run.outcome}`
        if (done.has(`${run.id}:${run.outcome}`) || cards.some((c) => c.id === id)) continue
        const m = ITEM.exec(job.source.itemId)
        const ev = evidence.get(run.id)
        if (!m || !ev) continue
        const label = typeof job.source.label === 'string' ? job.source.label.replace(/^Jira /, '') : m[2]
        cards.push({
          id,
          projectKey: projectKeyOf(String(job.cwd ?? '')),
          connectionId: m[1],
          issueId: m[2],
          key: label,
          jobId: job.id,
          runId: run.id,
          outcome: run.outcome,
          evidence: ev,
          state: 'open'
        })
      }
      // At most CARDS_MAX, the newest; a card being sent is never dropped
      while (cards.length > CARDS_MAX) {
        const i = cards.findIndex((c) => c.state !== 'sending')
        if (i < 0) break
        cards.splice(i, 1)
      }
      if (JSON.stringify(cards) !== JSON.stringify(before)) await d.storage.set(CARDS_KEY, cards)
      await count(cards)
      if (JSON.stringify(cards) !== JSON.stringify(before)) d.post({ t: 'reports' })
    })
  }

  /** @param {string} id */
  const cardOf = async (id) => (await readCards()).find((c) => c.id === id)

  /** @param {string} id @param {(c: Card) => void} change */
  const updateCard = (id, change) =>
    serial(async () => {
      const cards = await readCards()
      const c = cards.find((x) => x.id === id)
      if (!c) return
      change(c)
      await d.storage.set(CARDS_KEY, cards)
    })

  /** @param {Conn} c @param {{ method: string, path: string, body?: unknown }} r */
  async function ask(c, r) {
    const a = await d.connections.request(c, r)
    const k = jira.classify(a.status, a.headers, d.now())
    if (k.kind !== 'ok') throw new Error(`Jira answered ${a.status}${k.kind === 'auth' ? ': the token was refused' : k.kind === 'forbidden' ? ': the token may not do this' : ''}`)
    return a
  }

  return {
    refresh,

    /** The cards of a project. @param {string} projectKey */
    async cardsFor(projectKey) {
      return (await readCards()).filter((c) => c.projectKey === projectKey)
    },

    /** The transitions Jira allows for a card's issue now. @param {string} id */
    async transitions(id) {
      const card = await cardOf(id)
      if (!card) return []
      const c = await d.connections.get(card.connectionId)
      if (!c) return []
      const a = await ask(c, { method: 'GET', path: `/issue/${card.issueId}/transitions` })
      const list = isObject(a.json) && Array.isArray(a.json.transitions) ? a.json.transitions : []
      return list
        .filter((t) => isObject(t) && typeof t.id === 'string')
        .map((t) => ({ id: t.id, name: typeof t.name === 'string' ? t.name : t.id, to: isObject(t.to) && typeof t.to.name === 'string' ? t.to.name : '' }))
    },

    /**
     * The person pressed Send: the comment (the text as they left it) and, when one is chosen, the transition.
     * @param {string} id @param {{ comment: unknown, transitionId?: unknown }} input
     * @returns {Promise<{ ok: true } | { ok: false, problem: string, detail?: string }>}
     */
    async send(id, input) {
      const comment = typeof input.comment === 'string' ? input.comment.trim() : ''
      if (comment === '') return { ok: false, problem: 'pEmpty' }
      if (comment.length > COMMENT_MAX) return { ok: false, problem: 'pTooLong' }
      const transitionId = typeof input.transitionId === 'string' && /^\d{1,12}$/.test(input.transitionId) ? input.transitionId : null
      const seen = await cardOf(id)
      if (!seen || seen.state === 'sending') return { ok: false, problem: 'pGone' }
      const c = await d.connections.get(seen.connectionId)
      if (!c) return { ok: false, problem: 'pNoConnection' }
      if (!(await d.connections.canSend(c))) return { ok: false, problem: 'pReadOnly' }
      // The card is read again and claimed in one step of the write queue: a second Send, a dismiss or a refresh that
      // withdrew it in the meantime leaves nothing to post
      const card = await serial(async () => {
        const cards = await readCards()
        const x = cards.find((y) => y.id === id)
        if (!x || x.state === 'sending' || sendingNow.has(id)) return null
        x.state = 'sending'
        delete x.error
        sendingNow.add(id)
        await d.storage.set(CARDS_KEY, cards)
        return x
      })
      if (!card) return { ok: false, problem: 'pGone' }
      let commentSent = card.commentSent === true
      try {
        if (!commentSent) {
          await ask(c, { method: 'POST', path: `/issue/${card.issueId}/comment`, body: { body: jira.textToAdf(comment) } })
          commentSent = true
        }
        if (transitionId !== null) await ask(c, { method: 'POST', path: `/issue/${card.issueId}/transitions`, body: { transition: { id: transitionId } } })
      } catch (e) {
        const error = e instanceof Error ? e.message : String(e)
        await updateCard(id, (x) => {
          x.state = 'failed'
          x.error = error
          if (commentSent) x.commentSent = true
        })
        sendingNow.delete(id)
        d.post({ t: 'reports' })
        return { ok: false, problem: 'pFailed', detail: error }
      }
      sendingNow.delete(id)
      await serial(async () => {
        await markDone(`${card.runId}:${card.outcome}`)
        const cards = (await readCards()).filter((x) => x.id !== id)
        await d.storage.set(CARDS_KEY, cards)
        await count(cards)
      })
      d.post({ t: 'reports' })
      return { ok: true }
    },

    /** The person dismissed a card: that ending is never offered again. @param {string} id */
    async dismiss(id) {
      await serial(async () => {
        const cards = await readCards()
        const card = cards.find((x) => x.id === id)
        if (!card || card.state === 'sending') return
        await markDone(`${card.runId}:${card.outcome}`)
        const left = cards.filter((x) => x.id !== id)
        await d.storage.set(CARDS_KEY, left)
        await count(left)
      })
      d.post({ t: 'reports' })
    },

    /** Every card of a connection removed (the connection went). @param {string} connectionId */
    async removeByConnection(connectionId) {
      await serial(async () => {
        const left = (await readCards()).filter((x) => x.connectionId !== connectionId)
        await d.storage.set(CARDS_KEY, left)
        await count(left)
      })
      d.post({ t: 'reports' })
    }
  }
}
