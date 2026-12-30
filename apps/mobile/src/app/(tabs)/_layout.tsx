import { Tabs } from 'expo-router/js-tabs'
import type { ReactNode } from 'react'
import type { ColorValue } from 'react-native'
import { Icon, type IconName } from '../../ui/Icon'
import { useLook } from '../../ui/Look'
import { Text } from '../../ui/Text'
import type { Key } from '../../words'

const TABS = [['jobs', 'jobs', 'tab.jobs'], ['sessions', 'chat', 'tab.sessions']] as const satisfies readonly (readonly [string, IconName, Key])[]

export default function Lists(): ReactNode {
  const { c, t } = useLook()
  return (
    <Tabs screenOptions={{ headerShown: false, sceneStyle: { backgroundColor: c.ground }, tabBarStyle: { backgroundColor: c.ground, borderTopColor: c.line, borderTopWidth: 1, elevation: 0 } }}>
      {TABS.map(([name, icon, label]) => (
        <Tabs.Screen
          key={name}
          name={name}
          options={{
            title: t(label),
            tabBarIcon: ({ focused }: { focused: boolean; color: ColorValue }) => <Icon name={icon} size={24} colour={focused ? 'accent' : 'dim'} width={focused ? 2.1 : 1.7} />,
            // It stays under its icon however large the person's text is
            tabBarLabel: ({ focused }) => <Text colour={focused ? 'accent' : 'dim'} maxFontSizeMultiplier={1.3} numberOfLines={1} style={{ fontSize: 11, lineHeight: 14, fontWeight: focused ? '600' : '500' }}>{t(label)}</Text>
          }}
        />
      ))}
    </Tabs>
  )
}
