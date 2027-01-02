// What this phone may do on the computer, how the connection to it stands, and how the app looks and speaks.
import Constants from 'expo-constants'
import { Redirect, useRouter } from 'expo-router'
import { useState, type ReactNode } from 'react'
import { Linking, ScrollView, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { ComputerView } from '../../../../../packages/mobile-client/src'
import Link from '../../../modules/astera-link'
import { client, lock, prefs, stateOf, useChosen, useNet, usePrefs } from '../../client'
import { isExample } from '../../example'
import { maySaid } from '../../lib/computer'
import { verdict } from '../../lib/diagnose'
import { CONTACT, privacyLink } from '../../lib/links'
import { switchLock } from '../../lib/lock'
import { LANGUAGES, THEMES, type Prefs } from '../../lib/prefs'
import { Button } from '../../ui/Button'
import { Head } from '../../ui/Head'
import { useAsk } from '../../ui/Lock'
import { useLook } from '../../ui/Look'
import { Notices } from '../../ui/Notices'
import { useNow } from '../../ui/now'
import { Group, Part, Setting, Switch } from '../../ui/Row'
import { Choices, Sheet } from '../../ui/Sheet'
import { Text } from '../../ui/Text'
import type { Key } from '../../words'

const THEME_WORDS = { system: 'pick.system', light: 'theme.light', dark: 'theme.dark' } as const satisfies Record<Prefs['theme'], Key>
const LANGUAGE_WORDS = { system: 'pick.system', ko: 'language.ko', en: 'language.en', ja: 'language.ja', es: 'language.es' } as const satisfies Record<Prefs['language'], Key>
const STANDS = { ok: 'diagnose.short.ok', bad: 'diagnose.short.bad', unknown: 'diagnose.looking' } as const satisfies Record<string, Key>

const web = (to: string): void => void Linking.openURL(to).catch(() => {})

export default function Settings(): ReactNode {
  const computer = useChosen()
  return computer ? <SettingsOf computer={computer} /> : <Redirect href="/" />
}

function SettingsOf({ computer }: { computer: ComputerView }): ReactNode {
  const { t, language: spoken } = useLook()
  const router = useRouter()
  const edge = useSafeAreaInsets()
  const now = useNow()
  const net = useNet()
  const { theme, language, lock: wanted } = usePrefs()
  const ask = useAsk()
  // Looked at with every tick of `now`: it is set in the phone's own settings
  const lockable = Link.lockable()
  const locks = lockable && wanted
  const [open, setOpen] = useState<'theme' | 'language' | 'forget' | null>(null)
  const close = (): void => setOpen(null)
  const { grant, projects, state } = computer
  const params = { computer: computer.runtimeId }
  const example = isExample(computer)
  const app = Constants.expoConfig?.version ?? ''
  return (
    <View style={{ flex: 1, paddingTop: edge.top }}>
      <Head computer={computer} list={computer.jobs} now={now} />
      <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 4, paddingBottom: 24, gap: 20 }}>
        <Text as="page">{t('tab.settings')}</Text>
        <Group inset={58}>
          <Setting icon="lock" title={t('settings.access')} value={maySaid(grant, t)} onPress={() => router.push({ pathname: '/access', params })} />
          <Setting icon="files" title={t('settings.projects')} value={t('settings.projects.n', { n: projects.value?.length ?? grant.projects.length })} onPress={() => router.push({ pathname: '/access', params })} />
          {!example && <Setting icon="link" title={t('settings.diagnose')} value={t(STANDS[verdict(stateOf(computer), net).is])} onPress={() => router.push({ pathname: '/diagnose', params })} />}
        </Group>
        {!example && <Notices />}
        <Part title={t('settings.app')}>
          <Group inset={58}>
            {!example && <Switch icon="phone" title={t('settings.lock')} sub={lockable ? undefined : t('settings.lock.none')} on={locks} disabled={!lockable} onPress={() => void switchLock(!locks, { lock, ask, set: (on) => prefs.set({ lock: on }) })} />}
            <Setting icon="sun" title={t('settings.theme')} value={t(THEME_WORDS[theme])} onPress={() => setOpen('theme')} />
            <Setting icon="globe" title={t('settings.language')} value={t(LANGUAGE_WORDS[language])} onPress={() => setOpen('language')} />
            <Setting icon="file" title={t('settings.forget')} onPress={() => setOpen('forget')} />
          </Group>
        </Part>
        <View style={{ gap: 10 }}>
          <Group inset={58}>
            <Setting icon="shield" title={t('settings.privacy')} onPress={() => web(privacyLink(spoken))} />
            <Setting icon="chat" title={t('settings.contact')} onPress={() => web(CONTACT)} />
          </Group>
          <Text as="small" style={{ paddingHorizontal: 4 }}>{state.at === 'live' && !example ? t('settings.versions', { app, computer: state.ready.version }) : t('settings.version', { app })}</Text>
        </View>
      </ScrollView>
      {open === 'theme' && <Choices title={t('settings.theme')} all={THEMES} chosen={theme} say={(v) => t(THEME_WORDS[v])} onChoose={(v) => prefs.set({ theme: v })} onClose={close} />}
      {open === 'language' && <Choices title={t('settings.language')} all={LANGUAGES} chosen={language} say={(v) => t(LANGUAGE_WORDS[v])} onChoose={(v) => prefs.set({ language: v })} onClose={close} />}
      {open === 'forget' && <Forget onClose={close} />}
    </View>
  )
}

function Forget({ onClose }: { onClose(): void }): ReactNode {
  const { t } = useLook()
  const [failed, setFailed] = useState(false)
  return (
    <Sheet onClose={onClose}>
      <View style={{ gap: 10 }}>
        <Text as="sheet" style={{ fontSize: 20, lineHeight: 27 }}>{t('forget.title')}</Text>
        <Text>{t('forget.text')}</Text>
        {failed && <Text colour="warn">{t('forget.failed')}</Text>}
      </View>
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <View style={{ flex: 1 }}><Button kind="plain" label={t('cancel')} onPress={onClose} /></View>
        <View style={{ flex: 1 }}><Button kind="danger" label={t('forget.do')} onPress={() => void client.forget().then(onClose, () => setFailed(true))} /></View>
      </View>
    </Sheet>
  )
}
