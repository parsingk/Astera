import type { MessageKey } from '../../../core/i18n'
import type { ActionId } from '../../../core/keys/binding'

/** Which list the title bar's box opens, and what it calls itself. With a project, the files, as Ctrl+P does; without
 *  one that list could only say to open a project, so the actions, as Ctrl+Shift+P does. */
export function titlebarSearchTarget(hasProject: boolean): {
  action: Extract<ActionId, 'file.quickOpen' | 'palette.open'>
  labelKey: Extract<MessageKey, 'titlebar.search.files' | 'titlebar.search.actions'>
} {
  return hasProject
    ? { action: 'file.quickOpen', labelKey: 'titlebar.search.files' }
    : { action: 'palette.open', labelKey: 'titlebar.search.actions' }
}

/**
 * The palette's door in the middle of the title bar. The palette opened only from its keys, and Windows and Linux have no
 * menu bar (main/index.ts), so nothing on screen said it was there, nor what is reached only from it. The box says what it
 * finds and the key that opens the same thing, the rail's way of teaching a key where it is clicked (App.tsx, the
 * explorer button): a person who clicks it once uses the key after.
 *
 * A button, not a text field: typing happens in the palette it opens, which owns the keys and the lists.
 */
export function TitlebarSearch({
  label,
  chord,
  onOpen
}: {
  label: string
  /** The key bound to what the box opens, already formatted; absent when the person took it away. */
  chord?: string
  onOpen: () => void
}): React.JSX.Element {
  const name = chord ? `${label} (${chord})` : label
  return (
    <button
      type="button"
      className="tb-search"
      aria-label={name}
      title={name}
      // A press leaves the focus where it was: the palette gives it back on closing to what held it as it opened (App.tsx
      // openPalette), the terminal or editor the person was in, as when the key opened it. Tab and Enter still reach it.
      onMouseDown={(e) => e.preventDefault()}
      onClick={onOpen}
      // The title bar maximizes on a double-click through a React handler, which reaches anything inside it (.tb-run)
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {/* A magnifier, in the app's SVG convention: a 16 viewBox in a single currentColor */}
      <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
        <circle cx="7" cy="7" r="4.6" />
        <line x1="10.4" y1="10.4" x2="14" y2="14" />
      </svg>
      <span className="tb-search-label">{label}</span>
      {chord && <kbd className="tb-search-chord">{chord}</kbd>}
    </button>
  )
}
