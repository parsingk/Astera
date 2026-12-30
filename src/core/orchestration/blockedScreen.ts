// Which waiting screen a session shows (headless runtime design §4): Claude's consent for skipping permissions, a folder
// trust question, a sign-in, Claude's permission question or a Codex approval. Read from the screen the Host's live
// terminal holds now, not from the output stream: a dialog that repaints, or whose highlight moves, is the same screen,
// and one the person answered is gone from it. Pure: the Host reads the screen and keeps the marks (host/blockedSessions.ts).
//
// A screen is one only with all of its parts: its own title words, then below them its menu, the cursor on a row that
// is one of its own choices with another of its choices a few rows away. The words alone are what a worker prints when
// it quotes Claude's docs or a test log, and a glyph before one answer is what an agent's input shows after a person
// typed "yes" to the agent's own question; a menu is what a person has to move through. The phrases were read from
// Claude Code 2.1.353 and codex-cli 0.172.0 (__fixtures__/blocked/SOURCES.md).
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
    // "Trust this folder?" in 2.1.353, "Trust this repository?" inside a git repository in 2.1.358 (with "and your home
    // folder" when it is both); older builds asked "Do you trust the files in this folder?" or opened with "Quick
    // safety check".
    { reason: 'folder-trust', title: /trustthis(?:folder|repository)(?:andyourhomefolder)?\?|doyoutrustthefilesinthisfolder|quicksafetycheck/i, choices: ['No, exit', 'Yes, I trust this folder', 'Yes, I trust this repository', 'Yes, proceed'] },
    { reason: 'permission-question', title: /doyouwantto/i, choices: ['Yes', 'No'] }
  ],
  codex: [
    { reason: 'sign-in', title: /signinwithchatgpttousecodex|choosehowyouwanttousecodex/i, choices: ['Sign in with ChatGPT', 'Sign in with Device Code', 'Sign in another way', 'Use an OpenAI API key', 'Provide your own API key'] },
    // "Trust this folder? Codex can read, edit, and run files here" in 0.172; older builds asked "Do you trust the
    // contents of this directory?".
    { reason: 'folder-trust', title: /continueonlyifyoutrustthesefiles|doyoutrustthecontentsofthisdirectory/i, choices: ['Trust and continue', 'Back to', 'Yes,', 'No,'] },
    { reason: 'approval', title: /wouldyouliketo(?:run|make|send)|doyouwanttoapprove/i, choices: ['Yes, just this once', 'Yes, proceed', 'Yes, and', 'No, and tell Codex', 'No, continue without'] },
    // Menus Codex opens by itself after a turn: one that ended with a plan, and one its policy stopped. Text typed into
    // them is lost, and Enter picks the first choice.
    { reason: 'approval', title: /implementthisplan\?/i, choices: ['Yes, implement this plan', 'Yes, clear context and implement', 'No, stay in Plan mode'] },
    { reason: 'approval', title: /turnondaybreakforyournextrequest\?/i, choices: ['Enable Daybreak', 'Not now'] },
    // As it starts, for a hook it was not told to trust
    { reason: 'approval', title: /hooksneedreview/i, choices: ['Review hooks', 'Trust all and continue', 'Continue without trusting'] }
  ]
}

/** A row as a menu draws it: the cursor (Claude ❯, Codex › U+203A, older dialogs a plain >) or none, Claude's ✔ on the
 *  current theme, a number, then the label. Older builds draw the dialog inside a side border. */
const MENU_ROW = /^\s*[│┃║]?\s*([❯›>])?\s*(?:✔\s*)?(?:\d+[.)]\s*)?(.*?)\s*[│┃║]?\s*$/

/** How far from the cursor row another of the screen's choices may sit: Codex puts a line of description under each. */
const MENU_REACH = 3

const squash = (text: string): string => text.replace(/\s+/g, '').toLowerCase()

/** Whether a row's label is that choice. A one-word label must end where a word does: `Yes` is not `yesterday`. */
function isChoice(label: string, choice: string): boolean {
  const c = squash(choice)
  if (!label.startsWith(c)) return false
  return /\s/.test(choice) || !/[\p{L}\p{N}]/u.test(label.charAt(c.length))
}

/** The waiting screen `screen` shows for a session of `provider`, or null when it shows none. */
export function blockedReasonOf(provider: ScreenProvider, screen: readonly string[]): BlockedReason | null {
  const rows = screen.map((row) => {
    const m = MENU_ROW.exec(row)
    return { cursor: m?.[1] !== undefined, label: squash(m?.[2] ?? '') }
  })
  // Where each row starts in the screen with every space removed, so a title found there has a row.
  const starts: number[] = []
  let squashed = ''
  for (const row of screen) {
    starts.push(squashed.length)
    squashed += squash(row)
  }
  const rowAt = (offset: number): number => {
    let r = 0
    while (r + 1 < starts.length && starts[r + 1] <= offset) r++
    return r
  }
  for (const s of SCREENS[provider]) {
    const title = s.title.exec(squashed)
    if (!title) continue
    const titleRow = rowAt(title.index)
    const isOwn = (label: string): boolean => s.choices.some((choice) => isChoice(label, choice))
    for (let r = titleRow + 1; r < rows.length; r++) {
      if (!rows[r].cursor || !isOwn(rows[r].label)) continue
      for (let o = Math.max(titleRow + 1, r - MENU_REACH); o <= Math.min(rows.length - 1, r + MENU_REACH); o++)
        if (o !== r && isOwn(rows[o].label)) return s.reason
    }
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
      return 'A session of this Run waits at a sign-in or first start screen: its account is not signed in on this machine, or its first start was never finished there. Run the agent once with that account and finish it, then astera runs stop and astera runs resume.'
    case 'permission-question':
      return 'A session of this Run waits for an answer to Claude’s permission question. Answer it on that session’s screen, or stop the Run with astera runs stop.'
    case 'approval':
      return 'A session of this Run waits for a Codex approval. Answer it on that session’s screen, or stop the Run with astera runs stop.'
  }
}
