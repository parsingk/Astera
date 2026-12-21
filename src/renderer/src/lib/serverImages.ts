/** A server markdown tab's pictures (server markdown preview design): read from its Runtime by files-image, cached under
 *  a key of their own so a server picture never meets a local path or another project's. */
import type { PreviewImages } from '../components/MarkdownPreview'
import { serverLinkOf, type ServerLink } from './serverLinks'
import { relOfServerPath } from './serverPath'
import { knownImageMime } from '../../../core/files/imageMime'
import type { ServerSource } from './serverSource'
import type { RemoteRoot } from './workspaceRoot'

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
      if (linkOf(root.runtimeId).down) throw new Error('OFFLINE')
      const a = await source.image(rel)
      if (!a.ok) throw new Error(a.failure.code)
      // The Runtime's word for the type goes through the preview's own allowlist, as a local picture's extension does
      const mime = knownImageMime(a.value.mime)
      if (mime === undefined) throw new Error('UNSUPPORTED_TYPE')
      return `data:${mime};base64,${a.value.base64}`
    }
  }
}
