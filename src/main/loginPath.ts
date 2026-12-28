// The app's own PATH recovery at start (core/sessions/loginPath.ts holds the probe, which the Host's login PATH cache
// runs too): process.env.PATH patched once, so every spawn after it carries the login shell's PATH.
import { mergeWindowsPath } from '../core/sessions/windowsPath'
import { mergePath, probeShell, readLoginPath, runProbeShell } from '../core/sessions/loginPath'

/** Updates process.env.PATH from the login shell's PATH, or on win32 from the Path Windows keeps. */
export async function applyLoginPath(log: (m: string) => void): Promise<void> {
  const before = process.env.PATH
  const loginPath = await readLoginPath({
    platform: process.platform,
    shell: process.env.SHELL,
    run: runProbeShell
  })
  if (loginPath === null) {
    log('loginPath: probe failed, keeping the inherited PATH')
    return
  }
  const win = process.platform === 'win32'
  const merged = win ? mergeWindowsPath(before, loginPath) : mergePath(before, loginPath)
  if (merged && merged !== before) {
    process.env.PATH = merged
    log(
      win
        ? 'loginPath: PATH completed from the Path Windows keeps (this process was started with an older copy)'
        : `loginPath: PATH restored from ${probeShell(process.platform, process.env.SHELL)}`
    )
  }
}
