// The Git panel's Push (git panel design §8): which remote, which local branches (each showing the branch it lands on),
// all tags or none, and force with a lease. A forced push asks once more, naming the branches it overwrites and the
// agent sessions in the folder.
import { useRef, useState } from 'react'
import type { GitPushRequest, GitSidebarRefs } from '../../../../core/git/panelTypes'
import type { GitAgent } from '../../lib/gitAgents'
import { discardFooter } from '../../lib/gitAgents'
import { pushDest } from '../../lib/gitRemoteModel'
import { confirmModal } from '../../lib/confirm'
import { backdropProps } from '../../lib/backdrop'
import { useDialogFocus } from '../../lib/dialogFocus'
import { useI18n } from '../../i18n/I18nProvider'
import { Select } from '../Select'

export function GitPushDialog({
  refs,
  initial,
  agents,
  onSubmit,
  onCancel
}: {
  refs: GitSidebarRefs
  initial: { remote: string; branches: string[] }
  agents: GitAgent[]
  onSubmit(req: GitPushRequest): void
  onCancel(): void
}): React.JSX.Element {
  const { t } = useI18n()
  const names = refs.remotes.map((r) => r.name)
  const [remote, setRemote] = useState(initial.remote)
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set(initial.branches))
  const [tags, setTags] = useState(false)
  const [force, setForce] = useState(false)
  const [asking, setAsking] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  // While the force question is up its keys are its own (useDialogFocus waits for a confirm)
  useDialogFocus(box, true, { first: () => null, onClose: onCancel })
  const toggle = (name: string, on: boolean): void =>
    setPicked((cur) => {
      const next = new Set(cur)
      if (on) next.add(name)
      else next.delete(name)
      return next
    })
  // In the sidebar's order, not the order they were checked
  const branches = refs.branches.filter((b) => picked.has(b.name)).map((b) => b.name)

  const submit = async (): Promise<void> => {
    const req: GitPushRequest = { remote, branches, tags: tags ? 'all' : [], force }
    if (force) {
      setAsking(true)
      const footer = discardFooter(agents, t)
      const ok = await confirmModal({
        title: t('git.push.forceTitle'),
        body: t('git.push.forceBody'),
        code: [...branches.map((b) => `${b} → ${remote}/${pushDest(refs.branches.find((r) => r.name === b)!, remote, names)}`), ...(tags ? [t('git.push.tags')] : [])].join('\n'),
        ...(footer !== undefined ? { footer } : {}),
        confirmLabel: t('git.push.forceConfirm'),
        cancelFocus: true
      })
      setAsking(false)
      if (!ok) return
    }
    onSubmit(req)
  }

  return (
    <div className="modal-backdrop" {...backdropProps(() => !asking && onCancel())}>
      <div ref={box} className="modal git-push-dialog" role="dialog" aria-modal="true" tabIndex={-1} onClick={(e) => e.stopPropagation()}>
        <h2>{t('git.push.title')}</h2>
        <div className="field">
          <label>{t('git.pull.remote')}</label>
          <Select items={names.map((n) => ({ value: n, label: n }))} value={remote} onChange={setRemote} ariaLabel={t('git.pull.remote')} />
        </div>
        <div className="field">
          <label>{t('git.push.branches')}</label>
          <div className="git-push-branches">
            {refs.branches.map((b) => (
              <label key={b.name} className="check-small" data-branch={b.name}>
                <input type="checkbox" checked={picked.has(b.name)} onChange={(e) => toggle(b.name, e.target.checked)} />
                <span className="git-push-branch">
                  {b.name} → {remote}/{pushDest(b, remote, names)}
                </span>
              </label>
            ))}
          </div>
        </div>
        <label className="check-small">
          <input type="checkbox" checked={tags} onChange={(e) => setTags(e.target.checked)} />
          {t('git.push.tags')}
        </label>
        <label className="check-small">
          <input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} />
          {t('git.push.force')}
        </label>
        <span className="modal-hint">{t('git.push.forceHint')}</span>
        <div className="row right">
          <button onClick={onCancel} disabled={asking}>
            {t('common.cancel')}
          </button>
          <button className="primary" disabled={asking || (branches.length === 0 && !tags)} onClick={() => void submit()}>
            {t('git.push.title')}
          </button>
        </div>
      </div>
    </div>
  )
}
