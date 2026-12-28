// Whether a terminal of Kimi Code would ask before it acts. No argument of it says so (measured, 2.10.1): a new one opens in
// the mode its settings name, and one that goes back into a conversation in the mode that was left in. Only read.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { readTomlObject } from '../providers/configWrite'

/** Its three modes: `manual` asks, `yolo` asks for what it takes for a risk, `auto` never does. */
type KimiMode = 'manual' | 'yolo' | 'auto'
const isMode = (v: unknown): v is KimiMode => v === 'manual' || v === 'yolo' || v === 'auto'

/** The last mode a conversation was put in; null for one that says none, or that is not there. */
async function leftIn(dir: string, conversationId: string): Promise<KimiMode | null> {
  const sessions = path.join(dir, 'sessions')
  for (const folder of await fs.readdir(sessions).catch(() => [])) {
    const text = await fs.readFile(path.join(sessions, folder, conversationId, 'agents', 'main', 'wire.jsonl'), 'utf8').catch(() => null)
    if (text === null) continue
    // Its last line can be half written
    for (const line of text.split('\n').reverse()) {
      if (!line.includes('"permission.set_mode"')) continue
      try {
        const { type, mode } = JSON.parse(line) as { type?: unknown; mode?: unknown }
        if (type === 'permission.set_mode' && isMode(mode)) return mode
      } catch {
        // not a whole line
      }
    }
  }
  return null
}

/** The mode a terminal opens in on the folder `dir`, in `conversationId` when it goes back into one; null when its settings
 *  cannot be read. */
export async function kimiModeOf(dir: string, conversationId?: string): Promise<KimiMode | null> {
  const left = conversationId !== undefined ? await leftIn(dir, conversationId) : null
  if (left !== null) return left
  try {
    const mode = readTomlObject(await fs.readFile(path.join(dir, 'config.toml'), 'utf8')).default_permission_mode
    return mode === undefined ? 'manual' : isMode(mode) ? mode : null
  } catch (e) {
    return (e as { code?: unknown }).code === 'ENOENT' ? 'manual' : null
  }
}
