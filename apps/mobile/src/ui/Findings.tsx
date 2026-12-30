// What was found in the work: by a check of it, each opened by a touch, or by the agent that reviewed it.
import { useState, type ReactNode } from 'react'
import { Pressable, View } from 'react-native'
import type { CheckRow, FileRow, Finding } from '../../../../packages/mobile-client/src'
import { inOrder } from '../../../../src/core/prompts/toolRequest'
import { findingsOf, locationOf, severityOf } from '../lib/result'
import { plain } from '../lib/words'
import { Icon } from './Icon'
import { useLook } from './Look'
import { Group, Part } from './Row'
import { Text } from './Text'

export function Failures({ check, tests, onOutput }: { check: CheckRow; /** They are tests, and not something else it looks for. */ tests: boolean; onOutput?(): void }): ReactNode {
  const { c, t } = useLook()
  const count = check.failures.length + check.more
  return (
    <Part title={t(tests ? 'result.tests.title' : 'result.problems')} count={count}>
      <Group inset={16}>
        {check.failures.map((f, i) => (
          <Fold key={i} failure={f} first={i === 0} />
        ))}
        {check.more > 0 && <Text as="sub" style={{ paddingHorizontal: 16, paddingVertical: 14 }}>{t('result.left', { n: check.more })}</Text>}
        {onOutput && (
          <Pressable accessibilityRole="button" onPress={onOutput} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 52, paddingHorizontal: 16, backgroundColor: pressed ? c.fill : undefined })}>
            <Text as="name" colour="accent" style={{ flex: 1, fontSize: 15 }}>{t('result.output')}</Text>
            <Icon name="right" size={18} colour="accent" width={2} />
          </Pressable>
        )}
      </Group>
    </Part>
  )
}

function Fold({ failure: f, first }: { failure: CheckRow['failures'][number]; first: boolean }): ReactNode {
  const { c } = useLook()
  const [open, setOpen] = useState(first)
  const where = f.file === undefined ? '' : `${plain(f.file)}${f.line === undefined ? '' : `:${f.line}`}`
  const why = f.detail === undefined ? '' : inOrder(f.detail).trim()
  return (
    <Pressable
      accessible
      accessibilityRole={why ? 'button' : 'text'}
      accessibilityState={why ? { expanded: open } : {}}
      accessibilityLabel={[plain(f.name), where, open && why].filter(Boolean).join(', ')}
      disabled={!why}
      onPress={() => setOpen(!open)}
      style={{ paddingHorizontal: 16, paddingVertical: 14, gap: open && why ? 10 : 4 }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10 }}>
        <Text as="name" style={{ flex: 1, lineHeight: 23 }}>{plain(f.name)}</Text>
        {why !== '' && (
          <View style={{ marginTop: 2, transform: [{ rotate: open ? '180deg' : '0deg' }] }}>
            <Icon name="down" size={18} colour="dim" />
          </View>
        )}
      </View>
      {open && why ? (
        <View style={{ padding: 12, borderRadius: 10, backgroundColor: c.ground }}>
          {where !== '' && <Text as="small" mono style={{ fontSize: 12.5, lineHeight: 20 }}>{where}</Text>}
          <Text as="small" mono asWritten colour="text" style={{ fontSize: 12.5, lineHeight: 20 }}>{why}</Text>
        </View>
      ) : (
        where !== '' && <Text as="small" mono numberOfLines={1} style={{ fontSize: 12.5, lineHeight: 18 }}>{where}</Text>
      )}
    </Pressable>
  )
}

export function Findings({ findings, files, onFile }: { findings: readonly Finding[]; /** Those the work changed. */ files: readonly FileRow[]; onFile(file: string, line?: number): void }): ReactNode {
  const { t } = useLook()
  const { must, other } = findingsOf(findings)
  return ([['findings.must', must], ['findings.other', other]] as const).map(
    ([title, of]) =>
      of.length > 0 && (
        <Part key={title} title={t(title)} count={of.length}>
          <Group inset={16}>
            {of.map((f) => (
              <One key={f.id} finding={f} files={files} onFile={onFile} />
            ))}
          </Group>
        </Part>
      )
  )
}

function One({ finding: f, files, onFile }: { finding: Finding; files: readonly FileRow[]; onFile(file: string, line?: number): void }): ReactNode {
  const { t } = useLook()
  const { ink, key } = severityOf[f.severity]
  const at = locationOf(f, files)
  const file = at?.file
  return (
    <View style={{ padding: 16, gap: 8 }}>
      <View accessible style={{ gap: 8 }}>
        <Text as="small" colour={ink} style={{ lineHeight: 18, fontWeight: '600' }}>{t(key)}</Text>
        <Text as="name" style={{ lineHeight: 23 }}>{plain(f.title)}</Text>
        <Text asWritten>{inOrder(f.text)}</Text>
      </View>
      {at &&
        (file === undefined ? (
          <Text as="small" mono>{plain(at.said)}</Text>
        ) : (
          <Pressable accessibilityRole="link" onPress={() => onFile(file, f.line)} style={({ pressed }) => ({ minHeight: 44, marginTop: -6, marginBottom: -10, flexDirection: 'row', alignItems: 'center', gap: 8, opacity: pressed ? 0.6 : 1 })}>
            <Icon name="file" size={16} colour="accent" />
            <Text as="small" mono colour="accent" style={{ flex: 1 }}>{plain(at.said)}</Text>
          </Pressable>
        ))}
    </View>
  )
}
