import { describe, it, expect } from 'vitest'
import { GIT_LANE_COLORS, laneColor } from './laneColors'
import { THEMES } from '../theme/themes'
import { contrastRatio } from '../theme/contrast'

describe('lane colours', () => {
  it("every lane colour reads on every theme's panel", () => {
    const low: string[] = []
    for (const theme of THEMES) {
      for (const c of [...GIT_LANE_COLORS, theme.colors.accent]) {
        const ratio = contrastRatio(c, theme.colors.panel)
        if (ratio < 3) low.push(`${theme.id} ${c} ${ratio.toFixed(2)}`)
      }
    }
    expect(low).toEqual([])
  })

  it('lane 0 is the accent and the rest cycle through seven colours', () => {
    expect(GIT_LANE_COLORS).toHaveLength(7)
    expect(laneColor(0)).toBe('var(--accent)')
    expect(laneColor(1)).toBe(GIT_LANE_COLORS[0])
    expect(laneColor(7)).toBe(GIT_LANE_COLORS[6])
    expect(laneColor(8)).toBe(GIT_LANE_COLORS[0])
  })
})
