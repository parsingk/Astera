import { NativeModule, requireNativeModule } from 'expo'

export type NetworkKind = 'wifi' | 'mobile' | 'vpn' | 'other' | 'none'

type Told = {
  line(e: { id: string; text: string }): void
  end(e: { id: string }): void
  /** `first`: only what there is, at the start, and no change of it. */
  network(e: { kind: NetworkKind; first?: boolean }): void
  denied(): void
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
}

export default requireNativeModule<AsteraLinkModule>('AsteraLink')
