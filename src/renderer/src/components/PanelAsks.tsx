// What plugin panels ask the person (Plugin Ecosystem PE-B part 1), shown where main asks for it (`plugins:ask`): a new
// origin and a secret in the app's own confirm modal, once it is free; a file to pick or to name in a picker over the
// open project; and whether a file open in the editor takes a panel's save, answered by App without asking anyone. One
// ask is on screen at a time, in the order they came. Mounted once, beside ConfirmHost.
import { useEffect, useMemo, useRef, useState } from 'react'
import { useI18n } from '../i18n/I18nProvider'
import { confirmModalWithChoices, isConfirmOpen, settle, subscribe } from '../lib/confirm'
import { backdropProps } from '../lib/backdrop'
import { useQuickOpenFiles } from '../hooks/useQuickOpenFiles'
import { Select } from './Select'
import { createdPath, foldersOf, originAnswer, originConfirm, pickable, secretAnswer, secretConfirm } from '../lib/panelAsks'
import { displayPath } from '../lib/quickOpen'
import type { PanelAsk } from '../../../core/plugins/broker'

type Queued = { id: string; ask: PanelAsk }
type FileAsk = Extract<PanelAsk, { kind: 'pick' | 'create' }>
export type EditorSaveAnswer = 'absent' | 'dirty' | 'saved' | 'failed'

export function PanelAsks({ onEditorSave }: { onEditorSave: (path: string, text: string) => Promise<EditorSaveAnswer> }): React.JSX.Element | null {
  const { t } = useI18n()
  const [queue, setQueue] = useState<Queued[]>([])
  const [confirmFree, setConfirmFree] = useState(() => !isConfirmOpen())
  const editorSave = useRef(onEditorSave)
  editorSave.current = onEditorSave
  /** The ask the confirm modal shows now, so one main gave up on can be taken off it. */
  const inConfirm = useRef<string | null>(null)
  /** The picker ask main was last told is on screen. */
  const shownPicker = useRef<string | null>(null)
  const done = (id: string): void => setQueue((q) => q.filter((x) => x.id !== id))

  useEffect(() => subscribe((p) => setConfirmFree(p === null)), [])
  useEffect(() => {
    const offAsk = window.api.on('plugins:ask', ({ id, ask }) => {
      if (ask.kind === 'editorSave') {
        void editorSave.current(ask.path, ask.text).then(
          (editor) => window.api.plugins.answer(id, { editor }),
          () => window.api.plugins.answer(id, { editor: 'failed' })
        )
        return
      }
      setQueue((q) => [...q, { id, ask }])
    })
    const offGone = window.api.on('plugins:askGone', (id) => {
      if (inConfirm.current === id) settle(false)
      done(id)
    })
    return () => {
      offAsk()
      offGone()
    }
  }, [])

  const head = queue[0]
  // A picker on screen: the person's time starts now (final review I4)
  useEffect(() => {
    if (!head || (head.ask.kind !== 'pick' && head.ask.kind !== 'create') || shownPicker.current === head.id) return
    shownPicker.current = head.id
    void window.api.plugins.askShown(head.id)
  }, [head])
  useEffect(() => {
    // The store's own word, not this component's copy of it: a confirm opened since would answer this ask as a cancel
    if (!head || inConfirm.current === head.id || !confirmFree || isConfirmOpen()) return
    const ask = head.ask
    if (ask.kind !== 'origin' && ask.kind !== 'secret') return
    inConfirm.current = head.id
    // The person's time starts now, not when the ask was queued behind another (final review I4)
    void window.api.plugins.askShown(head.id)
    void confirmModalWithChoices(ask.kind === 'origin' ? originConfirm(ask, t) : secretConfirm(ask, t)).then((a) => {
      void window.api.plugins.answer(head.id, ask.kind === 'origin' ? originAnswer(a) : secretAnswer(a))
      inConfirm.current = null
      done(head.id)
    })
  }, [head, confirmFree, t])

  if (!head || (head.ask.kind !== 'pick' && head.ask.kind !== 'create')) return null
  const id = head.id
  return (
    <PanelFilePicker
      key={id}
      ask={head.ask}
      onAnswer={(path) => {
        void window.api.plugins.answer(id, { path })
        done(id)
      }}
    />
  )
}

/** The picker over the open project: a file of the panel's types to give it, or a folder and a name for a new one. */
function PanelFilePicker({ ask, onAnswer }: { ask: FileAsk; onAnswer: (path: string | null) => void }): React.JSX.Element {
  const { t } = useI18n()
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const [folder, setFolder] = useState('')
  const [name, setName] = useState(ask.kind === 'create' ? ask.suggestedName : '')
  const files = useQuickOpenFiles(ask.root, ask.kind === 'pick' ? query : '', true)
  const project = ask.root.split(/[\\/]/).filter((p) => p !== '').pop() ?? ask.root
  const rows = useMemo(() => pickable(files.paths, ask.extensions), [files.paths, ask.extensions])
  const folders = useMemo(() => foldersOf(files.paths, ask.root), [files.paths, ask.root])
  const target = ask.kind === 'create' ? createdPath(ask.root, folder, name, ask.extensions) : null

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      onAnswer(null)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onAnswer])

  return (
    <div className="modal-backdrop" {...backdropProps(() => onAnswer(null))}>
      <div className="modal confirm-modal panel-file-picker" onClick={(e) => e.stopPropagation()}>
        {ask.kind === 'pick' ? (
          <>
            <h2>{t('plugins.ask.pick.title', { plugin: ask.pluginName })}</h2>
            <p className="confirm-text confirm-body">{t('plugins.ask.pick.hint', { project, panel: ask.panelTitle })}</p>
            <input
              className="confirm-input"
              autoFocus
              placeholder={t('plugins.ask.pick.search')}
              aria-label={t('plugins.ask.pick.search')}
              value={query}
              spellCheck={false}
              onChange={(e) => {
                setQuery(e.target.value)
                setIndex(0)
              }}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') setIndex((i) => Math.min(i + 1, Math.max(rows.length - 1, 0)))
                else if (e.key === 'ArrowUp') setIndex((i) => Math.max(i - 1, 0))
                else if (e.key === 'Enter' && rows[index] !== undefined) onAnswer(rows[index])
                else return
                e.preventDefault()
              }}
            />
            <ul className="palette-list panel-file-picker-list" role="listbox" aria-label={t('plugins.ask.pick.title', { plugin: ask.pluginName })}>
              {rows.slice(0, 200).map((p, i) => {
                const shown = displayPath(ask.root, p)
                return (
                  <li
                    key={p}
                    role="option"
                    aria-selected={i === index}
                    className={`palette-row file${i === index ? ' selected' : ''}`}
                    onMouseEnter={() => setIndex(i)}
                    onClick={() => onAnswer(p)}
                  >
                    <span className="palette-title">{shown.name}</span>
                    {shown.folder !== '' && <span className="palette-detail">{shown.folder}</span>}
                  </li>
                )
              })}
            </ul>
            {rows.length === 0 && !files.indexing && <div className="palette-empty">{t('plugins.ask.pick.none')}</div>}
            <div className="row right">
              <button type="button" onClick={() => onAnswer(null)}>
                {t('common.cancel')}
              </button>
              <button className="primary" type="button" disabled={rows[index] === undefined} onClick={() => rows[index] !== undefined && onAnswer(rows[index])}>
                {t('plugins.ask.pick.choose')}
              </button>
            </div>
          </>
        ) : (
          <>
            <h2>{t('plugins.ask.create.title', { plugin: ask.pluginName })}</h2>
            <p className="confirm-text confirm-body">{t('plugins.ask.create.hint', { project, panel: ask.panelTitle })}</p>
            <label className="field">
              <span>{t('plugins.ask.create.folder')}</span>
              <Select
                items={folders.map((f) => ({ value: f, label: f === '' ? t('plugins.ask.projectRoot') : f }))}
                value={folder}
                onChange={setFolder}
                ariaLabel={t('plugins.ask.create.folder')}
              />
            </label>
            <label className="field">
              <span>{t('plugins.ask.create.name')}</span>
              <input
                className="confirm-input"
                autoFocus
                value={name}
                spellCheck={false}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter' || target === null) return
                  e.preventDefault()
                  onAnswer(target)
                }}
              />
            </label>
            {ask.extensions.length > 0 && <p className="settings-hint">{t('plugins.ask.create.types', { list: ask.extensions.map((x) => `.${x}`).join(', ') })}</p>}
            <div className="row right">
              <button type="button" onClick={() => onAnswer(null)}>
                {t('common.cancel')}
              </button>
              <button className="primary" type="button" disabled={target === null} onClick={() => target !== null && onAnswer(target)}>
                {t('plugins.ask.create.ok')}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
