// A meter's level beside its colour (remote status final review M12): a shape, a different one for each level, and the
// word a screen reader says. A meter that is well carries neither.

import { CircleAlert, TriangleAlert } from 'lucide-react'
import type { Level } from '../../../core/remote/overview'

export function LevelMark(p: { level: Level; word: string }): React.JSX.Element | null {
  if (p.level === 'ok') return null
  const Shape = p.level === 'danger' ? CircleAlert : TriangleAlert
  return (
    <>
      <Shape size={12} className={`remote-now-mark is-${p.level}`} aria-hidden />
      <span className="sr-only">{p.word}</span>
    </>
  )
}
