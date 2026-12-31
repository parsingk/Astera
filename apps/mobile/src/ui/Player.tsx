// A video of the computer's: in its place on a screen, and over all of it, turned on its side where it is wider than tall. The app
// itself stays upright.
import { useCallback, useEffect, useRef, useState, type ReactNode, type Ref } from 'react'
import { AccessibilityInfo, AppState, BackHandler, PanResponder, Pressable, StatusBar, useWindowDimensions, View } from 'react-native'
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg'
import { FilmView, type FilmPlayer, type FilmViewProps } from '../../modules/astera-link'
import { useLocked } from '../client'
import type { OutputRow } from '../../../../packages/mobile-client/src'
import { durationText } from '../../../../src/core/remote/outputs'
import { clockOf } from '../lib/outputs'
import { IconButton } from './Button'
import { Icon, Ring } from './Icon'
import { Dark, useLook } from './Look'
import type { Opened } from './open'
import { Text } from './Text'

/** The shape a film is shown in: its own, but not taller than wide. */
export const shapeOf = (d: { width?: number; height?: number } | null): number => (d?.width && d.height ? Math.max(1, d.width / d.height) : 16 / 9)

export function PlayMark({ size, icon = 'play' }: { size: number; icon?: 'play' | 'pause' }): ReactNode {
  return (
    <Dark>
      <View style={{ width: size, height: size, borderRadius: size / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(15,15,18,0.72)' }}>
        <Icon name={icon} size={size * 0.44} width={icon === 'play' ? 1.6 : 2.4} solid={icon === 'play'} />
      </View>
    </Dark>
  )
}

export interface Found {
  durationMs: number
  width: number
  height: number
}
export interface Playing {
  open: Opened
  size: number
  /** What the player found in it, once it could look. */
  found: Found | null
  /** The player that is up now did. */
  ready: boolean
  shape: number
  length: number
  at: number
  playing: boolean
  waits: boolean
  full: boolean
  /** Where a player that is put up begins. */
  begin: number
  ref: Ref<FilmPlayer>
  toggle(): void
  seek(ms: number): void
  setFull(on: boolean): void
  hears: Pick<FilmViewProps, 'onReady' | 'onAt' | 'onWait' | 'onStop' | 'onEnd' | 'onFail'>
}

/** It plays as it is opened: who opened it pressed play. */
export function usePlaying(open: Opened, { size, facts }: OutputRow, onFail: (why: 'format' | 'broken') => void): Playing {
  const player = useRef<FilmPlayer>(null)
  const [found, setFound] = useState<Found | null>(null)
  const [ready, setReady] = useState(false)
  const [at, setAt] = useState(0)
  const [playing, setPlaying] = useState(true)
  const [waits, setWaits] = useState(false)
  const [full, turn] = useState(false)
  const [begin, setBegin] = useState(0)
  const locked = useLocked()
  const length = found?.durationMs ?? facts.durationMs ?? 0
  useEffect(() => {
    if (locked) setPlaying(false)
    const left = AppState.addEventListener('change', (to) => void (to === 'background' && setPlaying(false)))
    return () => left.remove()
  }, [locked])
  const seek = useCallback((ms: number) => {
    setAt(ms)
    setBegin(ms)
    void player.current?.seek(ms)
  }, [])
  return {
    open, size, found, ready, shape: shapeOf(found ?? facts), length, at, playing, waits, full, begin, ref: player, seek,
    toggle: () => {
      if (!playing && length > 0 && at >= length - 300) seek(0)
      setPlaying(!playing)
    },
    setFull: (on) => {
      // Another view takes over where this one stands
      setBegin(at)
      setReady(false)
      setWaits(false)
      turn(on)
    },
    hears: {
      onReady: ({ nativeEvent: { durationMs, width, height } }) => {
        setFound({ durationMs, width, height })
        setReady(true)
      },
      onAt: ({ nativeEvent: { ms } }) => setAt(ms),
      onWait: ({ nativeEvent: { on } }) => setWaits(on),
      onStop: () => setPlaying(false),
      onEnd: () => setPlaying(false),
      onFail: ({ nativeEvent: { why } }) => onFail(why)
    }
  }
}

const FILL = { position: 'absolute', inset: 0 } as const

function Film({ p }: { p: Playing }): ReactNode {
  const { film } = p.open
  return film && <FilmView key={`${film.id} ${p.full}`} ref={p.ref} film={film.id} playing={p.playing} at={p.begin} style={FILL} {...p.hears} />
}

/** It is on its way: nothing is drawn of it yet, or it stands still for want of more. */
const comes = (p: Playing): boolean => p.playing && (!p.ready || p.waits)

export function Player({ p }: { p: Playing }): ReactNode {
  const { t } = useLook()
  return (
    <View style={{ gap: 6 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t(p.playing ? 'film.pause' : 'film.play')}
        accessibilityState={{ busy: comes(p) }}
        accessibilityValue={comes(p) ? { text: t('film.reading') } : undefined}
        onPress={p.toggle}
        style={{ borderRadius: 18, overflow: 'hidden', backgroundColor: '#000000', aspectRatio: p.shape, alignItems: 'center', justifyContent: 'center' }}
      >
        <View pointerEvents="none" style={[FILL, { opacity: p.waits && p.playing ? 0.55 : 1 }]}>{!p.full && <Film p={p} />}</View>
        {comes(p) ? <Dark><Ring size={32} colour="strong" width={3} /></Dark> : !p.playing && <PlayMark size={64} />}
      </Pressable>
      <Track p={p} end={<IconButton icon="full" label={t('film.full')} onPress={() => p.setFull(true)} />} />
    </View>
  )
}

const STEP_MS = 5_000
/** Where it is, and the way to any other place of it. */
function Track({ p, over = false, turned = false, end }: { p: Playing; /** Drawn on the film. */ over?: boolean; /** On its side: along it is down the phone. */ turned?: boolean; end?: ReactNode }): ReactNode {
  const { c, t } = useLook()
  const [held, setHeld] = useState<number | null>(null)
  const now = useRef({ p, turned, width: 1, from: 0 })
  now.current = { ...now.current, p, turned }
  const [drag] = useState(() =>
    PanResponder.create({
      onStartShouldSetPanResponder: () => now.current.p.length > 0,
      onMoveShouldSetPanResponder: () => now.current.p.length > 0,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (e) => {
        now.current.from = e.nativeEvent.locationX / now.current.width
        setHeld(share(now.current.from))
      },
      onPanResponderMove: (_, g) => setHeld(share(now.current.from + (now.current.turned ? g.dy : g.dx) / now.current.width)),
      onPanResponderRelease: (_, g) => {
        const { p, turned, width, from } = now.current
        p.seek(Math.round(share(from + (turned ? g.dy : g.dx) / width) * p.length))
        setHeld(null)
      },
      onPanResponderTerminate: () => setHeld(null)
    })
  )
  const at = held === null ? p.at : held * p.length
  const { state } = p.open
  const here = state?.at === 'reading' && p.size > 0 ? share(state.to / p.size) : 0
  const to = p.length > 0 ? share(at / p.length) : 0
  const [begun, whole] = [at >= p.length - 300 ? clockOf(p.length) : durationText(at), clockOf(p.length)]
  const step = (by: number): void => p.seek(Math.min(p.length, Math.max(0, p.at + by)))
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
      <Text as="small" colour={over ? 'strong' : 'dim'} importantForAccessibility="no" style={{ fontVariant: ['tabular-nums'] }}>{begun}</Text>
      <View
        {...drag.panHandlers}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={t('film.place')}
        accessibilityValue={{ text: `${begun} / ${whole}` }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={(e) => step(e.nativeEvent.actionName === 'increment' ? STEP_MS : -STEP_MS)}
        onLayout={(e) => void (now.current.width = Math.max(1, e.nativeEvent.layout.width))}
        style={{ flex: 1, height: 44, justifyContent: 'center' }}
      >
        <View pointerEvents="none" style={{ height: 4, borderRadius: 2, backgroundColor: over ? 'rgba(255,255,255,0.3)' : c.fill }}>
          <View style={{ position: 'absolute', height: 4, borderRadius: 2, width: `${Math.max(here, to) * 100}%`, backgroundColor: c.dim, opacity: 0.6 }} />
          <View style={{ position: 'absolute', height: 4, borderRadius: 2, width: `${to * 100}%`, backgroundColor: c.accent }} />
          <View style={{ position: 'absolute', left: `${to * 100}%`, top: held === null ? -4 : -7, width: held === null ? 12 : 18, height: held === null ? 12 : 18, marginLeft: held === null ? -6 : -9, borderRadius: 9, backgroundColor: c.accent }} />
        </View>
      </View>
      <Text as="small" colour={over ? 'strong' : 'dim'} importantForAccessibility="no" style={{ fontVariant: ['tabular-nums'] }}>{whole}</Text>
      {end !== undefined && <View style={{ marginRight: -10, marginLeft: -8 }}>{end}</View>}
    </View>
  )
}
const share = (v: number): number => Math.min(1, Math.max(0, v))

const SHOWN_MS = 3_000
/** Over all of the screen, which has it as its last. */
export function FullPlayer({ p, title }: { p: Playing; title: string }): ReactNode {
  const { t } = useLook()
  const { width, height } = useWindowDimensions()
  const [shown, setShown] = useState(true)
  const [read, setRead] = useState(false)
  const [frame, setFrame] = useState({ width, height })
  const wide = useRef(p.shape > 1).current
  const close = (): void => p.setFull(false)
  useEffect(() => void AccessibilityInfo.isScreenReaderEnabled().then(setRead), [])
  useEffect(() => {
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      close()
      return true
    })
    return () => back.remove()
  })
  useEffect(() => {
    if (!shown || !p.playing || read) return
    const timer = setTimeout(() => setShown(false), SHOWN_MS)
    return () => clearTimeout(timer)
  }, [shown, p.playing, read])
  const side = wide ? { position: 'absolute' as const, width: frame.height, height: frame.width, left: (frame.width - frame.height) / 2, top: (frame.height - frame.width) / 2, transform: [{ rotate: '90deg' }] } : FILL
  return (
    <Dark>
      <StatusBar hidden />
      <View accessibilityViewIsModal onLayout={(e) => setFrame(e.nativeEvent.layout)} style={[FILL, { backgroundColor: '#000000' }]}>
        <View style={side}>
          <View pointerEvents="none" style={FILL}><Film p={p} /></View>
          <Pressable accessible={false} importantForAccessibility="no" onPress={() => setShown(!shown)} style={[FILL, { alignItems: 'center', justifyContent: 'center' }]}>
            {comes(p) && <Ring size={40} colour="strong" width={3} />}
          </Pressable>
          {(shown || !p.playing) && (
            <View pointerEvents="box-none" style={FILL}>
              <View pointerEvents="none" style={FILL}>
                <Svg width="100%" height="100%">
                  <Defs>
                    <LinearGradient id="shade" x1="0" y1="0" x2="0" y2="1">
                      <Stop offset="0" stopColor="#000000" stopOpacity="0.55" />
                      <Stop offset="0.3" stopColor="#000000" stopOpacity="0" />
                      <Stop offset="0.65" stopColor="#000000" stopOpacity="0" />
                      <Stop offset="1" stopColor="#000000" stopOpacity="0.7" />
                    </LinearGradient>
                  </Defs>
                  <Rect width="100%" height="100%" fill="url(#shade)" />
                </Svg>
              </View>
              <View style={{ position: 'absolute', left: wide ? 52 : 12, right: wide ? 52 : 12, top: wide ? 14 : 40, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <IconButton icon="x" label={t('film.full.close')} onPress={close} />
                <Text as="name" numberOfLines={1} style={{ flex: 1 }}>{title}</Text>
              </View>
              {!comes(p) && (
                <Pressable accessibilityRole="button" accessibilityLabel={t(p.playing ? 'film.pause' : 'film.play')} onPress={p.toggle} style={{ position: 'absolute', left: '50%', top: '50%', marginLeft: -36, marginTop: -36 }}>
                  <PlayMark size={72} icon={p.playing ? 'pause' : 'play'} />
                </Pressable>
              )}
              <View style={{ position: 'absolute', left: wide ? 60 : 20, right: wide ? 60 : 20, bottom: wide ? 14 : 34 }}>
                <Track p={p} over turned={wide} />
              </View>
            </View>
          )}
        </View>
      </View>
    </Dark>
  )
}
