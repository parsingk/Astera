import { Bot } from 'lucide-react'
import type { Provider } from '../../../core/types'

// OpenAI mark (24x24 viewBox). It uses the vendor logo of the Codex CLI as-is — swapped in after feedback
// that a substitute symbol such as a terminal glyph made it impossible to tell which CLI it was.
const OPENAI_MARK =
  'M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z'

// Antigravity's mark, as its installed app draws it (jetski-logo-white.svg, 180x180, one path), filled in currentColor.
const AGY_MARK =
  'M144.248 149.062c7.5 5.626 18.75 1.876 8.437-8.437-30.937-30-24.375-112.5-62.812-112.5-38.438 0-31.875 82.5-62.813 112.5-11.25 11.25.938 14.063 8.438 8.437 29.062-19.687 27.187-54.375 54.375-54.375 27.187 0 25.312 34.688 54.375 54.375Z'

/** CLI kind badge for account and history rows.
 *  Claude = the ✳ glyph (the Claude tone used throughout the app), Codex = the OpenAI mark.
 *  This branching is not folded into a descriptor — the icons are SVG paths and glyphs, not data, and the
 *  shape differs fundamentally per provider. Putting JSX in the table would break meta.ts's "no imports" rule. */
export function ProviderBadge({ provider }: { provider?: Provider }): React.JSX.Element {
  if (provider === 'codex') {
    return (
      <span className="provider-badge codex" title="Codex">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d={OPENAI_MARK} />
        </svg>
      </span>
    )
  }
  return (
    <span className="provider-badge claude" title="Claude">
      ✳
    </span>
  )
}

/** The badge of a registered agent: Antigravity and OpenCode draw their own marks in currentColor, any other agent a bot. */
export function AgentBadge({ kind }: { kind: 'antigravity' | 'opencode' | 'custom' }): React.JSX.Element {
  if (kind === 'antigravity') {
    return (
      <span className="provider-badge antigravity" title="Antigravity(Gemini)">
        <svg width="12" height="12" viewBox="0 0 180 180" fill="none" aria-hidden="true">
          <path d={AGY_MARK} fill="currentColor" />
        </svg>
      </span>
    )
  }
  if (kind === 'opencode') {
    return (
      <span className="provider-badge opencode" title="OpenCode">
        <svg width="10" height="12" viewBox="0 0 16 20" fill="none" aria-hidden="true">
          <path d="M12 16H4V8H12V16Z" fill="currentColor" opacity="0.45" />
          <path d="M12 4H4V16H12V4ZM16 20H0V0H16V20Z" fill="currentColor" fillRule="evenodd" />
        </svg>
      </span>
    )
  }
  return (
    <span className="provider-badge custom">
      <Bot size={12} aria-hidden="true" />
    </span>
  )
}
