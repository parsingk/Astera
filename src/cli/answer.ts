// The one answer a command ends with, on stdout (remote logs and diagnosis, final review C2). Every command prints it and
// leaves at once with `process.exit`. On Linux and macOS a write to a pipe hands over what the pipe holds (64 KiB) and
// leaves the rest for later, and the exit throws that rest away: a long list piped into another program, or a diagnostic
// file asked for over SSH, arrived cut in the middle. Node does this one step on Windows by itself.

/** What Node keeps under a stream on a pipe; it has no public name for this. */
type WithHandle = { _handle?: { setBlocking?: (blocking: boolean) => unknown } | null }

/** Writes `text` whole before it returns, whatever stdout is. Only for the last words of a process: one that goes on would
 *  wait here for a reader that stopped reading. */
export function writeAnswer(text: string): void {
  if (process.platform !== 'win32') (process.stdout as unknown as WithHandle)._handle?.setBlocking?.(true)
  process.stdout.write(text)
}
