// What is Copilot's alone about its accounts (Copilot design, 2026-12-16); its folder is a row of homeAgents.ts. The folder
// keeps who is signed in, its settings and its conversations; the token itself is in the operating system's store, under
// that user, where every folder shares it (measured, Copilot CLI 1.0.128). Node-free: the renderer reads it too.

/** Who is signed in; where the operating system has no store, their token too. */
export const COPILOT_SIGN_IN_FILE = 'config.json'

/** Variables that have Copilot approve by itself: whether a session asks is Astera's to say (and its `--acp` does not start
 *  at all with the second one set; measured, 1.0.128). */
export const COPILOT_APPROVES = ['COPILOT_ALLOW_ALL', 'COPILOT_ASSISTED_APPROVAL']
/** What Copilot takes a GitHub user from before the sign-in its folder keeps. */
export const COPILOT_TOKENS = ['COPILOT_GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN']
