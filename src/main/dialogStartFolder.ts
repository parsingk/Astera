import * as path from 'node:path'
import { promises as fsp } from 'node:fs'

export type DialogStartIo = {
  readFile: (file: string, encoding: 'utf8') => Promise<string>
  writeFile: (file: string, text: string, encoding: 'utf8') => Promise<void>
}

export type DialogStartFolder = {
  /** The folder a dialog opens in: the caller's when it names one, otherwise the one that held the last pick, and
   *  undefined (Electron's own default) before anything was ever picked. */
  startIn: (given?: string) => Promise<string | undefined>
  /** Records a pick; a cancelled dialog passes undefined and changes nothing. Never throws. */
  remember: (picked: string | undefined) => void
}

/** Where a native file dialog opens when its caller names no folder.
 *
 *  Up to Electron 42 the operating system remembered the folder the person last browsed (AppKit on macOS, the shell
 *  dialog on Windows), and a dialog without a defaultPath opened there. Electron 43 opens it in Downloads instead,
 *  and its breaking-changes note says to track the last folder and pass it as defaultPath. This is that memory: the
 *  folder that held the last pick, kept in a file so it survives a restart, as the system's own memory did. */
export function createDialogStartFolder(file: string, io: DialogStartIo = { readFile: fsp.readFile, writeFile: fsp.writeFile }): DialogStartFolder {
  let last: string | undefined
  let pickedThisRun = false
  const loaded = io.readFile(file, 'utf8').then(
    (text) => {
      if (pickedThisRun) return
      try {
        const folder: unknown = (JSON.parse(text) as { folder?: unknown } | null)?.folder
        if (typeof folder === 'string' && path.isAbsolute(folder)) last = folder
      } catch {
        /* a damaged file remembers nothing */
      }
    },
    () => {
      /* no file yet, or unreadable: nothing remembered */
    }
  )
  return {
    async startIn(given) {
      if (given) return given
      await loaded
      return last
    },
    remember(picked) {
      if (!picked) return
      pickedThisRun = true
      last = path.dirname(picked)
      io.writeFile(file, JSON.stringify({ folder: last }) + '\n', 'utf8').catch(() => {
        /* the memory lasts for this run only */
      })
    }
  }
}
