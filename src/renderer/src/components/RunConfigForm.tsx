import { useState } from 'react'
import type { Jdk, PythonInterpreter, RunConfig } from '../../../core/types'
import type { RunContext } from '../../../core/run/build'
import { buildCommand } from '../../../core/run/build'
import { availableOptionalFields, type TestReportSpec } from '../../../core/run/types'
import type { PackageManager } from '../../../core/run/config'
import { toRelativeCwd } from '../../../core/run/config'
import type { MessageKey } from '../../../core/i18n'
import { runTypeIcon } from '../../../core/run/typeIcon'
import { useI18n } from '../i18n/I18nProvider'
import { FileIcon } from './FileIcon'
import { Select, type SelectOption } from './Select'
import { EnvTable } from './EnvTable'
import { ConfigRefList } from './ConfigRefList'
import { ChevronDown } from 'lucide-react'

/** Label for the JDK select — the version, vendor and path all have to be visible.
 *  Lifted from RunConfigDialog (deleted in Task 8) rather than imported from it. */
function jdkLabel(j: Jdk): string {
  return `${j.version}${j.vendor ? ` (${j.vendor})` : ''} · ${j.path}`
}

/** Label for the Python interpreter select — same shape as jdkLabel, minus the vendor Python has none of. */
function pythonInterpreterLabel(p: PythonInterpreter): string {
  return `${p.version} · ${p.path}`
}

/** The right-hand pane of RunConfigManager — required fields for the configuration's kind, an
 *  "add optional field" menu, and the assembled command as a read-only preview.
 *
 *  Owns its own draft: reseeded from `config` whenever the selection changes (by id, not by content —
 *  the same convention RunConfigManager used before this moved here). Changes go up through onChange as
 *  they happen; the dialog owns the draft and Apply stores it (core/run/draft.ts). The preview below
 *  reads the local draft rather than `config` so it tracks what is actually being typed. */
export function RunConfigForm({
  config,
  all,
  context,
  isSpringBoot,
  jdks,
  pythonInterpreters,
  composeServices,
  dotnetProjects,
  npmScripts,
  projectPath,
  onChange,
  folders,
  onFolderChange,
  server = false,
  locked = false
}: {
  /** The selected item as the dialog's draft holds it — the local copy is reseeded from it whenever
   *  the selection changes. */
  config: RunConfig
  /** The dialog's whole draft list — what the before-launch and member pickers may offer, and how a
   *  chip finds the name to show. Not `configs`: a configuration added with ＋ a moment ago is a
   *  valid target and is only in the draft. */
  all: RunConfig[]
  context: RunContext
  isSpringBoot: boolean
  /** null while still loading (RunConfigManager owns the fetch — it does not depend on the selection) */
  jdks: Jdk[] | null
  /** null while still loading. Unlike jdks this is refetched whenever projectPath changes — venv
   *  candidates live inside the project. */
  pythonInterpreters: PythonInterpreter[] | null
  /** null while still loading. Same "depends on projectPath" reasoning as pythonInterpreters — the
   *  compose file, if any, lives inside the project. Feeds the services field's candidate hint; the
   *  field itself stays a plain text input (space-separated names), not a multi-select — this codebase
   *  has no multi-select control. */
  composeServices: string[] | null
  /** null while still loading. Same "depends on projectPath" reasoning as the two above — the .csproj/
   *  .fsproj/.sln files live inside the project. Unlike composeServices this is a real Select's item
   *  list, not a hint: the project file is dotnet's one required field, so a candidate list beats a
   *  path typed from memory. A file the scan did not reach (it stops three levels down) is still
   *  reachable through the field's own "Browse…" button. */
  dotnetProjects: string[] | null
  /** Script names already known for this project (from the npm seeds RunConfigManager already has) —
   *  the candidate list for the script Select. Not part of the plan's original prop list, but the
   *  Select this field calls for needs a source for "package.json's scripts", and this is the data
   *  RunConfigManager already holds; there is no IPC round trip to add. */
  npmScripts: string[]
  /** Base for the working-folder, JDK and interpreter "Choose…" pickers, and for the relative-cwd
   *  conversion */
  projectPath: string
  onChange: (config: RunConfig) => void
  /** The folders already in use, for the picker. Creating one is the tree's ＋folder button — this
   *  field only files a configuration into a folder that exists, or takes it out. */
  folders: string[]
  onFolderChange: (folder: string) => void
  /** A server project's configuration (server runs design §5.8): this computer's folder and file pickers would name
   *  this computer's paths, so none is offered; the person types a path relative to the project and the Host checks it. */
  server?: boolean
  /** Every field off: a server's stored Docker configuration, a read-only pairing, or a server app attached. */
  locked?: boolean
}): React.JSX.Element {
  const { t } = useI18n()

  const [draft, setDraft] = useState<RunConfig>(config)
  const [draftForId, setDraftForId] = useState(config.id)
  // Optional fields added during this editing session but still empty — shown until the value is
  // typed (then visible() below picks it up from the value itself) or the selection changes.
  const [shown, setShown] = useState<Set<string>>(new Set())
  const [addOpen, setAddOpen] = useState(false)
  // The name to restore when the field is blurred empty. It cannot come from `config` any more: with
  // update() reporting every keystroke, config.name is already '' by the time blur runs. Seeded when
  // the selection changes and refreshed on every blur that leaves a real name, so a rename that
  // succeeded is what a later clearing falls back to.
  const [lastGoodName, setLastGoodName] = useState(config.name)
  if (draftForId !== config.id) {
    setDraftForId(config.id)
    setDraft(config)
    setShown(new Set())
    setAddOpen(false)
    setLastGoodName(config.name)
  } else if (config.folder !== draft.folder) {
    // `folder` is the one field this form does not own: the tree's folder button, the picker and a
    // folder rename all set it from outside, and none of them changes the id, so the reseed above
    // never fires for them. Without this the local copy keeps the old value and the next keystroke
    // spreads it back over the change.
    const next = { ...draft } as RunConfig & { folder?: string }
    if (config.folder === undefined) delete next.folder
    else next.folder = config.folder
    setDraft(next)
  }

  // Every change goes up at once: the dialog owns the draft (RunConfigManager, core/run/draft.ts) and
  // nothing is stored until Apply, so there is no longer a reason to hold typed text back until blur.
  // The local copy exists only so an input's value never lags the keystroke.
  const update = (next: RunConfig): void => {
    setDraft(next)
    onChange(next)
  }
  // Keys that are optional in the model and reach the draft as typed text — a value left blank means
  // "not set", the same convention RunConfigDialog used for cwd (`cwd.trim() || undefined`). javaHome
  // is never typed freehand here (Select or the folder picker only) and clears itself.
  const BLANKABLE = [
    'cwd', 'args', 'springProfiles', 'features', 'packagePath', 'nodePath', 'target', 'composeFile', 'services',
    'dockerfilePath', 'buildArgs', 'runArgs', 'configuration', 'previewUrl'
  ] as const
  // On blur: blanks become absent, and an emptied name falls back to the last name the field held that
  // was not itself blank — the name is the only thing naming this configuration in the tree and in the
  // toolbar, so an empty one leaves a row nobody can read or point at. A kind's *required* field is
  // deliberately not gated: an empty one stays empty, the tree marks it ⚠, and run.start is what
  // refuses to run it.
  const normalizeOnBlur = (): void => {
    const next = { ...draft } as unknown as Record<string, unknown>
    for (const k of BLANKABLE) if (next[k] === '') delete next[k]
    // A test report with no path is no test report (Phase 3 Part 2)
    const report = next.testReport as { path?: string } | undefined
    if (report !== undefined && (report.path ?? '').trim() === '') delete next.testReport
    const name = typeof next.name === 'string' ? next.name.trim() : ''
    if (name !== '') setLastGoodName(name)
    next.name = name === '' ? lastGoodName : name
    const cleaned = next as unknown as RunConfig
    if (JSON.stringify(cleaned) !== JSON.stringify(draft)) update(cleaned)
  }

  /** Which optional field keys are on screen: added this session, or already carrying a value —
   *  there is no separate "shown" list to persist, the value itself is the record. */
  const visible = (key: string): boolean =>
    shown.has(key) || (draft as unknown as Record<string, unknown>)[key] !== undefined
  // The complement of visible(), over this kind's optional fields. It lives in core/run/types.ts
  // rather than inline here so it can actually be tested — vitest is environment: 'node', so nothing
  // in this file can be rendered.
  const available = availableOptionalFields(draft, { springBoot: isSpringBoot }, shown)

  const pickCwd = async (): Promise<void> => {
    const dir = await window.api.system.pickFolder(projectPath)
    if (dir) update({ ...draft, cwd: toRelativeCwd(dir, projectPath) || undefined })
  }
  const pickFile = async (): Promise<void> => {
    if (draft.type !== 'node' && draft.type !== 'python') return
    const file = await window.api.system.pickFile(projectPath)
    // Stored project-relative, same as cwd — an absolute path breaks the moment the project moves.
    // Unlike cwd, file has no "empty means root" meaning, so the '' fallback there does not apply.
    if (file) update({ ...draft, file: toRelativeCwd(file, projectPath) })
  }
  const pickJdk = async (): Promise<void> => {
    if (draft.type !== 'gradle' && draft.type !== 'maven') return
    const dir = await window.api.system.pickFolder(draft.javaHome || undefined)
    if (dir) update({ ...draft, javaHome: dir })
  }
  const pickInterpreter = async (): Promise<void> => {
    if (draft.type !== 'python' && draft.type !== 'pytest') return
    // Unlike cwd/file, the interpreter is not stored project-relative — a venv interpreter belongs to
    // one machine's virtual environment, so an absolute path is the only value that means anything.
    const file = await window.api.system.pickFile(draft.interpreter || projectPath)
    if (file) update({ ...draft, interpreter: file })
  }
  const pickComposeFile = async (): Promise<void> => {
    if (draft.type !== 'compose') return
    const file = await window.api.system.pickFile(projectPath)
    // Project-relative, same as cwd — an empty value means "use what the project context found",
    // the same "empty means default" meaning as cwd's own '' fallback, so the same `|| undefined` applies.
    if (file) update({ ...draft, composeFile: toRelativeCwd(file, projectPath) || undefined })
  }
  const pickProject = async (): Promise<void> => {
    if (draft.type !== 'dotnet') return
    const file = await window.api.system.pickFile(projectPath)
    // Project-relative, same as node's file — the project file lives inside the project, so an absolute
    // path breaks the moment the project moves. Not blankable: it is dotnet's one required field.
    if (file) update({ ...draft, project: toRelativeCwd(file, projectPath) })
  }
  const pickDockerfilePath = async (): Promise<void> => {
    if (draft.type !== 'dockerfile') return
    const file = await window.api.system.pickFile(projectPath)
    // Same "empty means default" meaning as composeFile's own '' fallback — an empty value means
    // "docker build's own default of ./Dockerfile", not "no Dockerfile".
    if (file) update({ ...draft, dockerfilePath: toRelativeCwd(file, projectPath) || undefined })
  }

  const knownJdkPaths = new Set((jdks ?? []).map((j) => j.path))
  const jdkItems = (current: string): SelectOption[] => [
    { value: '', label: t('run.form.jdkNone') },
    ...(current && !knownJdkPaths.has(current)
      ? [{ value: current, label: t('run.form.jdkCustom', { path: current }) }]
      : []),
    ...(jdks ?? []).map((j) => ({ value: j.path, label: jdkLabel(j) }))
  ]
  const scriptItems: SelectOption[] =
    draft.type === 'npm'
      ? [
          ...npmScripts.map((s) => ({ value: s, label: s })),
          ...(draft.script && !npmScripts.includes(draft.script) ? [{ value: draft.script, label: draft.script }] : [])
        ]
      : []

  const knownInterpreterPaths = new Set((pythonInterpreters ?? []).map((p) => p.path))
  const interpreterItems = (current: string): SelectOption[] => [
    { value: '', label: t('run.form.interpreterAuto') },
    ...(current && !knownInterpreterPaths.has(current)
      ? [{ value: current, label: t('run.form.interpreterCustom', { path: current }) }]
      : []),
    ...(pythonInterpreters ?? []).map((p) => ({ value: p.path, label: pythonInterpreterLabel(p) }))
  ]

  // The scanned project files, plus whatever is stored if the scan did not turn it up (a stored value
  // from before the file moved, or one the "Browse…" button picked from deeper than the scan reaches) —
  // the same shape as scriptItems and interpreterItems. No empty row: the project file is required.
  const projectItems: SelectOption[] =
    draft.type === 'dotnet'
      ? [
          ...(dotnetProjects ?? []).map((p) => ({ value: p, label: p })),
          ...(draft.project && !(dotnetProjects ?? []).includes(draft.project)
            ? [{ value: draft.project, label: t('run.form.projectCustom', { path: draft.project }) }]
            : [])
        ]
      : []

  return (
    // A fieldset turns every control under it off at once, the Select's trigger and the chips' buttons included
    <fieldset className="rcm-fieldset" disabled={locked}>
      <div className="rcm-section">{t('run.section.configuration')}</div>
      <div className="field">
        <label>{t('run.form.nameLabel')}</label>
        <div className="row">
          <input
            type="text"
            value={draft.name}
            onChange={(e) => update({ ...draft, name: e.target.value })}
            onBlur={normalizeOnBlur}
          />
          {/* Inside a folder the tree groups by folder, so it no longer says what kind a configuration
              is. This is where that goes. */}
          <span className="rcm-badge">
            <FileIcon {...runTypeIcon(draft.type)} />
            {t(`run.type.${draft.type}` as MessageKey)}
          </span>
        </div>
      </div>

      <div className="field">
        <label>{t('run.form.folder')}</label>
        <Select
          items={[
            { value: '', label: t('run.form.folderNone') },
            ...folders.map((f) => ({ value: f, label: f }))
          ]}
          value={draft.folder ?? ''}
          onChange={onFolderChange}
          ariaLabel={t('run.form.folder')}
        />
      </div>

      {/* ---- required fields, one per kind ---- */}
      {draft.type === 'compound' && (
        <div className="field">
          <label>{t('run.field.members')}</label>
          {/* Members start together; the order here is display only. Sequencing is what the
              Before launch section below is for. */}
          <ConfigRefList
            ids={draft.members}
            all={all}
            hostId={draft.id}
            field="members"
            onChange={(members) => update({ ...draft, members })}
          />
        </div>
      )}
      {draft.type === 'shell' && (
        <div className="field">
          <label>{t('run.field.command')}</label>
          <input
            type="text"
            value={draft.command}
            onChange={(e) => update({ ...draft, command: e.target.value })}
            onBlur={normalizeOnBlur}
          />
        </div>
      )}
      {draft.type === 'npm' && (
        <div className="field">
          <label>{t('run.field.script')}</label>
          <Select
            items={scriptItems}
            value={draft.script}
            onChange={(v) => update({ ...draft, script: v })}
            ariaLabel={t('run.field.script')}
          />
        </div>
      )}
      {(draft.type === 'node' || draft.type === 'python') && (
        <div className="field">
          <label>{t('run.field.file')}</label>
          <div className="row">
            <input
              type="text"
              value={draft.file}
              onChange={(e) => update({ ...draft, file: e.target.value })}
              onBlur={normalizeOnBlur}
            />
            {!server && (
              <button type="button" onClick={() => void pickFile()}>
                {t('run.form.fileBrowse')}
              </button>
            )}
          </div>
        </div>
      )}
      {draft.type === 'gradle' && (
        <div className="field">
          <label>{t('run.field.tasks')}</label>
          <input
            type="text"
            value={draft.tasks}
            onChange={(e) => update({ ...draft, tasks: e.target.value })}
            onBlur={normalizeOnBlur}
          />
        </div>
      )}
      {draft.type === 'maven' && (
        <div className="field">
          <label>{t('run.field.goals')}</label>
          <input
            type="text"
            value={draft.goals}
            onChange={(e) => update({ ...draft, goals: e.target.value })}
            onBlur={normalizeOnBlur}
          />
        </div>
      )}
      {(draft.type === 'cargo' || draft.type === 'go') && (
        <div className="field">
          <label>{t('run.field.subcommand')}</label>
          <Select
            items={[
              { value: 'run', label: 'run' },
              { value: 'test', label: 'test' },
              { value: 'build', label: 'build' }
            ]}
            value={draft.subcommand}
            onChange={(v) => update({ ...draft, subcommand: v as 'run' | 'test' | 'build' })}
            ariaLabel={t('run.field.subcommand')}
          />
        </div>
      )}
      {/* The one kind whose required field is a scanned list: the project file. Drawn like the JDK and
          interpreter fields (Select + "Browse…") rather than like node's file (plain text + "Browse…"),
          because a .csproj path is not something anyone types from memory. */}
      {draft.type === 'dotnet' && (
        <div className="field">
          <label>{t('run.field.project')}</label>
          {dotnetProjects === null ? (
            <span className="check-note">{t('run.form.projectLoading')}</span>
          ) : (
            <div className="row">
              <Select
                className="path-select"
                items={projectItems}
                value={draft.project}
                onChange={(v) => update({ ...draft, project: v })}
                ariaLabel={t('run.field.project')}
              />
              {!server && (
                <button type="button" onClick={() => void pickProject()}>
                  {t('run.form.projectBrowse')}
                </button>
              )}
            </div>
          )}
        </div>
      )}
      {draft.type === 'dockerfile' && (
        <div className="field">
          <label>{t('run.field.imageTag')}</label>
          <input
            type="text"
            value={draft.imageTag}
            onChange={(e) => update({ ...draft, imageTag: e.target.value })}
            onBlur={normalizeOnBlur}
          />
        </div>
      )}

      {/* ---- optional fields, shown when added this session or already valued ---- */}
      {(draft.type === 'gradle' || draft.type === 'maven') && visible('javaHome') && (
        <div className="field">
          <label>{t('run.field.javaHome')}</label>
          {jdks === null ? (
            <span className="check-note">
              <span className="loading-spinner small" aria-hidden="true" /> {t('run.form.jdkLoading')}
            </span>
          ) : (
            <div className="row">
              <Select
                className="path-select"
                items={jdkItems(draft.javaHome ?? '')}
                value={draft.javaHome ?? ''}
                onChange={(v) => update({ ...draft, javaHome: v || undefined })}
                ariaLabel={t('run.field.javaHome')}
              />
              {!server && (
                <button type="button" onClick={() => void pickJdk()}>
                  {t('run.form.jdkBrowse')}
                </button>
              )}
            </div>
          )}
        </div>
      )}
      {(draft.type === 'gradle' || draft.type === 'maven') && visible('springProfiles') && (
        <div className="field">
          <label>{t('run.field.springProfiles')}</label>
          <input
            type="text"
            value={draft.springProfiles ?? ''}
            onChange={(e) => update({ ...draft, springProfiles: e.target.value })}
            onBlur={normalizeOnBlur}
          />
        </div>
      )}
      {draft.type === 'npm' && visible('packageManager') && (
        <div className="field">
          <label>{t('run.field.packageManager')}</label>
          <Select
            items={[
              { value: 'auto', label: `${t('run.field.packageManagerAuto')} (${context.packageManager})` },
              { value: 'npm', label: 'npm' },
              { value: 'pnpm', label: 'pnpm' },
              { value: 'yarn', label: 'yarn' },
              { value: 'bun', label: 'bun' }
            ]}
            value={draft.packageManager ?? 'auto'}
            onChange={(v) => update({ ...draft, packageManager: v as PackageManager | 'auto' })}
            ariaLabel={t('run.field.packageManager')}
          />
        </div>
      )}
      {draft.type === 'node' && visible('nodePath') && (
        <div className="field">
          <label>{t('run.field.nodePath')}</label>
          <input
            type="text"
            value={draft.nodePath ?? ''}
            onChange={(e) => update({ ...draft, nodePath: e.target.value })}
            onBlur={normalizeOnBlur}
          />
        </div>
      )}
      {draft.type === 'cargo' && visible('release') && (
        <label className="row check-small">
          <input
            type="checkbox"
            checked={!!draft.release}
            onChange={(e) => update({ ...draft, release: e.target.checked })}
          />
          {t('run.field.release')}
        </label>
      )}
      {draft.type === 'cargo' && visible('features') && (
        <div className="field">
          <label>{t('run.field.features')}</label>
          <input
            type="text"
            value={draft.features ?? ''}
            onChange={(e) => update({ ...draft, features: e.target.value })}
            onBlur={normalizeOnBlur}
          />
        </div>
      )}
      {draft.type === 'go' && visible('packagePath') && (
        <div className="field">
          <label>{t('run.field.packagePath')}</label>
          <input
            type="text"
            value={draft.packagePath ?? ''}
            onChange={(e) => update({ ...draft, packagePath: e.target.value })}
            onBlur={normalizeOnBlur}
          />
        </div>
      )}
      {draft.type === 'pytest' && visible('target') && (
        <div className="field">
          <label>{t('run.field.target')}</label>
          <input
            type="text"
            value={draft.target ?? ''}
            onChange={(e) => update({ ...draft, target: e.target.value })}
            onBlur={normalizeOnBlur}
          />
        </div>
      )}
      {(draft.type === 'python' || draft.type === 'pytest') && visible('interpreter') && (
        <div className="field">
          <label>{t('run.field.interpreter')}</label>
          {pythonInterpreters === null ? (
            <span className="check-note">
              <span className="loading-spinner small" aria-hidden="true" /> {t('run.form.interpreterLoading')}
            </span>
          ) : (
            <div className="row">
              <Select
                className="path-select"
                items={interpreterItems(draft.interpreter ?? '')}
                value={draft.interpreter ?? ''}
                onChange={(v) => update({ ...draft, interpreter: v || undefined })}
                ariaLabel={t('run.field.interpreter')}
              />
              {!server && (
                <button type="button" onClick={() => void pickInterpreter()}>
                  {t('run.form.interpreterBrowse')}
                </button>
              )}
            </div>
          )}
        </div>
      )}
      {draft.type === 'compose' && visible('composeFile') && (
        <div className="field">
          <label>{t('run.field.composeFile')}</label>
          <div className="row">
            <input
              type="text"
              value={draft.composeFile ?? ''}
              onChange={(e) => update({ ...draft, composeFile: e.target.value })}
              onBlur={normalizeOnBlur}
            />
            {!server && (
              <button type="button" onClick={() => void pickComposeFile()}>
                {t('run.form.composeFileBrowse')}
              </button>
            )}
          </div>
        </div>
      )}
      {draft.type === 'compose' && visible('services') && (
        <div className="field">
          <label>{t('run.field.services')}</label>
          <input
            type="text"
            value={draft.services ?? ''}
            onChange={(e) => update({ ...draft, services: e.target.value })}
            onBlur={normalizeOnBlur}
          />
          {composeServices === null ? (
            <span className="check-note">{t('run.form.composeServicesLoading')}</span>
          ) : (
            composeServices.length > 0 && (
              <span className="check-note">
                {t('run.form.composeServicesHint', { list: composeServices.join(', ') })}
              </span>
            )
          )}
        </div>
      )}
      {draft.type === 'compose' && visible('action') && (
        <div className="field">
          <label>{t('run.field.action')}</label>
          <Select
            items={[
              { value: 'up', label: 'up' },
              { value: 'build', label: 'build' }
            ]}
            value={draft.action ?? 'up'}
            onChange={(v) => update({ ...draft, action: v as 'up' | 'build' })}
            ariaLabel={t('run.field.action')}
          />
        </div>
      )}
      {draft.type === 'dockerfile' && visible('dockerfilePath') && (
        <div className="field">
          <label>{t('run.field.dockerfilePath')}</label>
          <div className="row">
            <input
              type="text"
              value={draft.dockerfilePath ?? ''}
              onChange={(e) => update({ ...draft, dockerfilePath: e.target.value })}
              onBlur={normalizeOnBlur}
            />
            {!server && (
              <button type="button" onClick={() => void pickDockerfilePath()}>
                {t('run.form.dockerfilePathBrowse')}
              </button>
            )}
          </div>
        </div>
      )}
      {draft.type === 'dockerfile' && visible('buildArgs') && (
        <div className="field">
          <label>{t('run.field.buildArgs')}</label>
          <input
            type="text"
            value={draft.buildArgs ?? ''}
            onChange={(e) => update({ ...draft, buildArgs: e.target.value })}
            onBlur={normalizeOnBlur}
          />
        </div>
      )}
      {draft.type === 'dockerfile' && visible('runArgs') && (
        <div className="field">
          <label>{t('run.field.runArgs')}</label>
          <input
            type="text"
            value={draft.runArgs ?? ''}
            onChange={(e) => update({ ...draft, runArgs: e.target.value })}
            onBlur={normalizeOnBlur}
          />
        </div>
      )}
      {/* Unlike cargo/go, dotnet's subcommand is optional — an unset one runs, which is the same value
          the command assembly falls back to (build.ts's 'dotnet' case), so the Select shows 'run'. */}
      {draft.type === 'dotnet' && visible('subcommand') && (
        <div className="field">
          <label>{t('run.field.subcommand')}</label>
          <Select
            items={[
              { value: 'run', label: 'run' },
              { value: 'test', label: 'test' },
              { value: 'build', label: 'build' }
            ]}
            value={draft.subcommand ?? 'run'}
            onChange={(v) => update({ ...draft, subcommand: v as 'run' | 'test' | 'build' })}
            ariaLabel={t('run.field.subcommand')}
          />
        </div>
      )}
      {draft.type === 'dotnet' && visible('configuration') && (
        <div className="field">
          <label>{t('run.field.configuration')}</label>
          <input
            type="text"
            value={draft.configuration ?? ''}
            onChange={(e) => update({ ...draft, configuration: e.target.value })}
            onBlur={normalizeOnBlur}
          />
        </div>
      )}
      {/* dockerfile has no generic args field — buildArgs/runArgs above cover it, so it is excluded here
          the same way shell is (shell's args go straight into the command instead). compound has no
          args either — it starts no process. */}
      {draft.type !== 'shell' && draft.type !== 'dockerfile' && draft.type !== 'compound' && visible('args') && (
        <div className="field">
          <label>{t('run.field.args')}</label>
          <input
            type="text"
            value={draft.args ?? ''}
            onChange={(e) => update({ ...draft, args: e.target.value })}
            onBlur={normalizeOnBlur}
          />
        </div>
      )}
      {visible('allowMultipleInstances') && (
        <label className="row check-small">
          <input
            type="checkbox"
            checked={!!draft.allowMultipleInstances}
            onChange={(e) => update({ ...draft, allowMultipleInstances: e.target.checked })}
          />
          {t('run.field.allowMultipleInstances')}
        </label>
      )}
      {draft.type !== 'compound' && visible('previewUrl') && (
        <div className="field">
          <label>{t('run.field.previewUrl')}</label>
          <input
            type="text"
            placeholder="http://localhost:5173"
            value={draft.previewUrl ?? ''}
            onChange={(e) => update({ ...draft, previewUrl: e.target.value })}
            onBlur={normalizeOnBlur}
          />
        </div>
      )}
      {draft.type !== 'compound' && visible('testReport') && (
        <div className="field">
          <label>{t('run.field.testReport')}</label>
          <div className="row">
            <Select
              items={[
                { value: 'junit-xml', label: 'JUnit XML' },
                { value: 'vitest-json', label: 'Vitest JSON' }
              ]}
              value={draft.testReport?.format ?? 'junit-xml'}
              onChange={(v) => update({ ...draft, testReport: { format: v as TestReportSpec['format'], path: draft.testReport?.path ?? '' } })}
              ariaLabel={t('run.form.testReportFormat')}
            />
            <input
              type="text"
              aria-label={t('run.form.testReportPath')}
              placeholder={t('run.form.testReportPath')}
              value={draft.testReport?.path ?? ''}
              onChange={(e) => update({ ...draft, testReport: { format: draft.testReport?.format ?? 'junit-xml', path: e.target.value } })}
              onBlur={normalizeOnBlur}
            />
          </div>
          <span className="check-note">{t('run.form.testReportHint')}</span>
        </div>
      )}
      {visible('cwd') && (
        <div className="field">
          <label>{t('run.field.cwd')}</label>
          <div className="row">
            <input
              type="text"
              className="run-config-cwd"
              value={draft.cwd ?? ''}
              onChange={(e) => update({ ...draft, cwd: e.target.value })}
              onBlur={normalizeOnBlur}
            />
            {!server && (
              <button type="button" onClick={() => void pickCwd()}>
                {t('run.form.cwdBrowse')}
              </button>
            )}
          </div>
        </div>
      )}
      {visible('env') && (
        <>
          <div className="rcm-section">{t('run.section.environment')}</div>
          <div className="field">
            <label>{t('run.field.env')}</label>
            {/* Once the table is on screen it stays: clearing the last key makes the record undefined, and
                without this the section would unmount with the caret still in it. */}
            <EnvTable
              env={draft.env}
              onChange={(env) => {
                setShown((s) => (s.has('env') ? s : new Set(s).add('env')))
                update({ ...draft, env })
              }}
            />
          </div>
        </>
      )}

      <div className="rcm-add-option">
        <button type="button" disabled={available.length === 0} onClick={() => setAddOpen((v) => !v)}>
          {t('run.form.addOption')}
          <ChevronDown size={12} />
        </button>
        {addOpen && (
          <div className="rcm-add-option-menu" onMouseLeave={() => setAddOpen(false)}>
            {available.map((key) => (
              <button
                key={key}
                type="button"
                className="rcm-add-option-item"
                onClick={() => {
                  setShown((s) => new Set(s).add(key))
                  setAddOpen(false)
                }}
              >
                {t(`run.field.${key}` as MessageKey)}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="rcm-section">{t('run.section.beforeLaunch')}</div>
      <div className="field">
        {/* Run to completion, in this order, before this configuration starts. A non-zero exit stops
            the chain (core/run/launch.ts). The order is the order they were added. */}
        <ConfigRefList
          ids={draft.beforeLaunch ?? []}
          all={all}
          hostId={draft.id}
          field="beforeLaunch"
          onChange={(beforeLaunch) => {
            // An empty list is stored as an absent field: absent and empty mean the same thing, and
            // one of them has to be canonical — the same rule cwd and folder follow.
            const next = { ...draft } as RunConfig & { beforeLaunch?: string[] }
            if (beforeLaunch.length === 0) delete next.beforeLaunch
            else next.beforeLaunch = beforeLaunch
            update(next)
          }}
        />
      </div>

      {/* The assembled command. Built from the draft, not `config` — while the user is mid-edit the
          preview has to track what they are typing, not what was last saved. A compound has no
          command to assemble, and its member list already says what will run, so it gets no preview. */}
      {draft.type !== 'compound' && <div className="rcm-resolved">{buildCommand(draft, context)}</div>}
    </fieldset>
  )
}
