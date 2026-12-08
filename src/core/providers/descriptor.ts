import path from 'node:path'
import { comparablePath } from '../files/tree'
import os from 'node:os'
import { execFile } from 'node:child_process'
import type { DetectCandidate } from '../types'
import { buildClaudeCommand, buildCodexCommand, type CommandBuilder } from '../sessions/commands'
import { codexNoDaemonProbe } from '../sessions/codexNoDaemon'
import { warmWindowsExecutable } from '../sessions/windowsExecutable'
import { readAccountEmail, detectConfigDirs } from '../accounts/detect'
import { readCodexEmail, detectCodexConfigDirs } from '../accounts/detectCodex'
import { syncClaudeSettings, syncCodexSettings, type SyncOptions, type SyncResult } from '../accounts/settingsSync'
import { PROVIDER_META, providerOf, type Provider, type ProviderMeta } from './meta'
import type { HistoryStrategy } from '../history/strategies/types'
import { claudeHistoryStrategy } from '../history/strategies/claude'
import { codexHistoryStrategy } from '../history/strategies/codex'
import { keychainAccount, makeSecurityKeychainHas } from '../accounts/keychain'
import { claudeLoginProbe, fileMarkerProbe, type LoginProbe } from '../accounts/loginStatus'

/**
 * A descriptor that gathers the values and functions differing per provider into one place.
 *
 * Why it is split from meta.ts: this file references node:path and fs-dependent functions, so the renderer
 * cannot import it. What the renderer needs (the list, the display strings, the capability flags) is in
 * meta.ts.
 *
 * Why a factory rather than a constant: the command builders are made per platform
 * (buildClaudeCommand(platform)). As a global constant, tests could not pin win32/darwin.
 */

// Paths compare through comparablePath (core/files/tree.ts): case folded on win32 and darwin, exact on linux.

export interface ProviderDescriptor extends ProviderMeta {
  /** The executable used for spawn and logout */
  cliFile: string
  logoutArgs: string[]
  /** The name of the isolation environment variable */
  configDirEnv: string
  /** The name of the home default (ambient) config dir */
  ambientDirName: string
  /** Is this account logged in. The evidence differs per provider and platform — see accounts/loginStatus.ts */
  isLoggedIn: LoginProbe
  /** The accounts root directory name — the caller (core.ts) assembles the absolute path */
  accountsRootName: string
  buildCommand: CommandBuilder
  /** What `buildCommand` would otherwise look up synchronously, looked up first off the thread: a spawn's prepare awaits
   *  it (second pass M2-1, M2-2). Never rejects. */
  prepare?(): Promise<void>
  readEmail(configDir: string, homeDir: string): Promise<string | null>
  detect(opts: { homeDir: string; excludeDirs: string[] }): Promise<DetectCandidate[]>
  /** Copies this provider's settings from one of its accounts into another. The source is that provider's
   *  default account (accounts/defaultAccount.ts), not the home directory — the two are usually the same
   *  account but no longer the same concept.
   *
   *  The two providers behave differently and deliberately so: claude merges per key, codex replaces the
   *  whole config.toml (no TOML parser here). The confirmation wording splits on the same line. */
  syncSettings(srcConfigDir: string, targetConfigDir: string, homeDir: string, opts: SyncOptions): Promise<SyncResult>
  history: HistoryStrategy
}

/** Runs security(1) and returns only the exit code. stdout/stderr are discarded (only existence matters). */
function runSecurity(file: string, args: string[]): Promise<number> {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: 5_000, windowsHide: true }, (err) => {
      resolve(err ? ((err as NodeJS.ErrnoException & { code?: number }).code ?? 1) : 0)
    })
  })
}

export function makeDescriptors(
  platform: NodeJS.Platform,
  /** A seam for swapping in the keychain lookup in tests. Real wiring just uses the default. */
  homeDir: string = os.homedir(),
  keychainHas = makeSecurityKeychainHas(runSecurity),
  /** Whether codex takes `--no-daemon` (sessions/codexNoDaemon.ts). A seam for the same reason: the
   *  real one runs the codex on this machine's PATH. */
  codexNoDaemon: (() => boolean) & { warm?(): Promise<void> } = codexNoDaemonProbe(platform)
): Record<Provider, ProviderDescriptor> {
  const warmCli = async (name: string): Promise<void> => {
    if (platform === 'win32') await warmWindowsExecutable(name)
  }
  const claudeIsLoggedIn = claudeLoginProbe({
    platform,
    homeDir,
    account: keychainAccount({ USER: process.env.USER }, os.userInfo().username),
    keychainHas
  })
  return {
    claude: {
      ...PROVIDER_META.claude,
      cliFile: 'claude',
      logoutArgs: ['auth', 'logout'],
      configDirEnv: 'CLAUDE_CONFIG_DIR',
      ambientDirName: '.claude',
      isLoggedIn: claudeIsLoggedIn,
      accountsRootName: '.claude-accounts',
      buildCommand: buildClaudeCommand(platform),
      prepare: () => warmCli('claude'),
      readEmail: readAccountEmail,
      detect: (o) => detectConfigDirs({ ...o, isLoggedIn: claudeIsLoggedIn }),
      syncSettings: syncClaudeSettings,
      history: claudeHistoryStrategy
    },
    codex: {
      ...PROVIDER_META.codex,
      cliFile: 'codex',
      logoutArgs: ['logout'],
      configDirEnv: 'CODEX_HOME',
      ambientDirName: '.codex',
      isLoggedIn: fileMarkerProbe('auth.json', platform),
      accountsRootName: '.codex-accounts',
      buildCommand: buildCodexCommand(platform, undefined, codexNoDaemon),
      prepare: async () => {
        await warmCli('codex')
        await codexNoDaemon.warm?.()
      },
      // readCodexEmail takes only configDir — this just wraps it to fit the descriptor shape (the original function is unchanged)
      readEmail: (configDir) => readCodexEmail(configDir),
      detect: detectCodexConfigDirs,
      // homeDir is unused here — codex keeps everything inside configDir, with no home-root sidecar
      syncSettings: (srcConfigDir, targetConfigDir, _homeDir, opts) =>
        syncCodexSettings(srcConfigDir, targetConfigDir, opts),
      history: codexHistoryStrategy
    }
  }
}

export const descriptorOf = (
  table: Record<Provider, ProviderDescriptor>,
  a: { provider?: Provider }
): ProviderDescriptor => table[providerOf(a)]

/** Whether configDir is that provider's home default (ambient) directory.
 *  For an ambient dir the isolation environment variable is not injected — forcing it would make the CLI
 *  read a config with nothing in it and ask again for onboarding, login and folder trust. */
export function isAmbientDir(
  d: ProviderDescriptor,
  homeDir: string,
  configDir: string
): boolean {
  return comparablePath(configDir) === comparablePath(path.join(homeDir, d.ambientDirName))
}
