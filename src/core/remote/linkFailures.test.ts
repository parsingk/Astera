import { describe, expect, it } from 'vitest'
import { t } from '../i18n'
import { linkFailureOf, linkFailureText } from './linkFailures'
import { SSH_REASON_CODE, type SshReason } from './sshRoute'

describe('linkFailureOf', () => {
  const said = (code: string, reason?: string) => {
    const f = linkFailureOf(code, reason)
    return f && linkFailureText(f, (k) => t('en', k))
  }
  // Final review: a key that is not in ssh-agent has the code of a pairing taken back, and "Pair again" is no help
  it('tells a login that ssh refused from a pairing that was taken back', () => {
    expect(said('RUNTIME_AUTH_FAILED')).toBe('That computer no longer accepts this pairing. Pair again.')
    expect(said('RUNTIME_AUTH_FAILED', 'ssh-auth')).toBe('Sign-in was refused. Only keys sign in; no password or one-time code is asked. Add the key to ssh-agent and try again.')
    expect(said('RUNTIME_AUTH_FAILED', 'ssh-host-key-unknown')).toMatch(/^This server is new to this computer\. /)
  })
  it('tells a server whose key changed from another Runtime behind the same one, and says what blocks a tunnel', () => {
    expect(said('RUNTIME_IDENTITY_CHANGED')).toBe('A different computer answered at that address. Check it before pairing again.')
    expect(said('RUNTIME_IDENTITY_CHANGED', 'ssh-host-key-changed')).toMatch(/^The server's key has changed\. /)
    expect(said('RUNTIME_PERMISSION_DENIED', 'ssh-forwarding-refused')).toMatch(/^The server blocks SSH tunnels\. /)
    expect(said('RUNTIME_PROTOCOL_MISMATCH', 'cli-protocol')).toMatch(/cannot talk to each other/)
  })
  it('is none for no answer, for what a Runtime refuses itself, and for a reason that is not ssh’s', () => {
    expect(linkFailureOf('RUNTIME_OFFLINE', 'gateway-closed')).toBeNull()
    expect(linkFailureOf('RUNTIME_PERMISSION_DENIED')).toBeNull()
    expect(linkFailureOf('RUNTIME_PERMISSION_DENIED', 'agent')).toBeNull()
    expect(linkFailureOf('RUNTIME_AUTH_FAILED', 'agent')).toBe(linkFailureOf('RUNTIME_AUTH_FAILED'))
  })
  it('knows every reason ssh has that a retry does not mend, once the other side was reached', () => {
    const notHere: SshReason[] = ['not-installed', 'sandboxed']
    for (const [reason, code] of Object.entries(SSH_REASON_CODE))
      if (code !== 'RUNTIME_OFFLINE' && !notHere.includes(reason as SshReason)) expect(linkFailureOf(code, reason), reason).not.toBeNull()
  })
})
