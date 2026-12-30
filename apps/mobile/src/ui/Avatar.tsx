// The agent a line is of, by its mark, with what it is at in the corner.
import type { ReactNode } from 'react'
import { View } from 'react-native'
import Svg, { Path } from 'react-native-svg'
import { AGENT_MARKS, OPENAI_MARK, OPENCODE_MARK } from '../../../../src/core/agents/marks'
import type { Mark } from '../lib/jobs'
import { Icon, Ring } from './Icon'
import { useLook } from './Look'
import type { Palette } from './theme'

const isMark = (kind: string): kind is keyof typeof AGENT_MARKS => Object.hasOwn(AGENT_MARKS, kind)

/** `kind`: `claude`, `codex`, or what its registration is of. One without a mark here is a bot. */
export function AgentMark({ kind, size = 20 }: { kind?: string; size?: number }): ReactNode {
  const { c } = useLook()
  if (kind === 'claude')
    return (
      <Svg width={size} height={size} viewBox="0 0 24 24" stroke={c.claude} strokeWidth={2.6} strokeLinecap="round">
        <Path d="M12 3v18M3 12h18M5.6 5.6l12.8 12.8M18.4 5.6L5.6 18.4" />
      </Svg>
    )
  const { viewBox, d } = kind === 'codex' ? OPENAI_MARK : kind === 'opencode' ? OPENCODE_MARK : kind !== undefined && isMark(kind) ? AGENT_MARKS[kind] : { viewBox: '', d: '' }
  if (d === '') return <Icon name="bot" size={size} colour="dim" />
  return (
    <Svg width={size} height={size} viewBox={viewBox}>
      {kind === 'opencode' && <Path d={OPENCODE_MARK.faint} fill={c.strong} opacity={0.45} />}
      <Path d={d} fill={c.strong} fillRule="evenodd" />
    </Svg>
  )
}

const BADGES = {
  ask: ['ask', 'warn'],
  done: ['check', 'good'],
  fail: ['x', 'bad'],
  pause: ['pause', 'dim']
} as const satisfies Partial<Record<Mark, readonly [Parameters<typeof Icon>[0]['name'], keyof Palette]>>

/** `on` is the colour behind it. `still`: nothing is known to go on right now. `agent` is null where nobody was given it yet. */
export function Avatar({ agent, mark, on = 'card', still, size = 40 }: { agent: { name: string; mark?: string } | null; mark: Mark; on?: keyof Palette; still?: boolean; size?: number }): ReactNode {
  const { c } = useLook()
  const badge = mark === 'run' || mark === 'none' ? null : BADGES[mark]
  return (
    <View style={{ width: size, height: size, borderRadius: size * 0.3, alignItems: 'center', justifyContent: 'center', backgroundColor: c.fill }}>
      {agent ? <AgentMark kind={agent.mark ?? agent.name} size={Math.round(size * 0.52)} /> : <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: c.dim }} />}
      {(badge || mark === 'run') && (
        <View style={{ position: 'absolute', right: -6, bottom: -6, width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: c[on], backgroundColor: badge ? c[badge[1]] : c[on], alignItems: 'center', justifyContent: 'center' }}>
          {badge ? <Icon name={badge[0]} size={12} colour={on} width={3.6} /> : <Ring size={18} width={3.6} still={still} />}
        </View>
      )}
    </View>
  )
}
