// A column of the Git panel whose width the person drags (git panel design §3): the sidebar with its handle on the
// right edge, the right column with its handle on the left. DetailColumn's pattern (kube): pointer listeners on window
// rather than pointer capture, only the pointer that started the drag heard, the width written to the element while
// dragging and to React state and localStorage once, on release.
import { useEffect, useRef, useState } from 'react'

const STEP = 16

const clamp = (w: number, min: number, max: number): number => Math.max(min, Math.min(max, Math.round(w)))

const saved = (key: string, def: number, min: number, max: number): number => {
  try {
    const v = Number(localStorage.getItem(key))
    return localStorage.getItem(key) !== null && Number.isFinite(v) ? clamp(v, min, max) : def
  } catch {
    return def
  }
}

export function ResizableColumn({
  edge,
  storageKey,
  def,
  min,
  max,
  label,
  className,
  children
}: {
  /** The edge the handle sits on. */
  edge: 'left' | 'right'
  storageKey: string
  def: number
  min: number
  max: number
  label: string
  className: string
  children: React.ReactNode
}): React.JSX.Element {
  const [width, setWidth] = useState(() => saved(storageKey, def, min, max))
  const colRef = useRef<HTMLDivElement>(null)
  const dragCleanup = useRef<(() => void) | null>(null)
  useEffect(() => () => dragCleanup.current?.(), [])

  const commit = (w: number): void => {
    setWidth(w)
    try {
      localStorage.setItem(storageKey, String(w))
    } catch {
      // the width just is not remembered
    }
  }
  // Dragging toward the column's inside narrows it: rightward for a handle on the left edge, leftward on the right.
  const sign = edge === 'left' ? -1 : 1

  const onPointerDown = (e: React.PointerEvent): void => {
    if (e.button !== 0) return
    e.preventDefault()
    if (dragCleanup.current) return
    const startId = e.pointerId
    const startX = e.clientX
    const startW = colRef.current?.getBoundingClientRect().width ?? width
    let latestX = startX
    let rafId = 0
    const target = (): number => clamp(startW + sign * (latestX - startX), min, max)
    const apply = (): void => {
      rafId = 0
      if (colRef.current) colRef.current.style.width = `${target()}px`
    }
    const cleanup = (): void => {
      if (rafId) cancelAnimationFrame(rafId)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      document.body.classList.remove('resizing')
      dragCleanup.current = null
    }
    // A move with no button held means the release was missed: end the drag there.
    const onMove = (ev: PointerEvent): void => {
      if (ev.pointerId !== startId) return
      if ((ev.buttons & 1) === 0) return onUp(ev)
      latestX = ev.clientX
      if (!rafId) rafId = requestAnimationFrame(apply)
    }
    const onUp = (ev: PointerEvent): void => {
      if (ev.pointerId !== startId) return
      const w = target()
      cleanup()
      commit(w)
    }
    dragCleanup.current = cleanup
    document.body.classList.add('resizing')
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  const onKeyDown = (e: React.KeyboardEvent): void => {
    const delta = e.key === 'ArrowLeft' ? -STEP : e.key === 'ArrowRight' ? STEP : 0
    if (delta === 0) return
    e.preventDefault()
    commit(clamp(width + sign * delta, min, max))
  }

  return (
    <div className={`git-col ${className}`} ref={colRef} style={{ width }}>
      {children}
      <div
        className={`git-col-resizer ${edge}`}
        role="separator"
        aria-orientation="vertical"
        aria-label={label}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={width}
        tabIndex={0}
        onPointerDown={onPointerDown}
        onKeyDown={onKeyDown}
      />
    </div>
  )
}
