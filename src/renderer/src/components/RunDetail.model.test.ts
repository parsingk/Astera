// A Run's timeline says the model each external attempt ran on (model profiles design 3.7): its `dispatch-started` line's
// summary is the event's `model` ('Ollama · gpt-oss:20b', timeline.ts), and nothing, as before, without one.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { jobModelProfileNameOf, startedSummary } from './RunDetail'
import type { JobEvent } from '../../../core/types'
import type { ModelProfile } from '../../../core/modelProfiles/types'

const source = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'RunDetail.tsx'), 'utf8')
const t = ((key: string) => key) as never
const started = (over: Partial<JobEvent> = {}): JobEvent => ({ at: '2026-12-13T00:00:00.000Z', kind: 'dispatch-started', sourceId: 'dsp_1', summary: 'OpenCode', ...over })

describe("Run detail: an attempt's model", () => {
  it("is the dispatch-started line's summary, and nothing without one (the agent's name is the chip already)", () => {
    expect(startedSummary(started({ model: 'Ollama · gpt-oss:20b' }), t)).toBe('Ollama · gpt-oss:20b')
    expect(startedSummary(started(), t)).toBe('')
  })

  it('is what the event list draws for a dispatch-started line', () => {
    const at = source.indexOf('const summary =')
    const expr = source.slice(at, source.indexOf('return (', at))
    expect(expr).toMatch(/e\.kind === 'dispatch-started'\s*\?\s*startedSummary\(e, t as Translate\)/)
  })
})

// The New Task form follows the Job's model profile by its name (NewTaskModal's jobModelProfileName)
describe("Run detail: the Job's model profile for the New Task form", () => {
  const profile = (id: string, name: string, status: 'active' | 'archived' = 'active'): ModelProfile => ({ id, name, status }) as unknown as ModelProfile
  it("is the profile's name, an archived one's too, its id when the list does not have it, and nothing without one", () => {
    const list = [profile('mp_a', 'GPT OSS'), profile('mp_b', 'Old', 'archived')]
    expect(jobModelProfileNameOf(list, 'mp_a')).toBe('GPT OSS')
    expect(jobModelProfileNameOf(list, 'mp_b')).toBe('Old')
    expect(jobModelProfileNameOf(list, 'mp_gone')).toBe('mp_gone')
    expect(jobModelProfileNameOf(list, undefined)).toBeUndefined()
  })

  it('is what the New Task form is given', () => {
    const at = source.indexOf('<NewTaskModal')
    const el = source.slice(at, source.indexOf('/>', at))
    expect(el).toMatch(/\{ jobModelProfileName \}/)
    expect(source).toMatch(/const jobModelProfileName = jobModelProfileNameOf\(useModelProfiles\(\)\.profiles, run\?\.modelProfileId\)/)
  })
})
