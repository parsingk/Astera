// The conversations of the example computer.
import type { Agent, Happened, Next } from './work'
import type { ExampleKey } from './says'

/** A person's own words are shown as they were written, in whatever language. */
export type Said = ExampleKey | { own: string }
type Piece = { say: Said } | { tool: string; target: string; /** Null while it runs. */ ok: boolean | null; files?: string[] }
export interface Turn {
  id: string
  role: 'user' | 'assistant'
  at: number
  parts: Piece[]
}
export interface Talk {
  id: string
  title: Said
  project: string
  agent: Agent
  model: string
  effort: string | null
  state: 'working' | 'waiting'
  turns: Turn[]
  /** It was ended by the person. */
  ended?: true
  /** What it ran as it was stopped. */
  cut?: string
  card?: { id: string; at: number; tool: string; command: string; why: ExampleKey }
  did?: Happened
  next?: Next
}

const MODELS = {
  claude: [
    { id: 'opus', name: 'Opus 5.6', default: true, efforts: ['low', 'medium', 'high'] },
    { id: 'sonnet', name: 'Sonnet 5.6', efforts: ['low', 'medium', 'high'] },
    { id: 'haiku', name: 'Haiku 5.5' }
  ],
  codex: [
    { id: 'large', name: 'Codex', default: true, efforts: ['low', 'medium', 'high'] },
    { id: 'small', name: 'Codex mini', efforts: ['low', 'medium', 'high'] }
  ]
}
export const modelsOf = (agent: Agent): (typeof MODELS)[Agent] => MODELS[agent]

const MIN = 60_000
export function talksAt(now: number): Talk[] {
  const ago = (min: number): number => now - min * MIN
  const turn = (id: string, role: Turn['role'], min: number, ...parts: Piece[]): Turn => ({ id, role, at: ago(min), parts })
  const read = (target: string): Piece => ({ tool: 'Read', target, ok: true })
  const edit = (target: string): Piece => ({ tool: 'Edit', target, ok: true, files: [target] })
  return [
    {
      id: 's_cancel', title: 'run.second', project: 'p_shop', agent: 'claude', model: 'opus', effort: 'high', state: 'working',
      turns: [
        turn('c1', 'user', 12, { say: 'cancel.me' }),
        turn('c2', 'assistant', 11, { say: 'cancel.plan' }, read('src/orders/cancel.ts'), read('src/orders/types.ts'), read('test/cancel.test.ts'), edit('src/orders/cancel.ts'), edit('src/orders/routes.ts'), { say: 'cancel.now' }, { tool: 'Bash', target: 'npm test', ok: null })
      ]
    },
    {
      id: 's_logs', title: 'logs.title', project: 'p_shop', agent: 'codex', model: 'large', effort: 'medium', state: 'waiting',
      turns: [turn('l1', 'user', 6, { say: 'logs.me' }), turn('l2', 'assistant', 4, read('scripts/export-logs.ts'), { say: 'logs.ai' })],
      card: { id: 'r_logs', at: ago(3), tool: 'Bash', command: 'npm run logs:export -- --days 7', why: 'logs.why' }
    },
    {
      id: 's_deploy', title: 'deploy.title', project: 'p_shop', agent: 'claude', model: 'sonnet', effort: null, state: 'waiting',
      turns: [turn('d1', 'user', 52, { say: 'deploy.me' }), turn('d2', 'assistant', 50, read('docs/deploy.md'), read('package.json'), { say: 'deploy.ai' })]
    }
  ]
}
