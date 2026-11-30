import { useI18n } from '../i18n/I18nProvider'

/**
 * The palette's other two lists, offered while the box is empty on files: the actions after `>`, the text in files after
 * `%`, each with its key. The key that opens the palette on actions is otherwise shown nowhere but Settings, since the
 * action list leaves out the action that opened it. A press keeps the focus in the box (the palette's own mousedown), so
 * typing goes on in the list it switched to.
 */
export function PaletteHints({
  actionsChord,
  textChord,
  onPick
}: {
  /** The keys bound to the two lists, already formatted; absent when the person took one away. */
  actionsChord?: string
  textChord?: string
  onPick: (prefix: '>' | '%') => void
}): React.JSX.Element {
  const { t } = useI18n()
  const hints = [
    { prefix: '>' as const, label: t('palette.title'), chord: actionsChord },
    { prefix: '%' as const, label: t('shortcut.search.text'), chord: textChord }
  ]
  return (
    <div className="palette-hints">
      {hints.map((h) => (
        <button key={h.prefix} type="button" className="palette-hint" onClick={() => onPick(h.prefix)}>
          <span className="palette-hint-prefix">{h.prefix}</span>
          {h.label}
          {h.chord && <kbd className="palette-chord">{h.chord}</kbd>}
        </button>
      ))}
    </div>
  )
}
