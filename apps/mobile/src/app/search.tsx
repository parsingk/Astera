// Finding a Job or a session by its name, on every computer.
import { useRouter } from 'expo-router'
import { useMemo, useState, type ReactNode } from 'react'
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, SectionList, TextInput, View } from 'react-native'
import type { JobRow as Job, SessionRow as Session } from '../../../../packages/mobile-client/src'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useComputers } from '../client'
import { found, projectsOf, STATES, type Filter } from '../lib/search'
import { plain } from '../lib/words'
import { Icon } from '../ui/Icon'
import { JobRow } from '../ui/JobRow'
import { CardPart } from '../ui/LineRow'
import { useLook } from '../ui/Look'
import { useNow } from '../ui/now'
import { SessionRow } from '../ui/SessionRow'
import { hint, Text } from '../ui/Text'

export default function Search(): ReactNode {
  const { c, t } = useLook()
  const router = useRouter()
  const edge = useSafeAreaInsets()
  const now = useNow()
  const computers = useComputers()
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState<Filter>({ state: null, project: null })
  const lists = useMemo(() => computers.map((x) => ({ runtimeId: x.runtimeId, jobs: x.jobs.value ?? [], sessions: x.sessions.value ?? [], projects: x.projects.value ?? [] })), [computers])
  const projects = useMemo(() => projectsOf(lists), [lists])
  const sections = useMemo(() => {
    const { jobs, sessions } = found(q, filter, lists, now)
    const all: { key: 'jobs' | 'sessions'; data: ({ computer: string; job: Job } | { computer: string; session: Session })[] }[] = [
      { key: 'jobs', data: jobs.map(({ computer, row }) => ({ computer, job: row })) },
      { key: 'sessions', data: sessions.map(({ computer, row }) => ({ computer, session: row })) }
    ]
    return all.filter((s) => s.data.length > 0)
  }, [q, filter, lists, now])
  const asked = q.trim() !== '' || filter.state !== null || filter.project !== null
  const placeOf = (computer: string, projectId?: string): string | undefined => {
    const at = computers.find((x) => x.runtimeId === computer)
    return [computers.length > 1 && at?.name, at?.projects.value?.find((p) => p.id === projectId)?.name].filter(Boolean).join(', ') || undefined
  }
  return (
    <KeyboardAvoidingView behavior="padding" style={{ flex: 1, backgroundColor: c.ground, paddingTop: edge.top }}>
      <View style={{ minHeight: 56, paddingLeft: 16, paddingRight: 8, flexDirection: 'row', alignItems: 'center', gap: 4 }}>
        <View style={{ flex: 1, minHeight: 44, paddingLeft: 14, borderRadius: 14, backgroundColor: c.card, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <Icon name="search" colour="dim" />
          <TextInput
            autoFocus
            value={q}
            onChangeText={setQ}
            accessibilityLabel={t('search.what')}
            placeholder={hint(t('search.what'))}
            placeholderTextColor={c.dim}
            selectionColor={c.accent}
            returnKeyType="search"
            autoCorrect={false}
            autoCapitalize="none"
            // An iPhone's field is one used before, and keeps the line height of that one where it is given none: in large text a
            // line higher than the field, where its hint is small and cut off
            style={[{ flex: 1, minHeight: 44, paddingVertical: 0, fontSize: 16, color: c.strong }, Platform.OS === 'ios' && { lineHeight: 20 }]}
          />
          {q !== '' && (
            <Pressable accessibilityRole="button" accessibilityLabel={t('search.clear')} onPress={() => setQ('')} style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
              <Icon name="x" size={18} colour="dim" />
            </Pressable>
          )}
        </View>
        <Pressable accessibilityRole="button" onPress={() => router.back()} style={{ minHeight: 44, paddingHorizontal: 10, justifyContent: 'center' }}>
          <Text as="name" colour="accent" style={{ fontWeight: '500' }}>{t('cancel')}</Text>
        </Pressable>
      </View>
      <SectionList
        sections={sections}
        keyExtractor={(h) => `${h.computer} ${'job' in h ? h.job.id : h.session.id}`}
        stickySectionHeadersEnabled={false}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={{ paddingBottom: Math.max(edge.bottom, 16) + 8 }}
        ListHeaderComponent={
          <View style={{ paddingTop: 8 }}>
            {projects.length > 1 && <Chips all={t('search.projects')} items={projects.map((p) => [p, plain(p)])} on={filter.project} pick={(project) => setFilter({ ...filter, project })} />}
            <Chips all={t('search.states')} items={STATES.map((s) => [s, t(`search.${s}`)])} on={filter.state} pick={(state) => setFilter({ ...filter, state })} />
          </View>
        }
        renderSectionHeader={({ section }) => (
          <View accessible accessibilityRole="header" style={{ flexDirection: 'row', gap: 6, paddingHorizontal: 20, paddingTop: 16, paddingBottom: 10 }}>
            <Text as="section">{t(section.key === 'jobs' ? 'search.jobs' : 'tab.sessions')}</Text>
            <Text as="section" colour="dim" style={{ fontWeight: '400' }}>{String(section.data.length)}</Text>
          </View>
        )}
        renderItem={({ item, index, section }) => {
          const at = { computer: item.computer, now, still: computers.find((x) => x.runtimeId === item.computer)?.state.at !== 'live' }
          return (
            <View style={{ paddingHorizontal: 16 }}>
              <CardPart first={index === 0} last={index === section.data.length - 1}>
                {'job' in item ? <JobRow {...at} job={item.job} place={placeOf(item.computer, item.job.projectId)} /> : <SessionRow {...at} session={item.session} place={placeOf(item.computer, item.session.projectId)} />}
              </CardPart>
            </View>
          )
        }}
        ListEmptyComponent={asked ? <Text center colour="dim" style={{ paddingTop: 48 }}>{t('search.none')}</Text> : undefined}
      />
    </KeyboardAvoidingView>
  )
}

function Chips<T extends string>({ all, items, on, pick }: { all: string; items: readonly (readonly [T, string])[]; on: T | null; pick(to: T | null): void }): ReactNode {
  const { c } = useLook()
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 8, paddingHorizontal: 16 }}>
      {([[null, all], ...items] as const).map(([value, label]) => {
        const is = value === on
        return (
          <Pressable key={value ?? ''} accessibilityRole="button" accessibilityState={{ selected: is }} onPress={() => pick(value)} style={{ minHeight: 44, justifyContent: 'center' }}>
            <View style={{ minHeight: 36, justifyContent: 'center', paddingHorizontal: 14, borderRadius: 18, backgroundColor: is ? c.accentSoft : c.card }}>
              <Text as="sub" colour={is ? 'accent' : 'text'} style={{ fontWeight: is ? '600' : '500' }}>{label}</Text>
            </View>
          </Pressable>
        )
      })}
    </ScrollView>
  )
}
