// The app's native half, held to what the client counts on, on a real phone (Mobile M3a design §3). `node proof/drive.mjs`
// is the computer's side: it starts this app and is told every line shown here.
import { registerRootComponent } from 'expo'
import { useEffect, useState } from 'react'
import { Linking, ScrollView, Text } from 'react-native'
import { prove } from './cases'

function Proof() {
  const [lines, setLines] = useState<string[]>([])
  useEffect(() => {
    const show = (l: string): void => setLines((ls) => [...ls, l])
    void Linking.getInitialURL().then((url) => {
      const [, port, pin, part] = /^astera:\/\/proof\/(\d+)\/([\w-]+)\/(first|again)$/.exec(url ?? '') ?? []
      return port && pin ? prove({ port: Number(port), pin }, part === 'again', show).catch((e: unknown) => show(`It did not start: ${String(e)}`)) : show('Start it with: node proof/drive.mjs')
    })
  }, [])
  return (
    <ScrollView style={{ flex: 1, backgroundColor: '#fff' }} contentContainerStyle={{ padding: 24, paddingTop: 64 }}>
      {lines.map((l, i) => <Text key={i}>{l}</Text>)}
    </ScrollView>
  )
}

registerRootComponent(Proof)
