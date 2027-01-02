// The pairing code as text, for a phone whose camera cannot see the computer's screen.
import * as Clipboard from 'expo-clipboard'
import { useRouter } from 'expo-router'
import { useState, type ReactNode } from 'react'
import { Platform, TextInput, View } from 'react-native'
import { pairing } from '../client'
import { Button } from '../ui/Button'
import { useLook } from '../ui/Look'
import { Screen } from '../ui/Screen'
import { MONO, Text } from '../ui/Text'

export default function Manual(): ReactNode {
  const { c, t } = useLook()
  const router = useRouter()
  const [code, setCode] = useState('')
  const connect = (): void => {
    if (code.trim() !== '' && pairing.start(code)) router.push('/pairing')
  }
  return (
    <Screen foot={<Button label={t('manual.connect')} disabled={code.trim() === ''} onPress={connect} />}>
      <View style={{ gap: 12 }}>
        <Text as="hero">{t('manual.title')}</Text>
        <Text colour="dim">{t('manual.where')}</Text>
      </View>
      <View style={{ gap: 10 }}>
        <Text as="section" colour="dim">{t('manual.code')}</Text>
        <TextInput
          accessibilityLabel={t('manual.code')}
          value={code}
          onChangeText={setCode}
          multiline
          submitBehavior="submit"
          returnKeyType="go"
          onSubmitEditing={connect}
          // Letters, digits and signs: not the keys of another alphabet
          keyboardType={Platform.OS === 'ios' ? 'ascii-capable' : 'visible-password'}
          autoCapitalize="none"
          autoCorrect={false}
          spellCheck={false}
          autoComplete="off"
          textAlignVertical="top"
          style={{ minHeight: 120, paddingHorizontal: 16, paddingVertical: 14, borderRadius: 14, backgroundColor: c.card, color: c.strong, fontFamily: MONO, fontSize: 14, lineHeight: 22 }}
        />
        <Button kind="plain" icon="copy" height={48} label={t('manual.paste')} onPress={() => void Clipboard.getStringAsync().then(setCode)} />
      </View>
    </Screen>
  )
}
