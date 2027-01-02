// The app's native half, held to what the client counts on, on a real phone (Mobile M3a design §3), and a walk through its
// screens. `node proof/drive.mjs` is the computer's side: it starts this app and is told every line shown here.
import { registerRootComponent } from 'expo'
import { useEffect, useState, type ReactNode } from 'react'
import { Linking, Platform, ScrollView, Settings, Text } from 'react-native'
import Link from '../modules/astera-link'
import { NEXT, prove, type Start } from './cases'
import { beat } from './hold'

/** An iPhone is given it as an argument, for of an address it asks the person first. */
const told = async (): Promise<string | null> => (Platform.OS === 'ios' ? (Settings.get('proof') as string | null) : ((await Linking.getInitialURL())?.replace('astera://proof/', '') ?? null))
const startOf = async (): Promise<Start | null> => {
  const kept = await Link.read(NEXT)
  if (kept) return JSON.parse(kept) as Start
  const [, port, pin, over] = /^(\d+)\/([\w-]+)(?:\/hold\/([\d.]+))?$/.exec((await told()) ?? '') ?? []
  return port && pin ? { port: Number(port), pin, ...(over ? { part: 'hold', over } : { part: 'first' }) } : null
}

function Proof(): ReactNode {
  const [lines, setLines] = useState<string[]>([])
  const [tour, setTour] = useState<ReactNode>(null)
  const [film, setFilm] = useState<ReactNode>(null)
  useEffect(() => {
    const show = (l: string): void => setLines((ls) => [...ls, l])
    void startOf()
      .then((start) => {
        if (!start) return show('Start it with: node proof/drive.mjs')
        if (start.part === 'held') return show('Held.')
        if (start.part !== 'tour') return prove(start, show, setFilm)
        // The app itself, which starts as it is loaded
        const { Tour } = require('./tour') as typeof import('./tour')
        setTour(<Tour {...start} />)
      })
      .catch((e: unknown) => show(`It did not start: ${String(e)}`))
  }, [])
  return (
    tour ?? (
      <ScrollView style={{ flex: 1, backgroundColor: '#fff' }} contentContainerStyle={{ padding: 24, paddingTop: 64 }}>
        {film}
        {lines.map((l, i) => <Text key={i}>{l}</Text>)}
      </ScrollView>
    )
  )
}

// Where the phone started it, no screen is ever drawn
void startOf().then((start) => (start?.part === 'held' ? beat(start) : undefined))
registerRootComponent(Proof)
