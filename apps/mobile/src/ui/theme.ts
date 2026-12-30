// The colours of the app, dark and light, as the approved mockups have them.
export interface Palette {
  /** Behind everything. */
  ground: string
  card: string
  /** On a card: an icon's square, a second button. */
  fill: string
  sheet: string
  /** Over what a sheet stands before. */
  scrim: string
  line: string
  /** A Task that did not begin, in the bars of a Job. */
  wait: string
  /** A switch that is off. */
  off: string
  /** Titles and names. */
  strong: string
  text: string
  dim: string
  accent: string
  onAccent: string
  accentSoft: string
  good: string
  goodSoft: string
  warn: string
  warnSoft: string
  warnLine: string
  bad: string
  badSoft: string
  /** Claude's own; every other agent's mark is `strong`. */
  claude: string
}

export type Mode = 'dark' | 'light'

/** Behind a terminal, in the light too. */
export const TERMINAL = '#0f0f12'

export const colours: Readonly<Record<Mode, Palette>> = {
  dark: {
    ground: '#17171a', card: '#202025', fill: '#2b2b32', sheet: '#222228', scrim: 'rgba(8,8,10,0.64)', line: '#2f2f37', wait: '#44444f', off: '#55555f',
    strong: '#f3f3f6', text: '#d3d3da', dim: '#9c9ca8',
    accent: '#37b0c4', onAccent: '#0b2429', accentSoft: '#17343a',
    good: '#79c98f', goodSoft: '#19301f',
    warn: '#ecc65f', warnSoft: '#2c2517', warnLine: '#55451f',
    bad: '#f28b82', badSoft: '#3a2120',
    claude: '#d97757'
  },
  light: {
    ground: '#f3f3f6', card: '#ffffff', fill: '#ececf1', sheet: '#ffffff', scrim: 'rgba(20,20,28,0.38)', line: '#e2e2e8', wait: '#d2d2da', off: '#c4c4cd',
    strong: '#17171a', text: '#34343c', dim: '#62626e',
    accent: '#0d788c', onAccent: '#ffffff', accentSoft: '#e4f5f7',
    good: '#1c7439', goodSoft: '#e0f3e6',
    warn: '#855700', warnSoft: '#fff6df', warnLine: '#ecd18a',
    bad: '#b93228', badSoft: '#fde8e6',
    claude: '#c25f3c'
  }
}
