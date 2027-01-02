// On a result: the videos and images it made, the first video as a picture and the rest in rows.
import { useRouter } from 'expo-router'
import { useEffect, type ReactNode } from 'react'
import { Image, Pressable, View } from 'react-native'
import type { ComputerView, OutputRow, TaskResult } from '../../../../packages/mobile-client/src'
import { useOutputs } from '../client'
import { clockOf, dotsOf, nameIn, outputsSaid, shortFacts, sizeOf } from '../lib/outputs'
import { isOver } from '../lib/result'
import { plain } from '../lib/words'
import { Icon, type IconName } from './Icon'
import { useLook } from './Look'
import { useFirst, type Source } from './open'
import { PlayMark, shapeOf } from './Player'
import { Group, Part } from './Row'
import { Text } from './Text'

export const sourceOf = (id: string, f: OutputRow): Source => ({ name: f.rel, size: f.size, cmd: 'tasks-media-chunk', args: { id, file: f.rel } })

const GOING_MS = 30_000

export function Outputs({ computer, id, r }: { computer: ComputerView; id: string; r: TaskResult }): ReactNode {
  const { t } = useLook()
  const router = useRouter()
  const { got, again } = useOutputs(computer, id, r)
  // They are made as it is worked on
  const going = !isOver(r) && computer.state.at === 'live'
  useEffect(() => {
    if (!going) return
    const timer = setInterval(again, GOING_MS)
    return () => clearInterval(timer)
  }, [going, again])
  const said = outputsSaid(got)
  if (!said) return null
  if (said.at === 'cannot')
    return (
      <Group>
        <FileRow icon={said.name === undefined ? 'file' : 'pc'} title={t('outputs')} sub={t(said.key, said.name === undefined ? {} : { name: plain(said.name) })} onPress={said.again && again} again={said.again} />
      </Group>
    )
  const all = got && 'value' in got ? got.value.files : []
  const go = (f: OutputRow) => (): void => router.push({ pathname: '/output-file/[computer]/[id]', params: { computer: computer.runtimeId, id, file: f.rel } })
  return (
    <Part title={t('outputs')} count={said.count || undefined}>
      {said.film && <Film key={said.film.rel} computer={computer} id={id} f={said.film} name={plain(nameIn(all, said.film))} onPress={go(said.film)} />}
      {said.rows.length > 0 && (
        <Group inset={68}>
          {said.rows.map((f) => (
            <FileRow key={f.rel} icon={f.kind === 'video' ? 'play' : 'image'} title={plain(nameIn(all, f))} sub={shortFacts(f)} onPress={go(f)} />
          ))}
        </Group>
      )}
      {said.more > 0 && <Text as="small" style={{ paddingHorizontal: 4 }}>{t('files.more', { n: said.more })}</Text>}
      {said.left > 0 && <Text as="small" style={{ paddingHorizontal: 4 }}>{t('outputs.left', { n: said.left })}</Text>}
    </Part>
  )
}

export function FileRow({ icon, title, sub, again, onPress }: { icon: IconName; title: string; sub: string; /** Pressed, it is only read again. */ again?: boolean; onPress?(): void }): ReactNode {
  const { c, t } = useLook()
  return (
    <Pressable
      accessible
      accessibilityRole={onPress ? 'button' : 'text'}
      accessibilityLabel={[title, sub, again && t('retry')].filter(Boolean).join(', ')}
      disabled={!onPress}
      onPress={onPress}
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 68, paddingHorizontal: 16, paddingVertical: 13, backgroundColor: pressed ? c.fill : undefined })}
    >
      <View style={{ width: 40, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: c.fill }}>
        <Icon name={icon} colour="dim" />
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text as="name">{title}</Text>
        <Text as="sub">{sub}</Text>
      </View>
      {again ? <Text as="sub" colour="accent" style={{ fontWeight: '600' }}>{t('retry')}</Text> : onPress && <Icon name="right" size={18} colour="dim" />}
    </Pressable>
  )
}

function Film({ computer, id, f, name, onPress }: { computer: ComputerView; id: string; f: OutputRow; name: string; onPress(): void }): ReactNode {
  const { c, t } = useLook()
  const first = useFirst(computer, sourceOf(id, f))
  const { durationMs } = f.facts
  const sub = [dotsOf(f.facts), sizeOf(f.size)].filter(Boolean).join(', ')
  return (
    <Pressable
      accessible
      accessibilityRole="button"
      accessibilityLabel={[t('film.play'), name, durationMs !== undefined && clockOf(durationMs), sub].filter(Boolean).join(', ')}
      onPress={onPress}
      style={({ pressed }) => ({ borderRadius: 18, overflow: 'hidden', backgroundColor: c.card, opacity: pressed ? 0.8 : 1 })}
    >
      <View style={{ aspectRatio: shapeOf(f.facts), alignItems: 'center', justifyContent: 'center', backgroundColor: first === null ? c.fill : '#000000' }}>
        {first !== null && <Image source={{ uri: first }} resizeMode="contain" fadeDuration={150} accessibilityIgnoresInvertColors style={{ position: 'absolute', inset: 0 }} />}
        <PlayMark size={56} />
        {durationMs !== undefined && (
          <View style={{ position: 'absolute', right: 12, bottom: 12, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 7, backgroundColor: 'rgba(15,15,18,0.78)' }}>
            <Text as="small" style={{ color: '#ffffff', fontWeight: '600' }}>{clockOf(durationMs)}</Text>
          </View>
        )}
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 13 }}>
        <View style={{ flex: 1, gap: 2 }}>
          <Text as="name">{name}</Text>
          <Text as="sub">{sub}</Text>
        </View>
        <Icon name="right" size={18} colour="dim" />
      </View>
    </Pressable>
  )
}
