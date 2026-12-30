// Goes through the app's own screens with a made-up computer (stage/), for a picture of each: dark, light, in large text, and in
// every other language of its.
import { router, type Href } from 'expo-router'
import { App } from 'expo-router/build/qualified-entry'
import { useEffect, type ReactNode } from 'react'
import Link from '../modules/astera-link'
import { client, lock, pairing, prefs } from '../src/client'
import { createPlatform } from '../src/platform'
import { toJobs } from '../src/ui/Down'
import type { Start } from './cases'

/** For what slides in to stand still, and for a list to be read. */
const STILL_MS = 1500
const LONGEST_MS = 20_000
/** Goes on under a question of the system's, where `setTimeout` stands still. */
const pause = (ms: number): Promise<void> => Link.wait(ms)

async function tour(at: Start): Promise<void> {
  const wire = await createPlatform().connect({ address: '127.0.0.1', port: at.port, pin: at.pin })
  const answers: string[] = []
  let look = (): void => {}
  wire.onLine((l) => (answers.push(l), look()))
  wire.send(JSON.stringify({ want: 'desk' }))
  const tell = (does: object): void => wire.send(JSON.stringify(does))
  const done = async (does: object): Promise<any> => {
    tell(does)
    if (answers.length === 0) await new Promise<void>((r) => (look = r))
    return JSON.parse(answers.shift()!)
  }
  const until = async (what: string, is: () => unknown): Promise<void> => {
    for (const end = Date.now() + LONGEST_MS; !is(); await pause(50)) if (Date.now() > end) throw new Error(`waited for ${what}`)
  }
  let n = 0
  const shot = async (name: string): Promise<void> => {
    await pause(STILL_MS)
    await done({ do: 'shot', name: `${String(++n).padStart(2, '0')}-${name}` })
  }
  const open = async (to: Href, name: string): Promise<void> => {
    router.push(to)
    await shot(name)
    router.back()
    await pause(500)
  }

  try {
    let looks = await done({ do: 'look', dark: true, large: false })
    await shot('welcome')
    await open('/manual', 'manual')
    const { text } = await done({ do: 'pair' })
    // The same code, but for a port where nobody is
    pairing.start(text.replace(/:\d+:/, ':1:'))
    router.push('/pairing')
    await until('its failure', () => pairing.step()?.at === 'failed')
    await shot('not-found')
    router.back()
    await pause(500)
    // From over the screen a person comes by
    router.push('/manual')
    if (!pairing.start(text)) throw new Error('the code was not taken')
    router.push('/pairing')
    await until('the digits', () => pairing.step()?.at === 'confirm')
    await shot('confirm')
    const step = pairing.step()
    if (step?.at === 'confirm') tell({ do: 'confirm', digits: step.digits, allow: 'reply,approve,control,start' })
    await until('the pairing', () => pairing.step()?.at === 'paired')
    await shot('connected')
    toJobs()
    await until('its lists', () => client.computers()[0]?.jobs.value && client.computers()[0].sessions.value)
    await pause(STILL_MS)
    if (router.canGoBack()) throw new Error('the way back from the lists leads into the pairing')
    const { runtimeId: computer, jobs } = client.computers()[0]
    const job = jobs.value![0].id

    const screens = async (of: string): Promise<void> => {
      router.navigate('/jobs')
      await shot(`${of}-jobs`)
      await open({ pathname: '/job/[computer]/[id]', params: { computer, id: job } }, `${of}-job`)
      router.navigate('/sessions')
      await shot(`${of}-sessions`)
      for (const id of ['s_shapes', 's_deploy', 's_db']) await open({ pathname: '/talk/[computer]/[id]', params: { computer, id } }, `${of}-talk-${id.slice(2)}`)
      await open('/search', `${of}-search`)
      router.navigate('/settings')
      await shot(`${of}-settings`)
      await open('/computers', `${of}-computers`)
      await open({ pathname: '/access', params: { computer } }, `${of}-access`)
      await open({ pathname: '/diagnose', params: { computer } }, `${of}-diagnose`)
    }
    const paused = jobs.value!.find((j) => j.outcome === 'paused')!.id
    await open({ pathname: '/job/[computer]/[id]', params: { computer, id: paused } }, 'paused')
    if (await done({ do: 'secure', on: true })) {
      // As if it had been away for long
      lock.start()
      tell({ do: 'giveUp' })
      await pause(4000)
      await shot('locked')
      const opened = lock.prove(() => Link.unlock('Astera', 'x'))
      tell({ do: 'enter' })
      if (!(await opened) || lock.is() !== 'open') throw new Error('the PIN did not open the app')
      await done({ do: 'secure', on: false })
    }
    await screens(looks ? 'dark' : 'as-it-is')
    if (looks) {
      looks = await done({ do: 'look', dark: false, large: false })
      await screens('light')
      await done({ do: 'look', dark: false, large: true })
      await screens('large')
      await done({ do: 'look', dark: true, large: false })
    }
    for (const language of ['en', 'ja', 'es'] as const) {
      prefs.set({ language })
      await screens(language)
    }
    prefs.set({ language: 'system' })
    tell({ do: 'away' })
    await until('the computer to be gone', () => client.computers()[0].state.at === 'waiting')
    router.navigate('/jobs')
    await shot('away-jobs')
    await open({ pathname: '/diagnose', params: { computer } }, 'away-diagnose')
    // Last, for the system asks for the camera over it
    router.push('/scan')
    await shot('scan')
    tell({ do: 'say', text: `OK ${n} pictures of its screens` })
  } catch (e) {
    tell({ do: 'say', text: `FAILED the walk through its screens, after ${n} pictures: ${String(e)}` })
  }
  tell({ do: 'end' })
}

export function Tour(at: Start): ReactNode {
  // Once: this is the whole of what this start of the app is for
  useEffect(() => void tour(at), [])
  return <App />
}
