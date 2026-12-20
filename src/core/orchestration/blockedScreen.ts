// Which waiting screen a session shows (headless runtime design §4): Claude's consent for skipping permissions, a folder
// trust question, a sign-in, Claude's permission question or a Codex approval. Read from the screen the Host's live
// terminal holds now, not from the output stream: a dialog that repaints, or whose highlight moves, is the same screen,
// and one the person answered is gone from it. Pure: the Host reads the screen and keeps the marks (host/blockedSessions.ts).
//
// A screen is one only with both of its halves: its own title words anywhere on the screen, and the cursor on a row
// that is one of its own choices. The words alone are what a worker prints when it quotes Claude's docs or a test log;
// a cursor on a choice is what a person has to move. The phrases were read from Claude Code 2.1.353 and codex-cli
// 0.172.0 (__fixtures__/blocked/SOURCES.md).
import type { BlockedReason } from '../publicContract'

export type ScreenProvider = 'claude' | 'codex'

/** What the Host holds for one agent session whose screen waits on a person (host/blockedSessions.ts). */
export interface SessionBlock {
  reason: BlockedReason
  since: string
}

interface WaitingScreen {
  reason: BlockedReason
  /** Matched against the whole screen with every space removed: a TUI panel is drawn word by word with cursor moves
   *  between them, so its words can arrive joined (rolling/detect.ts `squash`). */
  title: RegExp
  /** The labels of its own choices, as a row begins after the cursor (and a number, and Claude's ✔ on the current
   *  theme). */
  choices: readonly string[]
}

const SCREENS: Record<ScreenProvider, readonly WaitingScreen[]> = {
  claude: [
    { reason: 'consent', title: /claudecoderunninginbypasspermissionsmode/i, choices: ['No, exit', 'Yes, I accept'] },
    // The first-run theme screen of an account folder nobody set up, then its login method.
    { reason: 'sign-in', title: /choosethetextstylethatlooksbestwithyourterminal/i, choices: ['Auto', 'Dark mode', 'Light mode'] },
    { reason: 'sign-in', title: /selectloginmethod|howdoyouwanttosignin/i, choices: ['Claude account with subscription', 'Anthropic Console account', '3rd-party platform'] },
    // "Trust this folder?" in 2.1.353; older builds asked "Do you trust the files in this folder?" or opened with "Quick
    // safety check".
    { reason: 'folder-trust', title: /trustthisfolder\?|doyoutrustthefilesinthisfolder|quicksafetycheck/i, choices: ['No, exit', 'Yes, I trust this folder', 'Yes, proceed'] },
    { reason: 'permission-question', title: /doyouwantto/i, choices: ['Yes', 'No, and tell Claude what to do differently'] }
  ],
  codex: [
    { reason: 'sign-in', title: /signinwithchatgpttousecodex|choosehowyouwanttousecodex/i, choices: ['Sign in with ChatGPT', 'Sign in with Device Code', 'Use an OpenAI API key', 'Provide your own API key'] },
    // "Trust this folder? Codex can read, edit, and run files here" in 0.172; older builds asked "Do you trust the
    // contents of this directory?".
    { reason: 'folder-trust', title: /continueonlyifyoutrustthesefiles|doyoutrustthecontentsofthisdirectory/i, choices: ['Trust and continue', 'Back to', 'Yes,', 'No,'] },
    { reason: 'approval', title: /wouldyouliketo(?:run|make|send)|doyouwanttoapprove/i, choices: ['Yes, just this once', 'Yes, proceed', 'Yes, and', 'No, and tell Codex', 'No, continue without'] }
  ]
}

/** A row the cursor sits on: Claude draws ❯, Codex › (U+203A), older dialogs a plain >. */
const CURSOR_ROW = /^\s*[❯›>]\s*(?:✔\s*)?(?:\d+[.)]\s*)?(.*)$/

/** The waiting screen `screen` shows for a session of `provider`, or null when it shows none. */
export function blockedReasonOf(provider: ScreenProvider, screen: readonly string[]): BlockedReason | null {
  const squashed = screen.join('').replace(/\s+/g, '')
  const chosen = screen.map((row) => CURSOR_ROW.exec(row)?.[1]?.replace(/\s+/g, '').toLowerCase()).filter((c): c is string => c !== undefined && c !== '')
  for (const s of SCREENS[provider]) {
    if (!s.title.test(squashed)) continue
    if (s.choices.some((label) => chosen.some((c) => c.startsWith(label.replace(/\s+/g, '').toLowerCase())))) return s.reason
  }
  return null
}

/** One plain sentence per reason, for `runs wait`, `runs get` and the person reading them: no path, no account folder,
 *  no command line. Astera answers none of these screens. */
export function blockedAdvice(reason: BlockedReason): string {
  switch (reason) {
    case 'consent':
      return "A session of this Run waits at Claude's consent for skipping permissions. Accepting it in another shell does not move this session: answer it on this session's screen, or turn skip off with astera settings set, then astera runs stop and astera runs resume."
    case 'folder-trust':
      return 'A session of this Run waits at a folder trust question. Answer it on that session’s screen, or stop the Run with astera runs stop.'
    case 'sign-in':
      return 'A session of this Run waits at a sign-in screen: its account is not signed in on this machine. Sign it in, then astera runs stop and astera runs resume.'
    case 'permission-question':
      return 'A session of this Run waits for an answer to Claude’s permission question. Answer it on that session’s screen, or stop the Run with astera runs stop.'
    case 'approval':
      return 'A session of this Run waits for a Codex approval. Answer it on that session’s screen, or stop the Run with astera runs stop.'
  }
}
