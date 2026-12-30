import { statSync } from 'node:fs'

/** Whether a folder is there now. What cannot be read counts as gone. */
export const isFolder = (p: string): boolean => {
  try {
    return statSync(p).isDirectory()
  } catch {
    return false
  }
}
