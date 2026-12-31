// The app tells its person of what is new (lib/notices.ts), on the screen and off it. It is there before the first screen is:
// Android may start the app with none.
import { getLocales } from 'expo-localization'
import { useFocusEffect } from 'expo-router'
import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { AppState, Platform } from 'react-native'
import Link from '../modules/astera-link'
import { after, client, isReady, lock, onStart, prefs, stateOf } from './client'
import { isGone } from './lib/computer'
import { isComing } from './lib/link'
import { createCards, createLooking, createTelling, subjectSeen, type Card, type Looked, type NoticeState } from './lib/notices'
import type { Asking } from './ui/Ask'
import { languageOf, sayIn, type Language } from './words'

const isAndroid = Platform.OS === 'android'
export const cards = createCards(after)
/** What the screens show, the one on top last. */
const looked: Looked[] = []

const language = (): Language => {
  const { language: chosen } = prefs.now()
  return chosen === 'system' ? languageOf(getLocales().map((l) => l.languageCode)) : chosen
}
const telling = createTelling({
  phone: {
    noticeState: () => Link.noticeState(),
    noticeShow: (n) => Link.noticeShow(n),
    noticeDrop: (keys) => Link.noticeDrop(keys),
    noticeKeys: () => Link.noticeKeys(),
    ...(isAndroid ? { hold: (l) => Link.hold(l) } : { look: (on) => Link.look(on) })
  },
  cards, now: Date.now, prefs: prefs.now, language,
  onScreen: () => AppState.currentState !== 'background' && lock.is() !== 'locked',
  seeing: () => {
    const at = looked.at(-1)
    return at ? { runtimeId: at.runtimeId, subject: subjectSeen(at, client.computers().find((c) => c.runtimeId === at.runtimeId)?.activity.value ?? []) } : null
  },
  computers: () =>
    client.computers().filter((c) => !isGone(c)).map((c) => {
      const s = stateOf(c)
      return { runtimeId: c.runtimeId, name: c.name, there: s.at === 'live' || isComing(s), news: c.news }
    })
})

let named: Language | null = null
/** Not before it is known which computers there are: what is up from an earlier start may be theirs. */
export function tell(): void {
  if (!isReady()) return
  if (isAndroid && named !== language()) {
    named = language()
    const t = sayIn(named)
    Link.noticeNames({ asks: t('notices.asks'), ends: t('notices.ends'), replies: t('notices.replies'), hold: t('notices.hold') })
  }
  telling.tell()
}
onStart(tell)
client.on(tell)
prefs.on(tell)
lock.on(tell)
AppState.addEventListener('change', tell)
// Switched off in the phone's settings meanwhile, notices are no reason to go on
if (isAndroid) Link.addListener('tick', tell)

/** The person changes what the phone lets the app do outside of it. Android's is there with the app; an iPhone says so after. */
function onPhone(cb: () => void): () => void {
  const heard = [AppState.addEventListener('change', cb), ...(isAndroid ? [] : [Link.addListener('settings', cb)])]
  return () => heard.forEach((h) => h.remove())
}
if (!isAndroid) {
  Link.addListener('settings', tell)
  const look = createLooking({
    looking: () => Link.looking(),
    ready: new Promise<void>((ready) => {
      const at = (): void => void (isReady() && ready())
      onStart(at)
      at()
    }),
    visit: client.visit, tell,
    kept: () => new Promise((then) => after(300, then)),
    looked: (id) => Link.looked(id)
  })
  // Of the one the app was started for it was told before anybody listened
  Link.addListener('look', () => void look())
  void look()
}

export const useNoticeState = (): NoticeState => useSyncExternalStore(onPhone, () => Link.noticeState())
/** An iPhone's: whether it starts the app now and then. */
export const useWakes = (): boolean => useSyncExternalStore(onPhone, () => isAndroid || Link.wakes() === 'on')
/** Asks the phone where it still lets an app ask, else leads to its settings: whoever comes back from there with them on wanted
 *  that here. */
export async function turnOn(): Promise<void> {
  const state = Link.noticeState()
  if (state === 'ask' && !(await Link.noticeAsk())) return
  prefs.set({ notices: true })
  if (state === 'off') Link.noticeSettings()
}

/** The person looks at this while the screen that calls it is the one on top. */
export function useSeeing(runtimeId: string, kind: Looked['kind'], id: string): void {
  useFocusEffect(
    useCallback(() => {
      const at: Looked = { runtimeId, kind, id }
      looked.push(at)
      tell()
      return () => void looked.splice(looked.indexOf(at), 1)
    }, [runtimeId, kind, id])
  )
}
export const useCard = (): Card | null => useSyncExternalStore(cards.on, cards.now)
/** While `is`, the one that calls it is over every screen, and a card would not be seen. */
export function useCovers(is: boolean): void {
  useEffect(() => (is ? cards.cover() : undefined), [is])
}

/** What is asked, over whatever screen is up. */
export interface Over {
  runtimeId: string
  asking: Asking
}
let asked: Over | null = null
const askers = new Set<() => void>()
export function ask(over: Over | null): void {
  asked = over
  askers.forEach((cb) => cb())
}
export const useAsked = (): Over | null =>
  useSyncExternalStore(
    (cb) => {
      askers.add(cb)
      return () => void askers.delete(cb)
    },
    () => asked
  )
