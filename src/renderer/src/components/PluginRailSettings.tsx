// Settings › Plugins › Left rail: which plugins show a button on the left rail, and in what order (the person,
// 2026-12-08). One row per sidebar view of the plugins that can show one now, in the rail's order: a grip to drag it to
// another place (or move it with the arrow keys), its icon and names, checked while it shows; beside the list, a preview
// of the rail as it will look. The others, and those that do not fit the window, open from the rail's More button.
// Opened from that menu, Settings puts the keyboard on the first checkbox (App.tsx).
import { useRef, useState } from 'react'
import { Ellipsis, GripVertical } from 'lucide-react'
import type { SidebarViewEntry } from '../../../core/plugins/pluginRows'
import { useI18n } from '../i18n/I18nProvider'
import { SidebarIcon } from './SidebarIcon'

/** Where an arrow key on row `i` of `n` moves it, counted as in front of a place; null at the ends and for other keys. */
export function railKeyMove(i: number, key: string, n: number): number | null {
  if (key === 'ArrowUp') return i > 0 ? i - 1 : null
  if (key === 'ArrowDown') return i < n - 1 ? i + 2 : null
  return null
}

export function PluginRailSettings({
  views,
  hidden,
  onToggle,
  onMove
}: {
  /** In the rail's order. */
  views: readonly SidebarViewEntry[]
  hidden: readonly string[]
  /** Shows (`true`) or hides a view by its key. */
  onToggle: (key: string, shown: boolean) => void
  /** Moves the view at `from` in front of `insertBefore`, both counted in `views`. */
  onMove: (from: number, insertBefore: number) => void
}): React.JSX.Element {
  const { t } = useI18n()
  // A row moved with the keyboard: its grip takes the focus back once the list is drawn in the new order
  const refocus = useRef<string | null>(null)
  // The row being dragged, and where it would land: plain values, as on the rail itself (App.tsx)
  const [drag, setDrag] = useState<string | null>(null)
  const [dropAt, setDropAt] = useState<number | null>(null)
  if (views.length === 0) return <p className="settings-hint">{t('settings.plugins.rail.none')}</p>
  const endDrag = (): void => {
    setDrag(null)
    setDropAt(null)
  }
  const drop = (e: { preventDefault(): void }): void => {
    e.preventDefault()
    const from = views.findIndex((v) => v.key === drag)
    const at = dropAt
    endDrag()
    if (from >= 0 && at !== null) onMove(from, at)
  }
  const shown = views.filter((v) => !hidden.includes(v.key))
  return (
    <>
      <p className="settings-hint">{t('settings.plugins.rail.hint')}</p>
      <div className="plugin-rail-split">
        {/* The list takes the drop, one on a row bubbling up to it, and one in the gap between rows where the line
            shows: a row handling it too would move the view twice */}
        <div
          className="plugin-rail-list"
          onDragOver={(e) => {
            if (drag !== null) e.preventDefault()
          }}
          onDrop={drop}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropAt(null)
          }}
        >
          {views.map((v, i) => {
            const name = t('plugin.sidebar.rail', { title: v.title, plugin: v.pluginName })
            return (
              <div
                key={v.key}
                className={
                  'plugin-rail-row' +
                  (drag === v.key ? ' dragging' : '') +
                  (dropAt === i ? ' drop-before' : '') +
                  (dropAt === i + 1 ? ' drop-after' : '')
                }
                draggable
                onDragStart={(e) => {
                  setDrag(v.key)
                  setDropAt(null)
                  e.dataTransfer.effectAllowed = 'move'
                  e.dataTransfer.setData('text/plain', v.key)
                }}
                onDragOver={(e) => {
                  if (drag === null) return
                  e.preventDefault()
                  const r = e.currentTarget.getBoundingClientRect()
                  setDropAt(e.clientY > r.top + r.height / 2 ? i + 1 : i)
                }}
                onDragEnd={endDrag}
              >
                <button
                  type="button"
                  className="plugin-rail-grip"
                  aria-label={t('settings.plugins.rail.move', { name: v.title })}
                  title={t('settings.plugins.rail.move', { name: v.title })}
                  ref={(el) => {
                    if (el === null || refocus.current !== v.key) return
                    refocus.current = null
                    el.focus()
                  }}
                  onKeyDown={(e) => {
                    const to = railKeyMove(i, e.key, views.length)
                    if (to === null) return
                    e.preventDefault()
                    refocus.current = v.key
                    onMove(i, to)
                  }}
                >
                  <GripVertical size={14} aria-hidden="true" />
                </button>
                <label className="plugin-rail-label">
                  <input
                    type="checkbox"
                    checked={!hidden.includes(v.key)}
                    onChange={(e) => onToggle(v.key, e.target.checked)}
                  />
                  <span className="plugin-rail-icon" aria-hidden="true">
                    <SidebarIcon name={v.icon} size={14} />
                  </span>
                  <span className="plugin-rail-name" title={name}>
                    {v.title}
                  </span>
                  <span className="plugin-rail-plugin">{v.pluginName}</span>
                </label>
              </div>
            )
          })}
        </div>
        <figure className="plugin-rail-preview">
          <div className="plugin-rail-preview-rail" aria-hidden="true">
            {shown.map((v) => (
              <span key={v.key} className="plugin-rail-preview-btn">
                <SidebarIcon name={v.icon} size={14} />
              </span>
            ))}
            {shown.length < views.length && (
              <span className="plugin-rail-preview-btn">
                <Ellipsis size={14} />
              </span>
            )}
          </div>
          <figcaption>{t('settings.plugins.rail.preview')}</figcaption>
        </figure>
      </div>
    </>
  )
}
