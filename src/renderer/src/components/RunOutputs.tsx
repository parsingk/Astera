// The outputs strip under a finished remote run's console (remote render and outputs design §7.4): the videos and
// images the run made, found by the remote when it ended. A row names the file, its folder and what is known of it, and
// opens it in a tab or downloads it. The remote lists at most twenty; the rest are a count.
import { Film, Image as ImageIcon } from 'lucide-react'
import { factsLine, type RunOutputs as Outputs } from '../../../core/remote/outputs'
import { useI18n } from '../i18n/I18nProvider'

/** `incomplete`: the run did not end well (lib/serverRuns.ts outputsOfRun), so what it wrote may be half done. `onOpen`
 *  and `onDownload` take the file's path from its project's root. */
export function RunOutputs({
  outputs,
  incomplete,
  onOpen,
  onDownload
}: {
  outputs: Outputs
  incomplete: boolean
  onOpen(rel: string): void
  onDownload(rel: string): void
}): React.JSX.Element {
  const { t } = useI18n()
  const title = t('run.outputs.title', { count: outputs.total })
  const more = outputs.total - outputs.files.length
  return (
    <div className="run-outputs" role="group" aria-label={title}>
      <div className="run-outputs-head">
        <span className="run-outputs-title">{title}</span>
        {incomplete && <span className="run-outputs-warn">{t('run.outputs.incomplete')}</span>}
      </div>
      {outputs.files.map((f) => {
        const slash = f.rel.lastIndexOf('/')
        return (
          <div key={f.rel} className="run-outputs-row">
            <span className="run-outputs-glyph" aria-hidden="true">
              {f.kind === 'video' ? <Film size={13} /> : <ImageIcon size={13} />}
            </span>
            <span className="run-outputs-name" title={f.rel}>
              {f.rel.slice(slash + 1)}
            </span>
            <span className="run-outputs-folder">{slash < 0 ? '' : f.rel.slice(0, slash)}</span>
            <span className="run-outputs-facts">{factsLine({ kind: f.kind, size: f.size, facts: f.facts })}</span>
            <span className="run-outputs-actions">
              <button type="button" className="run-outputs-btn" onClick={() => onOpen(f.rel)}>
                {t('workspace.server.menu.open')}
              </button>
              <button type="button" className="run-outputs-btn" onClick={() => onDownload(f.rel)}>
                {t('workspace.server.download.start')}
              </button>
            </span>
          </div>
        )
      })}
      {more > 0 && <div className="run-outputs-more">{t('run.outputs.more', { count: more })}</div>}
    </div>
  )
}
