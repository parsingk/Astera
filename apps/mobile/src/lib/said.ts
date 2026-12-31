// What comes up on a screen by itself, said to whoever does not see it. The screens under the one on top are still there, and
// the same line may come up on each of them.
const AGAIN_MS = 1_000

export function createSaying(o: { now(): number; /** Nothing of what lies under the lock is said. */ may(): boolean; tell(said: string, now: boolean): void }): (said: string, now?: boolean) => void {
  let last = { said: '', at: -Infinity }
  return (said, now = false) => {
    if (!o.may() || (said === last.said && o.now() - last.at < AGAIN_MS)) return
    last = { said, at: o.now() }
    o.tell(said, now)
  }
}
