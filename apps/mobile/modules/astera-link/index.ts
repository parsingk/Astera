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
  newId(): string
  network(): NetworkKind
  /** Whether an iPhone kept the last try of an address from the local network. */
  denied(): boolean
  phoneName(): string
}

export default requireNativeModule<AsteraLinkModule>('AsteraLink')
