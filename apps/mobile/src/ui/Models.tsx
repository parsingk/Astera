// The model a conversation runs on, beside the button that sends (mobile model design), and the sheet it is changed on.
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { FlatList, Pressable, View } from 'react-native'
import { sessionModels, type ComputerView, type SessionModels } from '../../../../packages/mobile-client/src'
import { toast, useModels } from '../client'
import { changeArgs, chipOf, effortIn, modelSaid } from '../lib/models'
import { plain } from '../lib/words'
import { AgentMark, Avatar } from './Avatar'
import { Button } from './Button'
import { Icon, Ring } from './Icon'
import { LinkNote } from './LinkNote'
import { useLook } from './Look'
import { Radio, Sheet } from './Sheet'
import { MONO, Text } from './Text'

export interface Model {
  /** null until it says, and where it is not `open` to be asked. */
  said: SessionModels | null
  going: boolean
  change(args: Record<string, unknown>): void
}
/** Held by the screen, for what writes there comes and goes with what the session asks. */
export function useModel(computer: ComputerView, id: string, open: boolean): Model {
  const { t } = useLook()
  const view = useModels(computer, id, open)
  const [sent, setSent] = useState(false)
  // What it answered a change with, until it is read again
  const [after, setAfter] = useState<SessionModels | null>(null)
  useEffect(() => setAfter(null), [view])
  return {
    said: after ?? view?.value ?? null,
    going: sent || computer.unknown.some((c) => c.cmd === 'sessions-model' && c.target === id),
    change: (args) => {
      setSent(true)
      void computer.run('sessions-model', args).end.then((end) => {
        setSent(false)
        if (end.at === 'done') return setAfter(sessionModels(end.body))
        toast.say(modelSaid(end, t)!)
      })
    }
  }
}

/** `facts` is the model its facts say. `off`: it takes no change at this moment. */
export function ModelChip({ computer, id, model, facts, agent, terminal, off }: { computer: ComputerView; id: string; model: Model; facts: string | null; agent: { name: string; mark?: string } | null; terminal: boolean; off: boolean }): ReactNode {
  const { c, t } = useLook()
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  const { said, going, change } = model
  const chip = chipOf({ said, model: facts, agent: agent ? (terminal ? t('talk.terminal', { agent: agent.name }) : agent.name) : '', terminal, may: computer.may })
  const mark = <AgentMark kind={agent?.mark ?? agent?.name} size={16} />
  if (!chip.picks || !said)
    return (
      <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        {mark}
        <Text as="small" numberOfLines={1} style={{ flexShrink: 1 }}>{[chip.name, chip.effort].filter(Boolean).join(' ')}</Text>
      </View>
    )
  const dead = off || going
  return (
    <View style={{ flex: 1, flexDirection: 'row' }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={[t('model.change'), chip.name, chip.effort].filter(Boolean).join(', ')}
        accessibilityState={{ disabled: dead, busy: going }}
        disabled={dead}
        onPress={() => setOpen(true)}
        style={({ pressed }) => ({ flexShrink: 1, minHeight: 44, marginLeft: -10, justifyContent: 'center', opacity: pressed ? 0.7 : 1 })}
      >
        <View style={{ minHeight: 32, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 16, flexDirection: 'row', alignItems: 'center', gap: 7, backgroundColor: c.fill }}>
          {mark}
          <Text as="small" colour={dead ? 'dim' : 'strong'} numberOfLines={1} style={{ flexShrink: 1, fontWeight: '600' }}>{chip.name}</Text>
          {chip.effort !== undefined && <Text as="small" numberOfLines={1}>{chip.effort}</Text>}
          {going ? <Ring size={14} /> : <Icon name="down" size={14} colour="dim" />}
        </View>
      </Pressable>
      {open && (
        <ModelSheet
          computer={computer}
          id={id}
          said={said}
          agent={agent}
          off={dead}
          onChange={(args) => {
            close()
            change(args)
          }}
          onClose={close}
        />
      )}
    </View>
  )
}

function ModelSheet({ computer, id, said, agent, off, onChange, onClose }: { computer: ComputerView; id: string; said: SessionModels; agent: { name: string; mark?: string } | null; off: boolean; onChange(args: Record<string, unknown>): void; onClose(): void }): ReactNode {
  const { c, t } = useLook()
  const [model, setModel] = useState(said.model)
  const [picked, setPicked] = useState<string | null>(null)
  const args = changeArgs(id, said, model, picked)
  const effort = model === null ? null : effortIn(said, model, picked)
  const efforts = said.models.find((m) => m.id === model)?.efforts ?? []
  return (
    <Sheet onClose={onClose} scrolls={false}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <Avatar agent={agent} mark="none" size={44} />
        <View style={{ flex: 1 }}>
          <Text as="sheet" style={{ fontSize: 20, lineHeight: 27 }}>{t('model')}</Text>
          <Text as="sub">{t('model.next')}</Text>
        </View>
      </View>
      <LinkNote computer={computer} />
      <FlatList
        accessibilityRole="radiogroup"
        data={said.models}
        extraData={model}
        keyExtractor={(m) => m.id}
        style={{ flexShrink: 1 }}
        contentContainerStyle={{ gap: 8 }}
        renderItem={({ item: m }) => <Radio label={plain(m.name)} sub={m.default ? t('model.usual') : undefined} on={m.id === model} onPress={() => setModel(m.id)} />}
      />
      {efforts.length > 0 && (
        <View style={{ gap: 8 }}>
          <Text as="small" style={{ fontSize: 14, lineHeight: 19, fontWeight: '600' }}>{t('model.effort')}</Text>
          <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {efforts.map((e) => {
              const on = e === effort
              return (
                <Pressable
                  key={e}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: on }}
                  onPress={() => setPicked(e)}
                  style={({ pressed }) => ({ flexGrow: 1, minHeight: 44, paddingHorizontal: 6, borderRadius: 12, alignItems: 'center', justifyContent: 'center', borderWidth: 1.5, borderColor: on ? c.accent : 'transparent', backgroundColor: on ? c.accentSoft : pressed ? c.fill : c.ground })}
                >
                  <Text as="small" colour={on ? 'strong' : 'text'} numberOfLines={1} style={{ fontFamily: MONO, fontWeight: '500' }}>{plain(e)}</Text>
                </Pressable>
              )
            })}
          </View>
        </View>
      )}
      <Button label={t('model.go')} disabled={off || args === null} onPress={() => args && onChange(args)} />
    </Sheet>
  )
}
