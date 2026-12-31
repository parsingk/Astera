// An image that is here, fitted into the room there is, and larger under two fingers or two taps.
import { useEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react'
import { Animated, Image, PanResponder, View, type NativeTouchEvent } from 'react-native'
import { fit, moved, pinched, tapped, WHOLE, type Zoom } from '../lib/zoom'
import { useStill } from './still'

interface Size {
  width: number
  height: number
}
/** The most points a side of it is drawn in: larger than the screen, so that it is sharp when it is enlarged, and not so large
 *  that the phone has no memory for it. */
const DRAWN = 1200
const TAP_MS = 280
const TAP_NEAR = 12

/** `known`: its size, where the computer could tell. */
export function Picture({ uri, label, known, onFail }: { uri: string; label: string; known: Partial<Size>; onFail(): void }): ReactNode {
  const [size, setSize] = useState<Size | null>(known.width && known.height ? { width: known.width, height: known.height } : null)
  const [frame, setFrame] = useState<Size | null>(null)
  useEffect(() => {
    if (!size) Image.getSize(uri, (width, height) => setSize({ width, height }), onFail)
  }, [uri, size])
  return (
    <View onLayout={(e) => setFrame(e.nativeEvent.layout)} style={{ flex: 1, overflow: 'hidden' }}>
      {size && frame && <Drawn key={`${frame.width} ${frame.height}`} uri={uri} label={label} size={size} frame={frame} onFail={onFail} />}
    </View>
  )
}

type Place = { x: number; y: number }
const between = (a: NativeTouchEvent, b: NativeTouchEvent): Place & { far: number } => ({ x: (a.pageX + b.pageX) / 2, y: (a.pageY + b.pageY) / 2, far: Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY) })

function Drawn({ uri, label, size, frame, onFail }: { uri: string; label: string; size: Size; frame: Size; onFail(): void }): ReactNode {
  const box = useRef<ComponentRef<typeof View>>(null)
  const still = useStill()
  const whole = fit(size, frame)
  const k = Math.max(1, Math.min(DRAWN / Math.max(whole.width, whole.height), size.width / whole.width))
  const [{ x, y, scale, drag }] = useState(() => {
    const [x, y, scale] = [new Animated.Value(0), new Animated.Value(0), new Animated.Value(1 / k)]
    let now: Zoom = WHOLE
    const put = (to: Zoom, softly = false): void => {
      now = to
      for (const [v, toValue] of [[x, to.x], [y, to.y], [scale, to.scale / k]] as const) {
        if (softly && !still.current) Animated.timing(v, { toValue, duration: 180, useNativeDriver: true }).start()
        else v.setValue(toValue)
      }
    }
    /** Of the middle of the frame, in the window. */
    let middle: Place = { x: 0, y: 0 }
    let was: (Place & { far: number }) | null = null
    let fingers = 0
    let far = 0
    let tap: (Place & { at: number }) | null = null
    const drag = PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => {
        box.current?.measureInWindow((left, top, width, height) => (middle = { x: left + width / 2, y: top + height / 2 }))
        was = null
        fingers = 0
        far = 0
      },
      onPanResponderMove: ({ nativeEvent: { touches } }) => {
        const on = touches.length >= 2 ? between(touches[0], touches[1]) : touches[0] && { x: touches[0].pageX, y: touches[0].pageY, far: 0 }
        if (!on) return
        // A finger that came or went moves nothing
        if (was && fingers === touches.length) {
          far += Math.hypot(on.x - was.x, on.y - was.y) + Math.abs(on.far - was.far)
          const at = (p: Place): Place => ({ x: p.x - middle.x, y: p.y - middle.y })
          put(on.far > 0 && was.far > 0 ? pinched(now, { scale: on.far / was.far, from: at(was), to: at(on) }, size, frame) : moved(now, on.x - was.x, on.y - was.y, size, frame))
        }
        was = on
        fingers = touches.length
      },
      onPanResponderRelease: ({ nativeEvent: { pageX, pageY } }) => {
        if (far > TAP_NEAR || fingers > 1) return void (tap = null)
        const on = { x: pageX, y: pageY, at: Date.now() }
        if (tap && on.at - tap.at < TAP_MS && Math.hypot(on.x - tap.x, on.y - tap.y) < 3 * TAP_NEAR) {
          put(tapped(now, { x: on.x - middle.x, y: on.y - middle.y }, size, frame), true)
          tap = null
        } else tap = on
      }
    })
    return { x, y, scale, drag }
  })
  return (
    <View ref={box} collapsable={false} {...drag.panHandlers} accessible accessibilityRole="image" accessibilityLabel={label} style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
      <Animated.View pointerEvents="none" style={{ transform: [{ translateX: x }, { translateY: y }, { scale }] }}>
        <Image source={{ uri }} onError={onFail} accessibilityIgnoresInvertColors style={{ width: whole.width * k, height: whole.height * k }} />
      </Animated.View>
    </View>
  )
}
