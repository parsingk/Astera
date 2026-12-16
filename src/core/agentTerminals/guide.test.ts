import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { guidePathsOf } from './guide'

describe('guidePathsOf', () => {
  it('names the guide folders under the agent terminals root', () => {
    const p = guidePathsOf(path.join('P', 'agent-terminals'))
    expect(p.agyDir).toBe(path.join('P', 'agent-terminals', 'guide'))
    expect(p.agySkill).toBe(path.join('P', 'agent-terminals', 'guide', '.agents', 'skills', 'astera-orchestration', 'SKILL.md'))
    expect(p.opencodeSkill).toBe(path.join('P', 'agent-terminals', 'opencode', 'skills', 'astera-orchestration', 'SKILL.md'))
  })
})
