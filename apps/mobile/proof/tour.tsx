// Goes through the app's own screens with a made-up computer (stage/), for a picture of each: dark, light, in large text, and in
// every other language of its.
import { router, type Href } from 'expo-router'
import { App } from 'expo-router/build/qualified-entry'
import { useEffect, type ReactNode } from 'react'
import { filesRead, taskResult } from '../../../packages/mobile-client/src'
import Link from '../modules/astera-link'
import { client, lock, lookAround, pairing, prefs } from '../src/client'
import { EXAMPLE } from '../src/example'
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
  const picture = async (name: string): Promise<void> => {
    await pause(STILL_MS)
    n++
    await done({ do: 'shot', name })
  }
  const shot = (name: string): Promise<void> => picture(`${String(n + 1).padStart(2, '0')}-${name}`)
  const open = async (to: Href, name: string): Promise<void> => {
    router.push(to)
    await shot(name)
    router.back()
    await pause(500)
  }

  /** The example in the app, as the stores show it (docs/mobile-release.md): in each language, without any computer. */
  const stores = async (): Promise<void> => {
    if (!(await lookAround())) throw new Error('the example did not open')
    const computer = EXAMPLE
    for (const language of ['ko', 'en', 'ja', 'es'] as const) {
      prefs.set({ language })
      const its = (): string | undefined => client.computers()[0]?.sessions.value?.map((s) => s.title).join()
      const before = its()
      await until('the example in another language', () => client.computers()[0]?.state.at === 'live' && its() && (language === 'ko' || its() !== before))
      // A list that has just come shows for a moment how long it is, at its side
      const store = (name: string): Promise<void> => pause(1500).then(() => picture(`store-${language}-${name}`))
      const at = async (to: Href, name: string): Promise<void> => {
        router.push(to)
        await store(name)
        router.back()
        await pause(500)
      }
      router.navigate('/jobs')
      await store('1-jobs')
      await at({ pathname: '/talk/[computer]/[id]', params: { computer, id: 's_logs' } }, '2-permission')
      await at({ pathname: '/talk/[computer]/[id]', params: { computer, id: 's_deploy' } }, '3-talk')
      await at({ pathname: '/task/[computer]/[id]', params: { computer, id: 'task_film_1' } }, '4-result')
      await at({ pathname: '/diff/[computer]/[id]', params: { computer, id: 'task_failed_1' } }, '5-diff')
      router.navigate('/activity')
      await store('6-activity')
      router.navigate('/settings')
      await store('7-settings')
    }
    prefs.set({ language: 'system' })
    toJobs()
  }

  try {
    let looks = await done({ do: 'look', dark: true, large: false })
    await shot('welcome')
    // Light, where a text on a small picture reads best
    if (looks) await done({ do: 'look', dark: false, large: false })
    await stores()
    if (looks) await done({ do: 'look', dark: true, large: false })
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
    // The example goes with the first real one
    await until('the example to be gone', () => client.computers().length === 1 && client.computers()[0].runtimeId !== EXAMPLE)
    await until('its lists', () => client.computers()[0]?.jobs.value && client.computers()[0].sessions.value)
    await pause(STILL_MS)
    if (router.canGoBack()) throw new Error('the way back from the lists leads into the pairing')
    const { runtimeId: computer, jobs } = client.computers()[0]
    const job = jobs.value![0].id
    const taskOf = (title: string): string => jobs.value!.find((j) => j.title === title)!.id.replace('job', 'task') + '_0'
    const result = (title: string, name: string): Promise<void> => open({ pathname: '/task/[computer]/[id]', params: { computer, id: taskOf(title) } }, name)
    const diff = async (title: string, path: string, name: string): Promise<void> => {
      const id = taskOf(title)
      const its = await client.computers()[0].read('tasks-result', { id }, taskResult)
      if ('problem' in its) throw new Error(`${title}: ${its.problem.say}`)
      const all = await client.computers()[0].read('runs-changed-files', { id: its.value.runId, taskId: id }, filesRead)
      if ('problem' in all) throw new Error(`the files of ${title}: ${all.problem.say}`)
      await open({ pathname: '/diff/[computer]/[id]', params: { computer, id, file: all.value.files.find((f) => f.path === path)!.id } }, name)
    }

    const screens = async (of: string): Promise<void> => {
      router.navigate('/jobs')
      await shot(`${of}-jobs`)
      await open({ pathname: '/job/[computer]/[id]', params: { computer, id: job } }, `${of}-job`)
      router.navigate('/sessions')
      await shot(`${of}-sessions`)
      for (const id of ['s_shapes', 's_deploy', 's_db']) await open({ pathname: '/talk/[computer]/[id]', params: { computer, id } }, `${of}-talk-${id.slice(2)}`)
      await result('주문 API 정리', `${of}-result`)
      await result('이미지 용량 줄이기', `${of}-result-tests`)
      await result('로그인 오류 수정', `${of}-result-changed`)
      await diff('주문 API 정리', 'src/errors.ts', `${of}-diff`)
      await open({ pathname: '/findings/[computer]/[id]', params: { computer, id: taskOf('쿠폰 중복 사용 막기') } }, `${of}-findings`)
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
    for (const [title, name] of [['배송 상태 타입 정리', 'check'], ['쿠폰 중복 사용 막기', 'review'], ['장바구니 저장 시점', 'merged'], ['도움말 문구', 'nothing'], ['예전에 끝난 작업', 'unrecorded'], ['지워진 가지의 작업', 'unread'], ['원격에서 고치는 작업', 'away'], ['글을 그대로 보이는지', 'plain']]) await result(title, `result-${name}`)
    await open({ pathname: '/output/[computer]/[id]', params: { computer, id: taskOf('배송 상태 타입 정리'), check: 'c_types', name: '타입 검사', title: '타입 하나로 모으기' } }, 'output')
    await open({ pathname: '/findings/[computer]/[id]', params: { computer, id: taskOf('글을 그대로 보이는지') } }, 'findings-plain')
    for (const [path, name] of [['assets/cover.png', 'binary'], ['src/i18n/messages.json', 'long'], ['src/new-name.ts', 'renamed']]) await diff('상품 소개 영상 표지', path, `diff-${name}`)
    await diff('글을 그대로 보이는지', 'src/page.html', 'diff-plain')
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
