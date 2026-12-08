/**
 * The pure data layer for a provider (which CLI it is).
 *
 * This file **imports no module at all** — node:path and node:fs included. That is because the renderer
 * (tsconfig.web) and main both use it. Values and function references that depend on fs or path live in
 * descriptor.ts (Node only).
 */

export type Provider = 'claude' | 'codex'

export const PROVIDERS = ['claude', 'codex'] as const satisfies readonly Provider[]

/** No provider = 'claude' — backward compatibility for existing accounts.json.
 *  This function is the only place in the whole app where an unknown value falls through to claude. */
export const providerOf = (a: { provider?: Provider }): Provider => a.provider ?? 'claude'

/** The type guard used to validate accounts.json (registry.isValidAccount).
 *  Because PROVIDERS is `as const` its type is readonly ['claude','codex'], so passing an unknown straight
 *  into includes is rejected by typecheck — it is widened to string once before comparing. */
export const isProvider = (v: unknown): v is Provider =>
  typeof v === 'string' && (PROVIDERS as readonly string[]).includes(v)

export interface ProviderMeta {
  id: Provider
  /** The badge title and the radio label */
  displayName: string
  /** Does it use the statusLine mechanism. The usage bar, the usage context and scheduler key learning all hang on this one fact */
  usesStatusLine: boolean
  /** Can busy/idle be decided reliably from the window-title OSC (BusyScanner, core/terminal/busy.ts)
   *  (measured on win32 and darwin).
   *
   *  The darwin measurement was done headlessly rather than through the packaged app: a script drove
   *  a real claude session over node-pty, replicating the production BusyScanner algorithm exactly and
   *  logging every busy/idle transition it produced. Over a 110s run it recorded exactly three
   *  transitions — a spinner frame while the turn was in progress (braille at the version measured), ✳
   *  once it went idle, and a stable idle state afterwards — with no spurious flipping in between. That
   *  matches the win32 behaviour documented below, so the flag stays a platform-independent `true` for
   *  claude.
   *
   *  claude=true: the title transitions cleanly between a spinner frame (working) and ✳ (idle) — the
   *  BusyScanner verdict can be used as it is. Which glyphs the spinner uses has changed across CLI
   *  versions (braille when this was first measured, ◐/◑ on 2.1.234) and is busy.ts's business, not this
   *  flag's: re-measured on 2.1.234, the transition pattern is still the clean three above, so the
   *  verdict stays trustworthy.
   *
   *  codex=false: a decorative spinner keeps streaming through the window title at 10 frames per second and
   *  does not stop even after the turn ends, and the child processes codex launches (npm, npm exec
   *  @playwright/mcp@latest, cmd.exe) overwrite the title. BusyScanner decides from "the first character of
   *  the last complete title", so busy↔idle flips spuriously several times a second — trusting that value as
   *  it is means a wait can go on forever (the decorative spinner happened to be printed last) or work that
   *  is actually in progress can be misread as idle (a child process title matched by coincidence).
   *
   *  Readers: the coordinator wiring in core/orchestration/exec — this flag is the reason
   *  CoordinatorDeps.isBusy(sessionId): boolean | null (core/orchestration/exec/coordinator.ts) is tri-state
   *  (null = it cannot be decided for this provider) — and the Git panel's agent bar, which says a session is
   *  working only when this is true and its signal is on (git panel design §11.2). That second reader is in the
   *  renderer, which is why the flag lives here and not on ProviderDescriptor. The renderer's session:busy
   *  display (App.tsx) still uses the raw BusyScanner value. */
  busyTitleReliable: boolean
}
// There is no supportsSettingsSync flag any more: both providers import settings now, they just do it
// differently (claude merges its JSON files per key, codex merges config.toml keeping its trust and hook tables). The how lives on ProviderDescriptor
// .syncSettings; nothing left for the renderer to branch on.

export const PROVIDER_META: Record<Provider, ProviderMeta> = {
  claude: {
    id: 'claude',
    displayName: 'Claude',
    usesStatusLine: true,
    busyTitleReliable: true
  },
  codex: {
    id: 'codex',
    displayName: 'Codex',
    usesStatusLine: false,
    busyTitleReliable: false
  }
}

export const metaOf = (a: { provider?: Provider }): ProviderMeta => PROVIDER_META[providerOf(a)]
