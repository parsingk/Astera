// The sidebar's home view: the accounts and worktrees above an edge, history below it (lib/sidebarSplit.ts). The part
// above takes up to its share of the sidebar and scrolls inside it; history takes the rest and never less than its
// minimum, so a long list of accounts or worktrees no longer squeezes history to nothing. Dragging the edge moves the
// share, kept like cm.sidebarWidth.
import { useRef, useState, type ReactNode } from 'react'
import { useI18n } from '../i18n/I18nProvider'
import { SIDEBAR_SPLIT_KEY, splitAt, storedSplit } from '../lib/sidebarSplit'

function readSplit(): number {
  try {
    return storedSplit(localStorage.getItem(SIDEBAR_SPLIT_KEY))
  } catch {
    return storedSplit(null)
  }
}

export function SidebarSplit({ top, children }: { top: ReactNode; children: ReactNode }): React.JSX.Element {
  const { t } = useI18n()
  const [share, setShare] = useState(readSplit)
  const homeRef = useRef<HTMLDivElement>(null)
  const topRef = useRef<HTMLDivElement>(null)
  return (
    <div className="sidebar-home" ref={homeRef}>
      <div className="sidebar-top" ref={topRef} style={{ maxHeight: `${share * 100}%` }}>
        {top}
      </div>
      <div
        className="sidebar-split"
        role="separator"
        aria-orientation="horizontal"
        aria-label={t('common.resizeHistory')}
        onPointerDown={(e) => {
          const home = homeRef.current
          const above = topRef.current
          if (!home || !above) return
          e.preventDefault()
          const startId = e.pointerId
          // Where on the edge it was taken, so the edge does not jump to the pointer
          const grab = e.clientY - above.getBoundingClientRect().bottom
          let latest = share
          let rafId = 0
          const shareAt = (y: number): number => {
            const box = home.getBoundingClientRect()
            return splitAt(y - grab, { top: box.top, height: box.height })
          }
          const apply = (): void => {
            rafId = 0
            above.style.maxHeight = `${latest * 100}%`
          }
          // The same pointer checks as the sidebar's own resizer: another pointer is not this drag, and a move with no
          // button down is a release that never arrived
          const onMove = (ev: PointerEvent): void => {
            if (ev.pointerId !== startId) return
            if ((ev.buttons & 1) === 0) return onUp(ev)
            latest = shareAt(ev.clientY)
            if (!rafId) rafId = requestAnimationFrame(apply)
          }
          const onUp = (ev: PointerEvent): void => {
            if (ev.pointerId !== startId) return
            if (rafId) cancelAnimationFrame(rafId)
            window.removeEventListener('pointermove', onMove)
            window.removeEventListener('pointerup', onUp)
            window.removeEventListener('pointercancel', onUp)
            document.body.classList.remove('resizing-row')
            setShare(latest)
            try {
              localStorage.setItem(SIDEBAR_SPLIT_KEY, String(latest))
            } catch {
              // Storage off: the share holds for this run
            }
          }
          document.body.classList.add('resizing-row')
          window.addEventListener('pointermove', onMove)
          window.addEventListener('pointerup', onUp)
          window.addEventListener('pointercancel', onUp)
        }}
      />
      {children}
    </div>
  )
}
