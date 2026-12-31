// The example among the computers of the person (src/example): it is there until a real one is.
import { isExample } from '../example'

export const realOnes = <T extends { runtimeId: string }>(all: readonly T[]): T[] => all.filter((c) => !isExample(c))
/** A real one is there, and the example still is. */
export const isOver = (all: readonly { runtimeId: string }[]): boolean => all.some(isExample) && realOnes(all).length > 0
