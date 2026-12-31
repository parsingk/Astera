// The example among the computers of the person (src/example): it is there until a real one is.
import { EXAMPLE, isExample } from '../example'

export const realOnes = <T extends { runtimeId: string }>(all: readonly T[]): T[] => all.filter((c) => !isExample(c))
/** A real one is there, and the example still is. */
export const isOver = (all: readonly { runtimeId: string }[]): boolean => all.some(isExample) && realOnes(all).length > 0

/** The example goes with the first real computer. One that could not go is tried again at the next start of the app. */
export function leaveExample(client: { computers(): readonly { runtimeId: string }[]; on(cb: () => void): unknown; remove(runtimeId: string): Promise<unknown> }): void {
  let leaving = false
  client.on(() => {
    if (leaving || !isOver(client.computers())) return
    leaving = true
    client.remove(EXAMPLE).then(() => void (leaving = false), () => {})
  })
}
