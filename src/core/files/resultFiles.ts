// The videos and images a Task made, on the machine it ran on (Mobile M3d design §2, §3): read from its attempt's folder, or
// from where they were kept when that folder was removed.
import { keptOf } from '../worktrees/keepOutputs'

export interface ResultFiles {
  /** How many are kept of these folders, and how large. */
  kept(folders: readonly string[]): Promise<{ files: number; bytes: number }>
}

export function createResultFiles(): ResultFiles {
  return { kept: keptOf }
}
