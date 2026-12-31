// The Jobs of the example computer, and what their work came to.
import type { ExampleKey } from './says'

export type Agent = 'claude' | 'codex'
export type Say = (key: ExampleKey) => string
export interface Check {
  id: string
  name: ExampleKey
  tests: { passed: number; failed: number; skipped: number } | null
  /** What it found, where it failed. */
  failures: { name: ExampleKey; file: string; line: number; detail: string }[]
  output?: string
}
export interface File {
  path: string
  status: 'added' | 'modified'
  patch(say: Say): string
}
export interface Task {
  id: string
  title: ExampleKey
  status: 'pending' | 'dispatched' | 'blocked' | 'completed' | 'failed'
  agent?: Agent
  /** The conversation it is worked on in. */
  session?: string
  from?: number
  to?: number
  revision: number
  /** Its checks run again, since then. */
  recheck?: number
  checks?: Check[]
  files?: File[]
  report?: ExampleKey
  reviewer?: Agent
  /** It made the picture and the film. */
  made?: true
}
/** What is to come of it, and after how long. */
export interface Next {
  ms: number
  then(): void
  stop(): void
}
/** The newest that happened to a Job or a conversation. */
export interface Happened {
  id: string
  at: number
  what: 'asks' | 'done' | 'failed' | 'replied'
  stands: 'open' | 'answered' | 'over'
}
export interface Job {
  id: string
  run: string
  title: ExampleKey
  about?: ExampleKey
  project: string
  from: number
  to?: number
  paused?: number
  tasks: Task[]
  question?: { id: string; task: string; text: ExampleKey; options: ExampleKey[]; at: number; answer?: string }
  did?: Happened
  next?: Next
}

export const PROJECTS = [{ id: 'p_shop', name: 'shop-api' }, { id: 'p_video', name: 'promo-video' }]

const MIN = 60_000
const HOUR = 60 * MIN

const types: Check = { id: 'c_types', name: 'check.types', tests: null, failures: [] }
const tests = (passed: number): Check => ({ id: 'c_test', name: 'check.test', tests: { passed, failed: 0, skipped: 0 }, failures: [] })
/** The same check with nothing wrong any more. */
export const passes = (c: Check): Check => ({ id: c.id, name: c.name, tests: c.tests && { passed: c.tests.passed + c.tests.failed, failed: 0, skipped: 0 }, failures: [] })
export const isPassed = (c: Check): boolean => c.failures.length === 0

const text = (...lines: string[]): string => `${lines.join('\n')}\n`
const added = (path: string, index: string, ...lines: string[]): File => ({
  path, status: 'added',
  patch: () => text(`diff --git a/${path} b/${path}`, 'new file mode 100644', `index 0000000..${index}`, '--- /dev/null', `+++ b/${path}`, `@@ -0,0 +1,${lines.length} @@`, ...lines.map((l) => `+${l}`))
})
const OPTIONS: File[] = [
  added('src/product/Options.tsx', '4be19d3', "import { Choice } from './Choice'", '', 'export function Options({ options, picked, onPick }: Props) {', '  return options.map((o) => (', '    <Choice key={o.id} option={o} on={o.id === picked} onPress={() => onPick(o.id)} />', '  ))', '}')
]
const ORDERS: File[] = [added('docs/orders.md', '9c02f6e', '# Orders', '', 'placed -> paid -> shipped -> delivered', '', '- `src/orders/routes.ts`: the API', '- `src/orders/cancel.ts`: cancelling an order')]
const IMAGES: File[] = [
  {
    path: 'src/image.ts', status: 'modified',
    patch: () => text(
      'diff --git a/src/image.ts b/src/image.ts', 'index 5c1f0a2..e93b7d4 100644', '--- a/src/image.ts', '+++ b/src/image.ts', '@@ -1,7 +1,12 @@',
      " import sharp from 'sharp'", ' ', ' const WIDTH = 1600', ' ',
      '-export async function convert(file: string) {', '-  return sharp(file).resize({ width: WIDTH }).jpeg().toBuffer()',
      '+export async function convert(file: string): Promise<Buffer> {', '+  const image = sharp(file)', '+  const { width = WIDTH } = await image.metadata()', '+  return image', '+    .resize({ width: Math.min(width, WIDTH) })', '+    .webp({ quality: 82 })', '+    .toBuffer()',
      ' }'
    )
  },
  {
    path: 'test/image.test.ts', status: 'added',
    patch: (say) => text(
      'diff --git a/test/image.test.ts b/test/image.test.ts', 'new file mode 100644', 'index 0000000..7ab21c9', '--- /dev/null', '+++ b/test/image.test.ts', '@@ -0,0 +1,10 @@',
      "+import { convert } from '../src/image'", "+import { sizeOf, typeOf } from './files'", '+',
      `+it('${say('failed.one')}', async () => {`, "+  expect(typeOf(await convert('logo.png'))).toBe('image/png')", '+})', '+',
      `+it('${say('failed.two')}', async () => {`, "+  expect(sizeOf(await convert('icon.webp'))).toBe(12044)", '+})'
    )
  }
]
const VIDEO: File[] = [
  {
    path: 'src/scenes.tsx', status: 'modified',
    patch: () => text(
      'diff --git a/src/scenes.tsx b/src/scenes.tsx', 'index 1d0c4e7..90ab3f1 100644', '--- a/src/scenes.tsx', '+++ b/src/scenes.tsx', '@@ -1,3 +1,8 @@',
      ' export function Cup() {', '   return <Layer src="cup" steam />', ' }', '+', '+export function Sunrise({ from, to }: Span) {', '+  const height = useRise(from, to)', '+  return <Layer src="sun" y={height} glow />', '+}'
    )
  },
  {
    path: 'src/video.tsx', status: 'modified',
    patch: () => text(
      'diff --git a/src/video.tsx b/src/video.tsx', 'index 77e2b19..c4d8e60 100644', '--- a/src/video.tsx', '+++ b/src/video.tsx', '@@ -1,12 +1,13 @@',
      " import { Sequence } from './timeline'", "-import { Cup } from './scenes'", "+import { Cup, Sunrise } from './scenes'", ' ', '-const seconds = 3', '+const seconds = 5', ' ',
      ' export function Video() {', '   return (', '     <Sequence seconds={seconds}>', '+      <Sunrise from={0} to={seconds} />', '       <Cup />', '     </Sequence>', '   )', ' }'
    )
  }
]

export function jobsAt(now: number): Job[] {
  const ago = (ms: number): number => now - ms
  return [
    {
      id: 'job_ask', run: 'run_ask', title: 'ask.title', about: 'ask.about', project: 'p_shop', from: ago(35 * MIN),
      tasks: [{ id: 'task_ask_1', title: 'ask.task', status: 'blocked', agent: 'claude', from: ago(35 * MIN), revision: 1, report: 'ask.report', files: OPTIONS, checks: [tests(12), types] }],
      question: { id: 'q_sheet', task: 'task_ask_1', text: 'ask.question', options: ['ask.sheet', 'ask.inline', 'ask.both'], at: ago(18 * MIN) },
      did: { id: 'ev_ask', at: ago(18 * MIN), what: 'asks', stands: 'open' }
    },
    {
      id: 'job_may', run: 'run_may', title: 'logs.title', project: 'p_shop', from: ago(6 * MIN),
      tasks: [{ id: 'task_may_1', title: 'logs.task', status: 'dispatched', agent: 'codex', session: 's_logs', from: ago(6 * MIN), revision: 1 }],
      did: { id: 'ev_may', at: ago(3 * MIN), what: 'asks', stands: 'open' }
    },
    {
      id: 'job_run', run: 'run_run', title: 'run.title', about: 'run.about', project: 'p_shop', from: ago(26 * MIN),
      tasks: [
        { id: 'task_run_1', title: 'run.first', status: 'completed', agent: 'claude', from: ago(26 * MIN), to: ago(14 * MIN), revision: 1, report: 'run.report', files: ORDERS },
        { id: 'task_run_2', title: 'run.second', status: 'dispatched', agent: 'claude', session: 's_cancel', from: ago(12 * MIN), revision: 1 },
        { id: 'task_run_3', title: 'run.third', status: 'pending', revision: 1 }
      ]
    },
    {
      id: 'job_failed', run: 'run_failed', title: 'failed.title', project: 'p_shop', from: ago(140 * MIN), to: ago(110 * MIN),
      tasks: [
        {
          id: 'task_failed_1', title: 'failed.task', status: 'failed', agent: 'codex', from: ago(140 * MIN), to: ago(110 * MIN), revision: 1, report: 'failed.report', files: IMAGES,
          checks: [
            {
              id: 'c_test', name: 'check.test', tests: { passed: 7, failed: 2, skipped: 0 },
              failures: [
                { name: 'failed.one', file: 'test/image.test.ts', line: 5, detail: "AssertionError: expected 'image/webp'\nto be 'image/png'" },
                { name: 'failed.two', file: 'test/image.test.ts', line: 9, detail: 'AssertionError: expected 18220 to be 12044' }
              ],
              output: text('> shop-api@3.2.0 test', '> vitest run', '', ' FAIL  test/image.test.ts:5', "  AssertionError: expected 'image/webp' to be 'image/png'", '', ' FAIL  test/image.test.ts:9', '  AssertionError: expected 18220 to be 12044', '', ' Tests  2 failed, 7 passed (9)')
            },
            types
          ]
        }
      ],
      did: { id: 'ev_failed', at: ago(110 * MIN), what: 'failed', stands: 'open' }
    },
    {
      id: 'job_film', run: 'run_film', title: 'film.title', project: 'p_video', from: ago(4 * HOUR), to: ago(215 * MIN),
      tasks: [{ id: 'task_film_1', title: 'film.task', status: 'completed', agent: 'claude', reviewer: 'codex', from: ago(4 * HOUR), to: ago(215 * MIN), revision: 1, report: 'film.report', files: VIDEO, made: true, checks: [tests(5), types] }],
      did: { id: 'ev_film', at: ago(215 * MIN), what: 'done', stands: 'open' }
    }
  ]
}
