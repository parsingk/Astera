// A Job in a list.
import { useRouter } from 'expo-router'
import type { ReactNode } from 'react'
import { View } from 'react-native'
import type { JobRow as Job } from '../../../../packages/mobile-client/src'
import { jobLine } from '../lib/jobs'
import { plain } from '../lib/words'
import { LineRow } from './LineRow'
import { useLook } from './Look'
import { Strip } from './Strip'
import { Text, useLarge } from './Text'

export function JobRow({ computer, job, place, now, still, warn, onAsk }: { computer: string; job: Job; /** Its project, or its computer. */ place?: string; now: number; still: boolean; warn?: boolean; /** What it asks can be answered here. */ onAsk?(): void }): ReactNode {
  const { t, language } = useLook()
  const router = useRouter()
  const large = useLarge()
  const line = jobLine(job, now, language, t)
  const counted = line.mark === 'run' && job.total > 0
  const where = place && plain(place)
  return (
    <LineRow
      line={line}
      agent={job.agent === undefined ? null : { name: job.agent, mark: job.mark }}
      still={still}
      warn={warn}
      onPress={onAsk ?? (() => router.push({ pathname: '/job/[computer]/[id]', params: { computer, id: job.id } }))}
      metaSaid={[counted && t('job.count.said', { done: job.done, total: job.total }), where].filter(Boolean).join(', ')}
      meta={
        (counted || where) && line.code === undefined && line.more === undefined ? (
          <View style={{ marginTop: 3, flexDirection: 'row', flexWrap: large ? 'wrap' : 'nowrap', alignItems: 'center', columnGap: 8 }}>
            {counted && <Strip done={job.done} total={job.total} going={job.now !== undefined} />}
            {counted && <Text as="small">{`${job.done}/${job.total}`}</Text>}
            {where && <Text as="small" numberOfLines={1} style={{ flexShrink: 1 }}>{where}</Text>}
          </View>
        ) : undefined
      }
    />
  )
}
