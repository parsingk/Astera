// The videos and images a Task made (mobile outputs design §6): what the window says of the answer that lists them, and
// where one opens. Those of this computer open by their path, as a printed path does; those of another through the Task.
import type { TaskFileTarget } from '../../../core/panes/tabId'
import type { TaskMedia, TaskMediaFile } from '../../../core/remote/outputs'
import type { CommandReply } from './orchDoor'

type T = (key: string, params?: Record<string, string | number>) => string

/** What the block shows: the list, or why there is none. null: the Task is not there, which the window itself shows.
 *  `runtimeName`: the paired Runtime whose Run it is, for an answer that names no other computer. */
export function taskOutputsOf(r: CommandReply, t: T, runtimeName?: string): { media: TaskMedia } | { said: string } | null {
  const b = (typeof r.body === 'object' && r.body !== null ? r.body : {}) as { code?: unknown; on?: unknown; files?: unknown; total?: unknown }
  if (r.status === 200 && Array.isArray(b.files) && typeof b.total === 'number') return { media: b as TaskMedia }
  if (r.status === 404) return null
  const computer = typeof b.on === 'string' ? b.on : runtimeName
  if (computer !== undefined && b.code === 'RUNTIME_OFFLINE') return { said: t('jobs.outputs.offline', { computer }) }
  if (computer !== undefined && (b.code === 'NOT_OFFERED' || b.code === 'RUNTIME_CAPABILITY_MISSING')) return { said: t('jobs.outputs.older', { computer }) }
  return { said: t('jobs.outputs.failed') }
}

export interface FilesApi {
  resolveLink(cwd: string, target: string): Promise<{ path: string; dir?: true } | null>
  admitMedia(path: string): Promise<{ path: string } | null>
}

/** Where a listed file opens; null when it is gone from this computer. A folder on a share is not resolved as a link's is,
 *  so its file is let in as one the explorer opens. */
export async function openTaskFile(
  f: Pick<TaskMediaFile, 'rel' | 'dir'>,
  at: Omit<TaskFileTarget, 'file'>,
  files: FilesApi
): Promise<{ path: string } | { target: TaskFileTarget } | null> {
  if (f.dir === undefined) return { target: { ...at, file: f.rel } }
  const link = await files.resolveLink(f.dir, f.rel)
  if (link !== null) return link.dir === true ? null : { path: link.path }
  return files.admitMedia(`${f.dir}/${f.rel}`)
}
