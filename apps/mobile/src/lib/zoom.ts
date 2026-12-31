// Where an image stands in its frame under two fingers, one, or a tap. Places are from the middle of the frame, in points.
interface Size {
  width: number
  height: number
}
interface Place {
  x: number
  y: number
}
/** How many times whole it is, and where its middle is. */
export interface Zoom extends Place {
  scale: number
}

export const WHOLE: Zoom = { scale: 1, x: 0, y: 0 }
const TAPPED = 2.5
const MOST = 4

/** All of it, as large as the frame lets it be. */
export function fit(image: Size, frame: Size): Size {
  const k = Math.min(frame.width / image.width, frame.height / image.height)
  return { width: image.width * k, height: image.height * k }
}

/** No edge of it comes away from that of the frame. */
function within({ scale, x, y }: Zoom, image: Size, frame: Size): Zoom {
  const { width, height } = fit(image, frame)
  const held = (v: number, large: number, small: number): number => {
    const most = (large * scale - small) / 2
    return most > 0 ? Math.min(most, Math.max(-most, v)) : 0
  }
  return { scale, x: held(x, width, frame.width), y: held(y, height, frame.height) }
}

export const moved = (v: Zoom, dx: number, dy: number, image: Size, frame: Size): Zoom => within({ ...v, x: v.x + dx, y: v.y + dy }, image, frame)

/** What was under `from` is under `to`, `by.scale` times as large as it was. */
export function pinched(v: Zoom, by: { scale: number; from: Place; to: Place }, image: Size, frame: Size): Zoom {
  // Twice its own dots, where it has that many
  const most = Math.max(MOST, (2 * image.width) / fit(image, frame).width)
  const scale = Math.min(most, Math.max(1, v.scale * by.scale))
  const k = scale / v.scale
  return within({ scale, x: by.to.x - (by.from.x - v.x) * k, y: by.to.y - (by.from.y - v.y) * k }, image, frame)
}

export const tapped = (v: Zoom, at: Place, image: Size, frame: Size): Zoom => (v.scale > 1 ? WHOLE : pinched(v, { scale: TAPPED, from: at, to: at }, image, frame))
