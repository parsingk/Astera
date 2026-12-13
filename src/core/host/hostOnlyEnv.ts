// Pure (no node: import), so registrationEnv, which the renderer reads, can share the list. host/spawn.ts re-exports it.
/** What the Host's own start adds to its environment — the runtime switch and the Host's own
 *  settings. None of it may reach an agent the Host spawns: ELECTRON_RUN_AS_NODE turns any Electron
 *  binary the agent runs into plain Node (design D4, §2.2). Case-insensitive because a Windows
 *  environment block is. Written by prefix so an ASTERA_HOST_ variable added later is covered too. */
export const HOST_ONLY_ENV: RegExp = /^(ELECTRON_RUN_AS_NODE$|ASTERA_HOST_)/i
