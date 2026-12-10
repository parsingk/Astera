// The Git-flow dialogs (git panel design §10, board G5e 4): setup with the names the git-flow program uses, a start
// that says the branch it makes and where from, and a finish with the tag (a release or hotfix only), 마친 뒤 브랜치
// 지우기 and the agent sessions in the folder named inside, its button being the one question. Main checks every
// name again; the dialogs keep their button off and say why.
import { useRef, useState } from 'react'
import { badRefName } from '../../../../core/git/refName'
import { flowRemote, flowSetupPlan, type GitFlowSetupPlan } from '../../../../core/git/gitflow'
import type { GitFlowConfig, GitFlowFinish, GitFlowKind, GitRemoteGroup } from '../../../../core/git/panelTypes'
import { backdropProps } from '../../lib/backdrop'
import { useDialogFocus } from '../../lib/dialogFocus'
import { useI18n } from '../../i18n/I18nProvider'

/** The setup's first values: the settings git holds already (a prefix left empty excepted, as the panel needs one);
 *  else main if that branch is here or on the remote, else master, else the current branch, and the git-flow
 *  program's develop and prefixes. `onRemote`: the remote's branch names, as flowRemote picks the remote. */
export function flowSetupDefaults(local: readonly string[], current: string | null, onRemote: readonly string[], found: Partial<GitFlowConfig>): GitFlowConfig {
  const has = (b: string): boolean => local.includes(b) || onRemote.includes(b)
  return {
    production: found.production || (has('main') ? 'main' : has('master') ? 'master' : (current ?? '')),
    develop: found.develop || 'develop',
    feature: found.feature || 'feature/',
    release: found.release || 'release/',
    hotfix: found.hotfix || 'hotfix/',
    versionTag: found.versionTag ?? 'v'
  }
}

/** A prefix that makes a name git takes once one follows it; the version tag prefix alone may be empty. */
const badPrefix = (p: string, mayBeEmpty = false): boolean => (p === '' ? !mayBeEmpty : badRefName(`${p}x`))

/** Whether 설정 is off: the production branch must be here or on the remote, develop be a name git takes and another
 *  branch, and each prefix make a name. */
export function flowSetupOff(cfg: GitFlowConfig, plan: GitFlowSetupPlan): boolean {
  return (
    plan.production === 'missing' ||
    badRefName(cfg.production) ||
    badRefName(cfg.develop) ||
    cfg.develop === cfg.production ||
    badPrefix(cfg.feature) ||
    badPrefix(cfg.release) ||
    badPrefix(cfg.hotfix) ||
    badPrefix(cfg.versionTag, true)
  )
}

/** Whether 시작 is off: no name, or one git refuses after the prefix. */
export function flowStartOff(prefix: string, name: string): boolean {
  return name === '' || badRefName(`${prefix}${name}`)
}

const FIELDS = ['production', 'develop', 'feature', 'release', 'hotfix', 'versionTag'] as const

/** The fields close the dialog on Escape and submit on Enter (a typed field keeps its own Escape otherwise). */
function fieldKeys(onCancel: () => void, submit: () => void) {
  return (e: React.KeyboardEvent): void => {
    if (e.key === 'Escape') {
      e.preventDefault()
      onCancel()
    } else if (e.key === 'Enter') {
      e.preventDefault()
      submit()
    }
  }
}

export function GitFlowSetupDialog({
  branches,
  remotes,
  current,
  found,
  onSubmit,
  onCancel
}: {
  /** The local branches. */
  branches: readonly string[]
  /** The remotes and their fetched branches: a missing production or develop branch is made tracking the remote's. */
  remotes: readonly GitRemoteGroup[]
  current: string | null
  /** The settings git holds already, all or some. */
  found: Partial<GitFlowConfig>
  onSubmit(cfg: GitFlowConfig): void
  onCancel(): void
}): React.JSX.Element {
  const { t } = useI18n()
  const remote = flowRemote(remotes.map((r) => r.name))
  const onRemote = remotes.find((r) => r.name === remote)?.branches.map((b) => b.name) ?? []
  const [cfg, setCfg] = useState<GitFlowConfig>(() => flowSetupDefaults(branches, current, onRemote, found))
  const box = useRef<HTMLDivElement>(null)
  useDialogFocus(box, true, { first: (d) => d.querySelector<HTMLElement>('.confirm-input'), onClose: onCancel })
  const plan = flowSetupPlan(cfg, branches, remote, onRemote)
  const off = flowSetupOff(cfg, plan)
  const named = !badRefName(cfg.develop) && cfg.develop !== cfg.production
  const lines = [
    plan.production === 'track' ? t('git.flow.plan.track', { branch: cfg.production, remote: remote ?? '' }) : null,
    plan.production !== 'missing' && named && plan.develop === 'track' ? t('git.flow.plan.track', { branch: cfg.develop, remote: remote ?? '' }) : null,
    plan.production !== 'missing' && named && plan.develop === 'fromProduction' ? t('git.flow.plan.fromProduction', { branch: cfg.develop, production: cfg.production }) : null
  ].filter((l): l is string => l !== null)
  const submit = (): void => {
    if (!off) onSubmit(cfg)
  }
  const keys = fieldKeys(onCancel, submit)

  return (
    <div className="modal-backdrop" {...backdropProps(onCancel)}>
      <div ref={box} className="modal git-flow-dialog git-flow-setup" role="dialog" aria-modal="true" tabIndex={-1} onClick={(e) => e.stopPropagation()}>
        <h2>{t('git.flow.setupTitle')}</h2>
        <p className="confirm-text confirm-body">{t('git.flow.setupBody')}</p>
        <div className="git-flow-grid">
          {FIELDS.map((k) => (
            <label key={k} className="field">
              <span>{t(`git.flow.field.${k}`)}</span>
              <input className="confirm-input" type="text" maxLength={255} value={cfg[k]} onChange={(e) => setCfg((c) => ({ ...c, [k]: e.target.value }))} onKeyDown={keys} />
            </label>
          ))}
        </div>
        {plan.production === 'missing' && <span className="confirm-check">{remote === null ? t('git.flow.noProduction') : t('git.flow.noProductionRemote', { remote })}</span>}
        {lines.map((line, i) => (
          <span key={i} className="modal-hint">
            {line}
          </span>
        ))}
        <div className="row right">
          <button onClick={onCancel}>{t('common.cancel')}</button>
          <button className="primary" disabled={off} onClick={submit}>
            {t('git.flow.setupConfirm')}
          </button>
        </div>
      </div>
    </div>
  )
}

export function GitFlowStartDialog({
  kind,
  config,
  onSubmit,
  onCancel
}: {
  kind: GitFlowKind
  config: GitFlowConfig
  onSubmit(name: string): void
  onCancel(): void
}): React.JSX.Element {
  const { t } = useI18n()
  const [name, setName] = useState('')
  const box = useRef<HTMLDivElement>(null)
  useDialogFocus(box, true, { first: (d) => d.querySelector<HTMLElement>('.confirm-input'), onClose: onCancel })
  const prefix = config[kind]
  const off = flowStartOff(prefix, name)
  const submit = (): void => {
    if (!off) onSubmit(name)
  }

  return (
    <div className="modal-backdrop" {...backdropProps(onCancel)}>
      <div ref={box} className="modal git-flow-dialog" role="dialog" aria-modal="true" tabIndex={-1} onClick={(e) => e.stopPropagation()}>
        <h2>{t(`git.flow.startTitle.${kind}`)}</h2>
        <label className="field">
          <span>{t('git.flow.field.name')}</span>
          <input className="confirm-input" type="text" maxLength={255} value={name} onChange={(e) => setName(e.target.value)} onKeyDown={fieldKeys(onCancel, submit)} />
          {name !== '' && off && <span className="confirm-check">{t('git.branch.badName')}</span>}
        </label>
        <span className="modal-hint">{t('git.flow.startMakes', { branch: `${prefix}${name === '' ? '…' : name}`, base: kind === 'hotfix' ? config.production : config.develop })}</span>
        <div className="row right">
          <button onClick={onCancel}>{t('common.cancel')}</button>
          <button className="primary" disabled={off} onClick={submit}>
            {t('git.flow.startConfirm')}
          </button>
        </div>
      </div>
    </div>
  )
}

export function GitFlowFinishDialog({
  finish,
  config,
  agentLines,
  onSubmit,
  onCancel
}: {
  /** The flow branch the current branch is. */
  finish: { kind: GitFlowKind; name: string }
  config: GitFlowConfig
  /** One line per agent session in the folder, when there is any: 마치기 then answers them too. */
  agentLines?: string
  onSubmit(req: GitFlowFinish): void
  onCancel(): void
}): React.JSX.Element {
  const { t } = useI18n()
  const tagged = finish.kind !== 'feature'
  const [tag, setTag] = useState(`${config.versionTag}${finish.name}`)
  const [deleteBranch, setDeleteBranch] = useState(true)
  const agents = agentLines !== undefined && agentLines !== ''
  const box = useRef<HTMLDivElement>(null)
  // With agent sessions named inside, Enter keeps the files as they are, as the agent questions do
  useDialogFocus(box, true, { first: (d) => d.querySelector<HTMLElement>(agents ? '.row.right button:first-child' : tagged ? '.confirm-input' : '.row.right .primary'), onClose: onCancel })
  const branch = `${config[finish.kind]}${finish.name}`
  const off = tagged && tag !== '' && badRefName(tag)
  const submit = (): void => {
    if (!off) onSubmit({ kind: finish.kind, name: finish.name, tag: tagged ? tag : '', deleteBranch })
  }

  return (
    <div className="modal-backdrop" {...backdropProps(onCancel)}>
      <div ref={box} className="modal git-flow-dialog" role="dialog" aria-modal="true" tabIndex={-1} onClick={(e) => e.stopPropagation()}>
        <h2>{t(`git.flow.finishTitle.${finish.kind}`)}</h2>
        <p className="confirm-text confirm-body">
          {finish.kind === 'feature'
            ? t('git.flow.finishBody.feature', { branch, develop: config.develop })
            : tag === '' ? t('git.flow.finishBody.untagged', { branch, production: config.production, develop: config.develop })
              : t(`git.flow.finishBody.${finish.kind}`, { branch, production: config.production, develop: config.develop })}
        </p>
        {tagged && (
          <label className="field">
            <span>{t('git.flow.field.tag')}</span>
            <input className="confirm-input git-flow-tag" type="text" maxLength={255} value={tag} onChange={(e) => setTag(e.target.value)} onKeyDown={fieldKeys(onCancel, submit)} />
            {off && <span className="confirm-check">{t('git.tag.badName')}</span>}
          </label>
        )}
        <label className="check-small">
          <input type="checkbox" checked={deleteBranch} onChange={(e) => setDeleteBranch(e.target.checked)} />
          {t('git.flow.deleteBranch')}
        </label>
        {agents && agentLines !== undefined && (
          <div className="git-dialog-agents">
            {agentLines.split('\n').map((line, i) => (
              <span key={i} className="modal-hint">
                {line}
              </span>
            ))}
            <span className="modal-hint">{t('git.flow.finishAgents')}</span>
          </div>
        )}
        <div className="row right">
          <button onClick={onCancel}>{t('common.cancel')}</button>
          <button className="primary" disabled={off} onClick={submit}>
            {t('git.flow.finishConfirm')}
          </button>
        </div>
      </div>
    </div>
  )
}
