import { NativeModule, requireNativeModule, requireNativeView } from 'expo'
import type { Ref } from 'react'
import type { NativeSyntheticEvent, StyleProp, ViewStyle } from 'react-native'

export type NetworkKind = 'wifi' | 'mobile' | 'vpn' | 'other' | 'none'

type Told = {
  line(e: { id: string; text: string }): void
  end(e: { id: string }): void
  /** `first`: only what there is, at the start, and no change of it. */
  network(e: { kind: NetworkKind; first?: boolean }): void
  denied(): void
  /** A film is read here, or its reader stands here for want of it. */
  need(e: { id: string; offset: number; length: number }): void
  /** Android began to keep the app at work off the screen, or stopped to. */
  held(e: { on: boolean }): void
  /** A quarter of an hour is over, for an app that is held: a phone at rest runs no timer. */
  tick(): void
  /** iOS started the app to look. */
  look(): void
  /** What the person lets the app do on an iPhone is not what it was. */
  settings(): void
}

export type NoticeKind = 'asks' | 'ends' | 'replies'
export interface Notice {
  /** Another with the same one takes its place. */
  key: string
  channel: NoticeKind
  title: string
  text: string
  /** What a press opens. */
  link: string
  /** When what it tells of was. */
  at: number
  /** It says nothing of the work, and may be read on any lock screen. */
  plain: boolean
}

declare class AsteraLinkModule extends NativeModule<Told> {
  /** Rejects with the code `OTHER_COMPUTER` where the key is another, `UNREACHABLE` for anything else. */
  connect(id: string, address: string, port: number, pin: string): Promise<void>
  /** Lines come from here on. */
  start(id: string): void
  send(id: string, line: string): void
  close(id: string): void
  makeKey(id: string): Promise<string>
  sign(id: string, text: string): Promise<string>
  dropKey(id: string): Promise<void>
  read(name: string): Promise<string | null>
  write(name: string, text: string): Promise<void>
  drop(name: string): Promise<void>
  /** Off screen too, where `setTimeout` stands still. */
  wait(ms: number): Promise<void>
  sha256(text: string): Promise<number[]>
  /** The text of UTF-8 in parts of base64, which JavaScript took most of a second a megabyte for. */
  join(parts: string[]): Promise<string>
  newId(): string
  network(): NetworkKind
  /** Whether an iPhone kept the last try of an address from the local network. */
  denied(): boolean
  phoneName(): string
  /** The phone has a screen lock. */
  lockable(): boolean
  /** Asks with the phone's own lock. False: not proven, however it ended. `cancel` is an iPhone's; Android has its own word. */
  unlock(title: string, cancel: string): Promise<boolean>
  /** While the phone has a lock: the app is covered from when it is left until `uncover`, and the list of open apps shows none
   *  of it. Before Android 13 that list cannot be kept from it. */
  cover(on: boolean): void
  uncover(): void
  /** Room in the cache for a file of which nothing is there yet: its path. Rejects with the code `NO_ROOM`. What an app that
   *  was stopped left there is gone when it starts. */
  filmOpen(id: string, size: number, name: string): Promise<string>
  /** False for bytes that are not what they were sent as. Rejects where they could not be written. */
  filmPut(id: string, offset: number, base64: string, sha256: string): Promise<boolean>
  /** A picture of a film's beginning, once what it takes is here: a `data:` address, or null where there is none. */
  filmFirst(id: string): Promise<string | null>
  /** True once nothing of it is left. */
  filmClose(id: string): Promise<boolean>
  /** Room among the person's own videos or pictures, where nobody sees it before `saveEnd`; the phone stays awake until then.
   *  Rejects with the code `NO_ROOM`, or `NOT_ALLOWED` where an iPhone's person does not let the app add to them. */
  saveStart(id: string, name: string, mime: string, size: number): Promise<void>
  /** As `filmPut`. */
  savePut(id: string, offset: number, base64: string, sha256: string): Promise<boolean>
  /** Rejects with the code `FORMAT` where an iPhone's library takes none of its kind; it is still to be dropped then. */
  saveEnd(id: string): Promise<void>
  saveDrop(id: string): Promise<void>
  /** `ask`: the person was not asked yet, or may be once more. `off`: only the phone's settings change it. */
  noticeState(): 'on' | 'off' | 'ask'
  noticeAsk(): Promise<boolean>
  /** Opens them. */
  noticeSettings(): void
  /** What the kinds are called in the phone's settings; `hold` is the lasting notice's. Android's, before any is shown. */
  noticeNames(names: Record<NoticeKind | 'hold', string>): void
  noticeShow(n: Notice): void
  noticeDrop(keys: string[]): void
  /** Those that are still up. */
  noticeKeys(): string[]
  /** Android's: keeps the app at work off the screen, with a notice that lasts as long; null ends it. False where it may not
   *  begin now, which it may while the app is on the screen. It begins again by itself after the phone was off. */
  hold(lasting: { title: string; text: string; link: string } | null): boolean
  holding(): boolean
  /** An iPhone's: iOS is asked to start the app now and then while it is closed, for half a minute, or no more. */
  look(on: boolean): void
  /** The one it was started for and has not said the end of. */
  looking(): string | null
  /** The app may be stopped from here on, once what it showed is up. */
  looked(id: string): void
  /** An iPhone's: whether the person lets iOS do that (Background App Refresh). */
  wakes(): 'on' | 'off'
}

export default requireNativeModule<AsteraLinkModule>('AsteraLink')

export interface FilmPlayer {
  seek(ms: number): Promise<void>
}
/** Plays an open film, fitted into itself. */
export interface FilmViewProps {
  ref?: Ref<FilmPlayer>
  film: string
  playing: boolean
  /** Where it begins, in ms. */
  at: number
  style?: StyleProp<ViewStyle>
  onReady?(e: NativeSyntheticEvent<{ durationMs: number; width: number; height: number }>): void
  onAt?(e: NativeSyntheticEvent<{ ms: number }>): void
  /** It stands still for want of bytes, or goes on. */
  onWait?(e: NativeSyntheticEvent<{ on: boolean }>): void
  /** The phone stopped it: a call came, or the earphones were pulled out. */
  onStop?(e: NativeSyntheticEvent<object>): void
  onEnd?(e: NativeSyntheticEvent<object>): void
  /** `format`: this phone cannot play it. */
  onFail?(e: NativeSyntheticEvent<{ why: 'format' | 'broken' }>): void
}
export const FilmView = requireNativeView<FilmViewProps>('AsteraLink')
