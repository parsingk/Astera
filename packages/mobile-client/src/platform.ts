// What this package needs of where it runs (Mobile M2 design §4). The phone app gives it these over its own socket, key store
// and clock; a test gives it Node's. The private key never comes here: only a signature is ever asked for.

/** One connection, a line at a time. Nothing comes after `onEnd`. */
export interface Wire {
  send(line: string): void
  onLine(cb: (line: string) => void): void
  onEnd(cb: () => void): void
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
    drop(id: string): Promise<void>
  }
  sha256(text: string): Promise<Uint8Array>
  /** Small records only this app reads: the paired computers, changes with no known answer, the last names and states. */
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
}
