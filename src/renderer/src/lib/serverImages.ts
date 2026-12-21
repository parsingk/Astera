/** A server markdown tab's pictures (server markdown preview design): read from its Runtime by files-image, cached under
 *  a key of their own so a server picture never meets a local path or another project's. */
import type { PreviewImages } from '../components/MarkdownPreview'
import { serverLinkOf, type ServerLink } from './serverLinks'
import { relOfServerPath } from './serverPath'
import { knownImageMime } from '../../../core/files/imageMime'
import type { ServerSource } from './serverSource'
import type { RemoteRoot } from './workspaceRoot'

/** A failure the preview should not remember (MarkdownPreview's imageFailures): known without a request to the Runtime. */
const passing = (code: string): Error => Object.assign(new Error(code), { passing: true })

/** Every picture key of one server project starts with this: what a reload or a close drops. */
export const serverImageKeyPrefix = (root: Pick<RemoteRoot, 'runtimeId' | 'projectId'>): string => `server:${root.runtimeId}:${root.projectId}:`

/** The preview's pictures for a server project. A picture outside the project, a refusal (a Runtime too old answers 501),
 *  or an offline answer rejects, so the alt text shows; while the link is down nothing is asked and the pictures already
 *  kept stay on screen. */
export function serverImages(
  source: ServerSource,
  root: RemoteRoot,
  platform: string | undefined,
  linkOf: (runtimeId: string) => ServerLink = serverLinkOf
): PreviewImages {
  const prefix = serverImageKeyPrefix(root)
  return {
    key: (abs) => {
      const rel = relOfServerPath(root, abs, platform)
      return rel === null ? `${prefix}#outside:${abs}` : `${prefix}${rel}`
    },
    load: async (abs) => {
      const rel = relOfServerPath(root, abs, platform)
      if (rel === null) throw new Error('OUTSIDE_ROOT')
      // The link being down passes: the preview does not remember it as a failure, and asks again once the link is back
      if (linkOf(root.runtimeId).down) throw passing('OFFLINE')
      const a = await source.image(rel)
      if (!a.ok) throw a.failure.offline ? passing(a.failure.code) : new Error(a.failure.code)
      // The Runtime's word for the type goes through the preview's own allowlist, as a local picture's extension does
      const mime = knownImageMime(a.value.mime)
      if (mime === undefined) throw new Error('UNSUPPORTED_TYPE')
      return `data:${mime};base64,${a.value.base64}`
    }
  }
}
