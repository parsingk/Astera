// The colours and the words of the moment, for every screen.
import { useLocales } from 'expo-localization'
import { createContext, use, useMemo, type ReactNode } from 'react'
import { useColorScheme } from 'react-native'
import { usePrefs } from '../client'
import { languageOf, sayIn, type Language, type Say } from '../words'
import { colours, type Mode, type Palette } from './theme'

export interface Look {
  c: Palette
  mode: Mode
  t: Say
  language: Language
}

const Current = createContext<Look | null>(null)

export function LookProvider({ children }: { children: ReactNode }): ReactNode {
  const chosen = usePrefs()
  const system = useColorScheme()
  const mode: Mode = (chosen.theme === 'system' ? system : chosen.theme) === 'light' ? 'light' : 'dark'
  const languages = useLocales().map((l) => l.languageCode)
  const language = chosen.language === 'system' ? languageOf(languages) : chosen.language
  const look = useMemo(() => ({ c: colours[mode], mode, t: sayIn(language), language }), [mode, language])
  return <Current value={look}>{children}</Current>
}

/** What is always dark: a terminal. */
export function Dark({ children }: { children: ReactNode }): ReactNode {
  const look = useLook()
  const dark = useMemo(() => ({ ...look, mode: 'dark' as const, c: colours.dark }), [look])
  return <Current value={dark}>{children}</Current>
}

export function useLook(): Look {
  const look = use(Current)
  if (!look) throw new Error('no LookProvider above this')
  return look
}
