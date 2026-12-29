// The Host's paired phones (Mobile M1 design §4.3, §6, §7, §11), beside the paired computers of controllers.ts and apart
// from them: a phone holds a key instead of a token, and is held to a grant. The records are in `<profile>/remote/phones.json`
// in the secret store, a file of their own because an older Astera reads `clients.json` and would fail on a record with no
// token. Memory changes first, so a removed phone is refused before its file write lands. An offer (the QR code), the
// request made with it and the challenges stay in memory: they live minutes and die with the Host.
import { createHash, randomBytes } from 'node:crypto'
import type { ControllerPrincipal } from '../core/host/orchProtocol'
import { savedGrant, type PhoneGrant } from '../core/remote/phoneGrant'
import { phoneAuthText, phonePairText } from '../core/remote/phoneText'
import { LAST_SEEN_EVERY_MS } from '../core/runtimes/registry'
import type { SecretStore } from '../core/secrets/secretStore'
import { cleanName } from './controllers'
import { phoneDigits, phoneKeyProblem, verifyPhone } from './phoneKeys'
import { createRecordSaves } from './recordSaves'

/** How long an offer waits for a phone, and a phone for the person. */
export const PHONE_OFFER_MS = 2 * 60_000
const CHALLENGE_MS = 30_000
/** A phone not connected for this long has to be paired again. */
export const PHONE_IDLE_MS = 30 * 24 * 60 * 60_000

export type PhonePlatform = 'ios' | 'android'

export interface PhoneRecord {
  /** `ph_` and a hash of the key: a phone whose "paired" answer was lost on the way still knows its own id, and one that
   *  pairs again with its key is the same phone. */
  id: string
  name: string
  /** Its public key: SPKI DER, base64url. Nothing here is a secret. */
  key: string
  platform?: PhonePlatform
  /** The app's version, as it said at its last sign-in. */
  version?: string
  addedAt: string
  lastSeenAt: string | null
  grant: PhoneGrant
}

export interface PhoneRecordsFile {
  load(): Promise<PhoneRecord[]>
  save(records: PhoneRecord[]): Promise<void>
}

const isDate = (v: unknown): v is string => typeof v === 'string' && !Number.isNaN(Date.parse(v))

/** One record as the file has it, or null when it is none: a phone that cannot be read whole is no phone. */
function savedPhone(v: unknown): PhoneRecord | null {
  const r = v as Partial<PhoneRecord> | null
  if (typeof r !== 'object' || r === null || typeof r.id !== 'string' || typeof r.name !== 'string' || typeof r.key !== 'string') return null
  const grant = savedGrant(r.grant)
  if (!grant || phoneKeyProblem(r.key) || !isDate(r.addedAt)) return null
  return {
    id: r.id,
    name: r.name,
    key: r.key,
    ...(r.platform === 'ios' || r.platform === 'android' ? { platform: r.platform } : {}),
    ...(typeof r.version === 'string' ? { version: r.version } : {}),
    addedAt: r.addedAt,
    lastSeenAt: isDate(r.lastSeenAt) ? r.lastSeenAt : null,
    grant
  }
}

export function phoneRecordsFile(store: SecretStore): PhoneRecordsFile {
  return {
    load: async () => {
      const text = await store.read('phones.json')
      if (text === null) return []
      const { phones } = JSON.parse(text) as { phones?: unknown }
      return Array.isArray(phones) ? phones.map(savedPhone).filter((r) => r !== null) : []
    },
    save: (records) => store.withLock((tx) => tx.write('phones.json', JSON.stringify({ phones: records }, null, 2)))
  }
}

/** What an offer has come to. `gone`: replaced, cancelled, or of a Host that ended. */
export type PhoneOfferState =
  | { state: 'waiting'; expiresAt: string }
  | { state: 'asked'; name: string; platform?: PhonePlatform; digits: string; until: string }
  | { state: 'paired'; phone: string }
  | { state: 'refused' | 'left' | 'expired' | 'failed' | 'gone' }

export type PhoneAsked = { ok: true; phone: PhoneRecord } | { ok: false; reason: 'unknown' | 'used' | 'expired' | 'key' | 'refused' | 'left' | 'failed' }

export type PhoneAnswered = { ok: true; phone: string | null } | { ok: false; reason: 'not-asked' | 'digits' | 'left' | 'failed'; message?: string }

type Conns = Array<{ linkGen: number; conn: string }>

/** One phone as the person sees it. */
export type PhoneRow = Omit<PhoneRecord, 'key'> & { connected: boolean; endsAt: string }

export interface PhoneRegistry {
  /** Reads the records file into memory. Writes wait for it, so none can save a set missing the loaded phones. */
  load(): Promise<void>
  /** The load that is running, settling either way; null when none is. */
  loading(): Promise<void> | null
  /** A new QR code's one-time part. It replaces the one before. */
  offer(): { id: string; offer: string; expiresAt: string } | { error: string }
  cancelOffer(id: string): void
  offerState(id: string): PhoneOfferState
  /** The newest QR code, whatever it came to; null when there is none, or it was taken back. */
  current(): ({ id: string } & PhoneOfferState) | null
  /** Its state once it is another than `seen`, or after `ms`. */
  waitOffer(id: string, seen: PhoneOfferState['state'], ms: number): Promise<PhoneOfferState>
  /** A phone that read the QR code. `waiting` is called once the person is asked, with how long they have; the promise
   *  settles when they answered, or the wait ended. */
  ask(a: { linkGen: number; conn: string; offer: string; key: string; name: string; platform?: PhonePlatform; signature: string; waiting?(ms: number): void }): Promise<PhoneAsked>
  /** The person's answer to the request with these digits. */
  answer(a: { id: string; digits: string } & ({ accept: true; grant: PhoneGrant; name?: string } | { accept: false })): Promise<PhoneAnswered>
  /** Phones are turned off: the QR code on a screen somewhere stops working. */
  dropOffers(): void
  /** What a connection has to sign. The same for an id nobody paired. */
  challenge(linkGen: number, conn: string, device: string): string
  /** Signs the connection in. Null for anything but the right signature of its own challenge by a phone still paired. */
  prove(linkGen: number, conn: string, signature: string, client: { version?: string }): PhoneRecord | null
  /** As the paired computers' registry: who a connection is, from this registry's own binding and record. */
  principalFor(linkGen: number, conn: string): ControllerPrincipal | null
  stillBound(linkGen: number, conn: string, id: string): boolean
  boundCount(linkGen: number, id: string): number
  unbind(linkGen: number, conn: string): void
  dropLink(linkGen: number): void
  /** Lets every connection go and names them, to be closed. */
  closeAll(): Conns
  /** A new name or grant. A new grant lets the phone's connections go: it signs in again and learns it. */
  set(id: string, to: { name?: string; grant?: PhoneGrant }): Promise<{ found: boolean; conns: Conns; saveError?: string }>
  revoke(id: string): Promise<{ found: boolean; conns: Conns; saveError?: string }>
  list(): PhoneRow[]
  /** The phones changed or removed here whose change is not on disk yet. */
  health(): { unsaved: string[] }
}

/** The offer there is, and the request made with it. `answering` is the moment its record is being written. */
interface Held {
  id: string
  hash: string
  expiresAt: number
  state: 'waiting' | 'asked' | 'answering' | 'paired' | 'refused' | 'left' | 'expired' | 'failed'
  phone?: string
  request?: { linkGen: number; conn: string; key: string; name: string; platform?: PhonePlatform; digits: string; until: number; settle(r: PhoneAsked): void }
}

const sha256 = (text: string): Buffer => createHash('sha256').update(text, 'utf8').digest()
const iso = (ms: number): string => new Date(ms).toISOString()
const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))

export function createPhoneRegistry(deps: {
  /** This computer's pinned key, or null before it has one. */
  fingerprint: () => string | null
  now?: () => number
  random?: (bytes: number) => Buffer
  records?: PhoneRecordsFile
}): PhoneRegistry {
  const now = deps.now ?? (() => Date.now())
  const random = deps.random ?? randomBytes
  const records = new Map<string, PhoneRecord>()
  let loading: Promise<void> | null = null
  /** A failed load, kept: every later write fails the same way instead of saving a set missing what it could not read. */
  let loadFailed: unknown = null
  const saves = createRecordSaves(async () => {
    if (loadFailed !== null) throw loadFailed
    if (deps.records) await deps.records.save([...records.values()])
  })

  const bindings = new Map<string, string>()
  const challenges = new Map<string, { device: string; nonce: string; until: number }>()
  const bindKey = (linkGen: number, conn: string): string => `${linkGen}\u0000${conn}`
  const connOf = (k: string): { linkGen: number; conn: string } => {
    const [gen, conn] = k.split('\u0000')
    return { linkGen: Number(gen), conn }
  }
  /** Lets the connections of `id` (or of every phone) go, and names them. */
  const letGo = (id?: string): Conns => {
    const keys = [...bindings].filter(([, bound]) => id === undefined || bound === id).map(([k]) => k)
    for (const k of keys) bindings.delete(k)
    return keys.map(connOf)
  }

  // ---- the offer ----
  let held: Held | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  const watchers = new Set<() => void>()
  const move = (h: Held, state: Held['state'], reason?: Exclude<PhoneAsked, { ok: true }>['reason']): void => {
    h.state = state
    if (reason) h.request?.settle({ ok: false, reason })
    for (const w of [...watchers]) w()
  }
  const endAt = (h: Held, ms: number): void => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      if (h.state === 'waiting' || h.state === 'asked') move(h, 'expired', 'expired')
    }, ms)
    timer.unref?.()
  }
  /** Ends the offer there is, whatever it waits for. One whose record is being written sees it once the write is over. */
  const drop = (): void => {
    const h = held
    held = null
    if (timer) clearTimeout(timer)
    if (h) move(h, h.state === 'paired' ? 'paired' : 'refused', 'refused')
  }
  const stateOf = (id: string): PhoneOfferState => {
    const h = held
    if (h?.id !== id) return { state: 'gone' }
    const r = h.request
    if (h.state === 'waiting') return { state: 'waiting', expiresAt: iso(h.expiresAt) }
    if ((h.state === 'asked' || h.state === 'answering') && r) return { state: 'asked', name: r.name, ...(r.platform ? { platform: r.platform } : {}), digits: r.digits, until: iso(r.until) }
    if (h.state === 'paired' && h.phone) return { state: 'paired', phone: h.phone }
    return { state: h.state as 'refused' | 'left' | 'expired' | 'failed' }
  }
  /** A connection is gone: a request it made goes with it. */
  const left = (linkGen: number, conn?: string): void => {
    const r = held?.request
    if (!held || !r || r.linkGen !== linkGen || (conn !== undefined && r.conn !== conn)) return
    if (held.state === 'asked' || held.state === 'answering') move(held, 'left', 'left')
  }

  // ---- how long a pairing lasts ----
  const isBound = (id: string): boolean => [...bindings.values()].includes(id)
  const endOf = (r: Pick<PhoneRecord, 'lastSeenAt' | 'addedAt'>): number => Date.parse(r.lastSeenAt ?? r.addedAt) + PHONE_IDLE_MS
  /** Forgets the phones nobody used for thirty days. One that is connected is in use, however long ago it signed in. */
  const sweep = (): void => {
    let any = false
    for (const r of records.values()) if (now() > endOf(r) && !isBound(r.id)) any = records.delete(r.id) || any
    // A write that fails costs nothing: the next Host finds the same phones too old
    if (any) void saves.save().catch(() => undefined)
  }
  /** Written at most once a minute, as for the paired computers. */
  const seen = (id: string, over: { version?: string } = {}): void => {
    const r = records.get(id)
    if (!r) return
    const due = r.lastSeenAt === null || now() - Date.parse(r.lastSeenAt) >= LAST_SEEN_EVERY_MS
    records.set(id, { ...r, ...over, ...(due ? { lastSeenAt: iso(now()) } : {}) })
    if (due) void saves.save().catch(() => undefined)
  }
  /** After a change the person asked for: a write that failed is said, and tried again. */
  const saveChange = async (id: string): Promise<{ saveError?: string }> => {
    try {
      await saves.save()
      return {}
    } catch (e) {
      saves.retry(id)
      return { saveError: messageOf(e) }
    }
  }

  return {
    load: () => {
      const run = (async () => {
        if (!deps.records) return
        for (const r of await deps.records.load()) if (!records.has(r.id)) records.set(r.id, r)
      })()
      loading = run
      return run.then(
        () => void (loading = null),
        (e: unknown) => {
          loading = null
          loadFailed = e
          throw e
        }
      )
    },
    loading: () => (loading ? loading.catch(() => {}) : null),

    offer: () => {
      if (deps.fingerprint() === null) return { error: 'this computer has no key of its own yet' }
      drop()
      const offer = random(16).toString('base64url')
      const h: Held = { id: random(8).toString('hex'), hash: sha256(offer).toString('hex'), expiresAt: now() + PHONE_OFFER_MS, state: 'waiting' }
      held = h
      endAt(h, PHONE_OFFER_MS)
      return { id: h.id, offer, expiresAt: iso(h.expiresAt) }
    },
    cancelOffer: (id) => {
      if (held?.id === id) drop()
    },
    dropOffers: drop,
    offerState: stateOf,
    current: () => (held ? { id: held.id, ...stateOf(held.id) } : null),
    waitOffer: (id, last, ms) =>
      new Promise((resolve) => {
        const done = (): void => {
          clearTimeout(end)
          watchers.delete(look)
          resolve(stateOf(id))
        }
        const look = (): void => {
          if (stateOf(id).state !== last) done()
        }
        const end = setTimeout(done, ms)
        watchers.add(look)
        look()
      }),

    ask: async (a) => {
      if (loading) await loading.catch(() => {})
      const h = held
      const fingerprint = deps.fingerprint()
      // 128 random bits: nothing is learnt from how long this comparison takes, or from being told it was used
      if (!h || fingerprint === null || sha256(a.offer).toString('hex') !== h.hash) return { ok: false, reason: 'unknown' }
      if (h.state === 'expired' || (h.state === 'waiting' && now() > h.expiresAt)) return { ok: false, reason: 'expired' }
      if (h.state !== 'waiting') return { ok: false, reason: 'used' }
      if (phoneKeyProblem(a.key) || !verifyPhone(a.key, phonePairText({ fingerprint, offer: a.offer, key: a.key }), a.signature)) return { ok: false, reason: 'key' }
      return await new Promise<PhoneAsked>((settle) => {
        h.request = {
          linkGen: a.linkGen,
          conn: a.conn,
          key: a.key,
          name: cleanName(a.name) || 'phone',
          ...(a.platform ? { platform: a.platform } : {}),
          digits: phoneDigits({ fingerprint, offer: a.offer, key: a.key }),
          until: now() + PHONE_OFFER_MS,
          settle
        }
        endAt(h, PHONE_OFFER_MS)
        move(h, 'asked')
        a.waiting?.(PHONE_OFFER_MS)
      })
    },
    answer: async (a) => {
      const h = held
      const r = h?.request
      if (!h || h.id !== a.id || h.state !== 'asked' || !r || now() > r.until) return { ok: false, reason: 'not-asked' }
      if (a.digits !== r.digits) return { ok: false, reason: 'digits' }
      if (!a.accept) {
        move(h, 'refused', 'refused')
        return { ok: true, phone: null }
      }
      h.state = 'answering'
      const id = `ph_${sha256(r.key).subarray(0, 16).toString('base64url')}`
      const before = records.get(id)
      const phone: PhoneRecord = {
        id,
        name: cleanName(a.name ?? '') || r.name,
        key: r.key,
        ...(r.platform ? { platform: r.platform } : {}),
        addedAt: iso(now()),
        lastSeenAt: null,
        grant: a.grant
      }
      records.set(id, phone)
      const takeBack = (): void => void (before ? records.set(id, before) : records.delete(id))
      try {
        await saves.save()
      } catch (e) {
        // A phone whose record is not on disk would be lost at the next restart while it thought itself paired
        takeBack()
        if (h.state === 'answering') move(h, 'failed', 'failed')
        return { ok: false, reason: 'failed', message: messageOf(e) }
      }
      // It went away, or the offer was dropped, while the record was being written
      if (h.state !== 'answering') {
        takeBack()
        await saveChange(id)
        return { ok: false, reason: 'left' }
      }
      h.phone = id
      move(h, 'paired')
      r.settle({ ok: true, phone })
      return { ok: true, phone: id }
    },

    challenge: (linkGen, conn, device) => {
      const nonce = random(32).toString('base64url')
      challenges.set(bindKey(linkGen, conn), { device, nonce, until: now() + CHALLENGE_MS })
      return nonce
    },
    prove: (linkGen, conn, signature, client) => {
      const k = bindKey(linkGen, conn)
      const c = challenges.get(k)
      challenges.delete(k)
      sweep()
      const r = c ? records.get(c.device) : undefined
      const fingerprint = deps.fingerprint()
      if (!c || !r || fingerprint === null || now() > c.until) return null
      if (!verifyPhone(r.key, phoneAuthText({ fingerprint, device: r.id, nonce: c.nonce }), signature)) return null
      bindings.set(k, r.id)
      seen(r.id, client.version !== undefined ? { version: client.version } : {})
      return records.get(r.id) ?? null
    },
    principalFor: (linkGen, conn) => {
      const r = records.get(bindings.get(bindKey(linkGen, conn)) ?? '')
      return r ? { clientId: r.id, name: r.name, permission: 'read-only', kind: 'person', phone: r.grant } : null
    },
    stillBound: (linkGen, conn, id) => bindings.get(bindKey(linkGen, conn)) === id && records.has(id),
    boundCount: (linkGen, id) => [...bindings].filter(([k, bound]) => bound === id && connOf(k).linkGen === linkGen).length,
    unbind: (linkGen, conn) => {
      const k = bindKey(linkGen, conn)
      const id = bindings.get(k)
      bindings.delete(k)
      challenges.delete(k)
      if (id !== undefined) seen(id)
      left(linkGen, conn)
    },
    dropLink: (linkGen) => {
      for (const k of [...bindings.keys(), ...challenges.keys()]) {
        if (connOf(k).linkGen !== linkGen) continue
        const id = bindings.get(k)
        bindings.delete(k)
        challenges.delete(k)
        if (id !== undefined) seen(id)
      }
      left(linkGen)
    },
    closeAll: () => letGo(),

    set: async (id, to) => {
      if (loading) await loading.catch(() => {})
      const r = records.get(id)
      if (!r) return { found: false, conns: [] }
      records.set(id, { ...r, name: cleanName(to.name ?? '') || r.name, grant: to.grant ?? r.grant })
      const conns = to.grant ? letGo(id) : []
      return { found: true, conns, ...(await saveChange(id)) }
    },
    revoke: async (id) => {
      // After the load, or a record still being read would come back after its removal
      if (loading) await loading.catch(() => {})
      const found = records.delete(id)
      const conns = letGo(id)
      // The connections are named even when the file could not be written: the phone is refused already
      return found ? { found, conns, ...(await saveChange(id)) } : { found, conns }
    },
    list: () => {
      sweep()
      return [...records.values()].map(({ key: _key, ...r }) => ({ ...r, connected: isBound(r.id), endsAt: iso(isBound(r.id) ? now() + PHONE_IDLE_MS : endOf(r)) }))
    },
    health: () => ({ unsaved: saves.unsaved() })
  }
}
