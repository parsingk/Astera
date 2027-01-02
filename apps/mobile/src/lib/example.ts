// The example among the computers of the person (src/example): it is there until a real one is.
import type { ComputerView } from '../../../../packages/mobile-client/src'
import { EXAMPLE, isExample } from '../example'

export const realOnes = <T extends { runtimeId: string }>(all: readonly T[]): T[] => all.filter((c) => !isExample(c))
/** A real one is there, and the example still is. */
export const isOver = (all: readonly { runtimeId: string }[]): boolean => all.some(isExample) && realOnes(all).length > 0

/** Those a screen shows: not the example any more once a real one is there, though it could not go yet. */
export const shownOnes = <T extends { runtimeId: string }>(all: readonly T[]): readonly T[] => (isOver(all) ? realOnes(all) : all)

/** What the person looks at in the example is read, as in a real one. Nothing there is told of. */
export function seeExample(all: readonly ComputerView[], seeing: { runtimeId: string; subject: string } | null): void {
  if (seeing?.runtimeId !== EXAMPLE) return
  all.find(isExample)?.news({ choices: { asks: false, ends: false, replies: false, quiet: null }, minute: 0, seeing: seeing.subject })
}

/** The example goes with the first real computer. One that could not go is tried again at the next start of the app. */
export function leaveExample(client: { computers(): readonly { runtimeId: string }[]; on(cb: () => void): unknown; remove(runtimeId: string): Promise<unknown> }): void {
  let leaving = false
  client.on(() => {
    if (leaving || !isOver(client.computers())) return
    leaving = true
    client.remove(EXAMPLE).then(() => void (leaving = false), () => {})
  })
}
