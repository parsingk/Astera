/** One command line for a shell: a file and its args joined with spaces, exactly as Node joins them under `shell: true`
 *  (Mac check 2026-12-08: Node 24 prints DEP0190 whenever args go beside `shell: true`, since it only joins them). Its
 *  callers pass fixed words and names looked up on PATH, never a path with spaces or text from outside. */
export const shellLine = (file: string, args: readonly string[]): string => [file, ...args].join(' ')
