// What this package needs of where it runs (Mobile M2 design §4). The phone app gives it these over its own socket, key store
// and clock; a test gives it Node's. The private key never comes here: only a signature is ever asked for.

/** One connection, a line at a time. Nothing comes after `onEnd`. */
export interface Wire {
  /** May throw where the connection is gone, which ends it. */
  send(line: string): void
  onLine(cb: (line: string) => void): void
  onEnd(cb: () => void): void
  /** Never throws, and may be called again. */
  close(): void
}

export interface Platform {
  /** Opens TLS 1.3 to the address and answers only once the key it presented is the pinned one. Rejects with the code
   *  `OTHER_COMPUTER` where it is another, and with anything else where nobody answered. */
  connect(o: { address: string; port: number; pin: string }): Promise<Wire>
  keys: {
    /** A new P-256 key under this id; its public half as SPKI DER, base64url. */
    make(id: string): Promise<{ publicKey: string }>
    /** ECDSA over SHA-256 of the text's UTF-8, DER, base64url. */
    sign(id: string, text: string): Promise<string>
    /** One that is not there is dropped as well. */
    drop(id: string): Promise<void>
  }
  sha256(text: string): Promise<Uint8Array>
  /** The text whose UTF-8 is in these parts of base64, a letter cut between two included. Rejects for what is no base64. Without
   *  it the client does it itself, which takes a phone's engine long. */
  join?(parts: readonly string[]): Promise<string>
  /** Records only this app reads: the paired computers, changes with no known answer, the last names and states. No key and no
   *  words of a conversation are in them, and those of a computer with many Jobs may come to some hundred KB. */
  store: {
    get(key: string): Promise<string | null>
    set(key: string, value: string): Promise<void>
    drop(key: string): Promise<void>
  }
  /** Letters, digits, `-` and `_`, never the same twice. */
  newId(): string
  now(): number
  /** Runs it once after `ms`, unless what this answers is called first. */
  after(ms: number, run: () => void): () => void
  /** Whether the app is on screen, and each change of it. */
  shown: { is(): boolean; on(cb: (shown: boolean) => void): () => void }
  /** Whether the phone keeps the app at work off the screen, and each change of it. `onTick` is told now and then while it does:
   *  no timer runs while the phone sleeps. Without it the app is on its own there. */
  hold?: { is(): boolean; on(cb: () => void): () => void; onTick(cb: () => void): () => void }
  /** Told when the phone is on another network than before: a connection made over that one may be dead and not say so. */
  network: { on(cb: () => void): () => void }
  /** What a callback of the screen threw. It ends nothing here, and is the app's to see. */
  broke(e: unknown): void
}
