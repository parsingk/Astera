// The commit graph's lane colours: lane colour 0 is the theme's accent, 1..7 these, one set for every theme
// (laneColors.test.ts checks each reads on every theme's panel). Node-free.

export const GIT_LANE_COLORS: readonly string[] = ['#a371f7', '#79c98f', '#d9a441', '#f778ba', '#56b6c2', '#e0823d', '#8f9aff']

export function laneColor(index: number): string {
  return index === 0 ? 'var(--accent)' : GIT_LANE_COLORS[(index - 1) % GIT_LANE_COLORS.length]
}
