import { describe, it, expect } from 'vitest'
import {
  PREVIEW_PARTITION,
  REMOTE_PREVIEW_PARTITION_PREFIX,
  agentPartitionFor,
  agentNavigationAllowed,
  certificateAllowed,
  forwardHost,
  guestAttachAllowed,
  guestNavigationAllowed,
  isRemotePreviewPartition,
  permissionAllowed,
  loopbackPortOf,
  remoteFrameAllowed,
  remoteFrameMoved,
  remoteMoveAllowed,
  remoteMovePorts,
  remotePreviewPartition,
  runtimeOfPartition
} from './guards'

describe('guestAttachAllowed', () => {
  it('needs the preview partition and a web (or blank) src', () => {
    expect(guestAttachAllowed({ src: 'http://localhost:5173/', partition: PREVIEW_PARTITION })).toBe(true)
    expect(guestAttachAllowed({ src: 'https://app.localhost/', partition: PREVIEW_PARTITION })).toBe(true)
    expect(guestAttachAllowed({ src: 'about:blank', partition: PREVIEW_PARTITION })).toBe(true)
    expect(guestAttachAllowed({ src: '', partition: PREVIEW_PARTITION })).toBe(true)
    expect(guestAttachAllowed({ partition: PREVIEW_PARTITION })).toBe(true)
  })
  it('refuses another partition, no partition, and non-web schemes', () => {
    expect(guestAttachAllowed({ src: 'http://localhost:5173/', partition: 'persist:other' })).toBe(false)
    expect(guestAttachAllowed({ src: 'http://localhost:5173/' })).toBe(false)
    expect(guestAttachAllowed({ src: 'file:///C:/secrets.txt', partition: PREVIEW_PARTITION })).toBe(false)
    expect(guestAttachAllowed({ src: 'javascript:alert(1)', partition: PREVIEW_PARTITION })).toBe(false)
  })
})

describe('agentPartitionFor', () => {
  it('an unsandboxed session shares the person\'s preview partition', () => {
    expect(agentPartitionFor('s1', false)).toBe(PREVIEW_PARTITION)
  })
  it('a sandboxed session gets a partition of its own, in memory, different per session', () => {
    const a = agentPartitionFor('s1', true)
    expect(a).not.toBe(PREVIEW_PARTITION)
    expect(a.startsWith('persist:')).toBe(false)
    expect(agentPartitionFor('s2', true)).not.toBe(a)
    expect(agentPartitionFor('s1', true)).toBe(a)
  })
  it('a session id with odd characters still maps to a partition the guard accepts, and ids stay apart', () => {
    const odd = agentPartitionFor('a/b:c d', true)
    expect(guestAttachAllowed({ src: 'http://localhost:5173/', partition: odd })).toBe(true)
    expect(agentPartitionFor('a/b:c d', true)).not.toBe(agentPartitionFor('a/b:c_d', true))
  })
  it('the guard lets a sandbox partition attach but not a made-up or persistent one', () => {
    const p = agentPartitionFor('s1', true)
    expect(guestAttachAllowed({ src: 'about:blank', partition: p })).toBe(true)
    expect(guestAttachAllowed({ src: 'file:///C:/x', partition: p })).toBe(false)
    expect(guestAttachAllowed({ partition: 'persist:' + p })).toBe(false)
    expect(guestAttachAllowed({ partition: 'agent-sandbox-' })).toBe(false)
  })
})

describe('guestNavigationAllowed', () => {
  it('http and https only', () => {
    expect(guestNavigationAllowed('http://localhost:5173/x')).toBe(true)
    expect(guestNavigationAllowed('https://accounts.google.com/o/oauth2')).toBe(true)
    expect(guestNavigationAllowed('file:///etc/passwd')).toBe(false)
    expect(guestNavigationAllowed('chrome://settings')).toBe(false)
    expect(guestNavigationAllowed('not a url')).toBe(false)
  })
})

describe('permissionAllowed', () => {
  it('loopback origins may ask; the rest are refused', () => {
    expect(permissionAllowed('http://localhost:5173/')).toBe(true)
    expect(permissionAllowed('https://example.com/')).toBe(false)
  })
})

describe('certificateAllowed', () => {
  it('only a preview guest, and only for a loopback address', () => {
    expect(certificateAllowed('https://localhost:8443/', 'webview')).toBe(true)
    expect(certificateAllowed('https://localhost:8443/', 'window')).toBe(false)
    expect(certificateAllowed('https://example.com/', 'webview')).toBe(false)
  })
})

describe('agentNavigationAllowed', () => {
  it('holds an agent guest to this machine', () => {
    expect(agentNavigationAllowed('http://localhost:5173/x', true)).toBe(true)
    expect(agentNavigationAllowed('https://example.com/', true)).toBe(false)
  })
  it('leaves every other guest on the wider http(s) rule', () => {
    expect(agentNavigationAllowed('https://example.com/', false)).toBe(true)
    expect(agentNavigationAllowed('file:///C:/x', false)).toBe(false)
  })
  // This is the promise the whole agent browser rests on: a script an agent writes can only ever point
  // its tab at this machine. The hosts below are the ones that read as loopback and are not.
  it('is not fooled by a host that only looks like this machine', () => {
    for (const u of [
      'http://localhost.example.com/',
      'http://127.0.0.1.attacker.com/',
      'http://localhost@evil.com/',
      'https://notlocalhost/',
      'file:///C:/x',
      'data:text/html,x',
      'javascript:alert(1)',
      'about:blank'
    ]) {
      expect(agentNavigationAllowed(u, true), u).toBe(false)
    }
  })
  it('accepts the other spellings of this machine', () => {
    for (const u of ['http://127.0.0.1:3000/', 'http://[::1]:5173/', 'HTTP://LOCALHOST:5173/', 'http://app.localhost/']) {
      expect(agentNavigationAllowed(u, true), u).toBe(true)
    }
  })
})

// Remote preview design §7.9: a forwarded page has the very origin of a local dev server on that port, so it lives in a
// partition of its Runtime's own
describe('the remote preview partitions', () => {
  it('is persistent, one per Runtime, and never the preview’s own', () => {
    expect(REMOTE_PREVIEW_PARTITION_PREFIX).toBe('persist:preview-remote-')
    expect(remotePreviewPartition('rt_1')).toBe('persist:preview-remote-rt_1')
    expect(remotePreviewPartition('rt_1')).not.toBe(remotePreviewPartition('rt_2'))
    expect(remotePreviewPartition('rt_1')).not.toBe(PREVIEW_PARTITION)
  })
  it('gives the Runtime back, whatever its id holds', () => {
    for (const id of ['rt_1', 'a b', 'a/b', '100%', "it's(1)*!", '한글', 'a%2Fb'])
      expect(runtimeOfPartition(remotePreviewPartition(id)), id).toBe(id)
    expect(remotePreviewPartition('a/b')).not.toBe(remotePreviewPartition('a%2Fb'))
  })
  it('knows its own family only', () => {
    expect(isRemotePreviewPartition(remotePreviewPartition("it's(1)*! a/b"))).toBe(true)
    for (const p of [undefined, '', PREVIEW_PARTITION, 'persist:preview-remote-', 'persist:preview-remote-a b', 'persist:preview-remote-a/b', 'preview-remote-a', agentPartitionFor('s', true)])
      expect(isRemotePreviewPartition(p), String(p)).toBe(false)
    expect(runtimeOfPartition(PREVIEW_PARTITION)).toBeNull()
    expect(runtimeOfPartition('persist:preview-remote-')).toBeNull()
    expect(runtimeOfPartition('persist:preview-remote-%E0%A4%A')).toBeNull()
  })
  it('may attach, with a web or blank src', () => {
    const p = remotePreviewPartition('rt_1')
    expect(guestAttachAllowed({ src: 'about:blank', partition: p })).toBe(true)
    expect(guestAttachAllowed({ src: 'http://localhost:5173/', partition: p })).toBe(true)
    expect(guestAttachAllowed({ src: 'file:///C:/x', partition: p })).toBe(false)
    expect(guestAttachAllowed({ partition: 'persist:preview-remote-' })).toBe(false)
  })
})

// Remote preview design §7.5: a page never causes a forward, and its move never lands on this computer's own port
describe('remoteMoveAllowed', () => {
  it('lets a remote page leave for another site and come back', () => {
    expect(remoteMoveAllowed('https://accounts.example.com/login', [])).toBe(true)
    expect(remoteMoveAllowed('http://localhost:5173/callback', [5173])).toBe(true)
  })
  it('lets it move to another loopback port only when this Runtime has that port open here', () => {
    expect(remoteMoveAllowed('http://localhost:4000/', [5173, 4000])).toBe(true)
    expect(remoteMoveAllowed('http://127.0.0.1:4000/', [5173, 4000])).toBe(true)
    expect(remoteMoveAllowed('http://localhost:4000/', [5173])).toBe(false)
    expect(remoteMoveAllowed('http://127.0.0.1:5173/', [])).toBe(false)
    expect(remoteMoveAllowed('http://[::1]:80/', [5173])).toBe(false)
    expect(remoteMoveAllowed('http://localhost/', [80])).toBe(true)
  })
  it('refuses what no guest may open', () => {
    expect(remoteMoveAllowed('file:///C:/x', [5173])).toBe(false)
    expect(remoteMoveAllowed('', [5173])).toBe(false)
  })
})

// §7.5: "if this Runtime has that port open on the same local number, it goes there". A forward this computer gave
// another number is the remote's port only to the tab that is on it: to any other page that number names another port
// of the remote, which nobody opened
describe('the hosts a forward listens on (final review 1)', () => {
  it('127.0.0.1 and [::1], by number or by a localhost name, and no other loopback address', () => {
    for (const u of ['http://localhost:5173/', 'http://app.localhost:5173/x', 'http://127.0.0.1:5173/', 'http://[::1]:5173/', 'https://localhost/'])
      expect(forwardHost(u), u).toBe(true)
    // ssh listens on neither: a program of this computer may, and its page must not come up as the remote's
    for (const u of ['http://127.0.0.2:5173/', 'http://127.9.9.9:5173/', 'http://0.0.0.0:5173/', 'http://[::]:5173/', 'http://[::ffff:127.0.0.1]:5173/'])
      expect(forwardHost(u), u).toBe(false)
    for (const u of ['https://example.com/', 'http://localhost.evil.com:5173/', 'ftp://localhost/', 'file:///C:/x', '']) expect(forwardHost(u), u).toBe(false)
  })
  it('a page may not move its tab to the forward’s number on another loopback address', () => {
    expect(remoteMoveAllowed('http://127.0.0.2:5173/', [5173])).toBe(false)
    expect(remoteMoveAllowed('http://0.0.0.0:5173/', [5173])).toBe(false)
    expect(remoteMoveAllowed('http://app.localhost:5173/', [5173])).toBe(true)
  })
})

describe('what a remote guest’s main frame may load at all (A4, final review 1)', () => {
  // However the load was started: the page, the tab’s Back, a reload, the address field
  it('any other site, and a loopback address only where one of the Runtime’s forwards listens', () => {
    expect(remoteFrameAllowed('https://accounts.example.com/login', [])).toBe(true)
    expect(remoteFrameAllowed('http://localhost:40001/', [40001, 40002])).toBe(true)
    expect(remoteFrameAllowed('http://127.0.0.1:40002/x?y#z', [40001, 40002])).toBe(true)
    expect(remoteFrameAllowed('http://[::1]:40001/', [40001])).toBe(true)
  })
  it('never a port of this computer: a number no forward has, or the forward’s number on an address ssh does not listen on', () => {
    expect(remoteFrameAllowed('http://localhost:5173/', [40001])).toBe(false)
    expect(remoteFrameAllowed('http://localhost:5173/', [])).toBe(false)
    expect(remoteFrameAllowed('http://127.0.0.2:40001/', [40001])).toBe(false)
    expect(remoteFrameAllowed('http://0.0.0.0:40001/', [40001])).toBe(false)
    expect(remoteFrameAllowed('https://localhost/', [40001])).toBe(false)
  })
})

describe('an address on a number a forward no longer has (final review 1, real check)', () => {
  // The forward took another local port (its own was taken while it was down): the tab's history still names the old one
  const now = (port: number): number | null => (port === 5173 ? 40001 : null)
  it('is the same address on the number that forward has now', () => {
    expect(remoteFrameMoved('http://localhost:5173/list?page=2#top', now)).toBe('http://localhost:40001/list?page=2#top')
    expect(remoteFrameMoved('http://127.0.0.1:5173/', now)).toBe('http://127.0.0.1:40001/')
    expect(remoteFrameMoved('http://[::1]:5173/a', now)).toBe('http://[::1]:40001/a')
  })
  it('is nothing for a number no forward had, an address ssh never listened on, or any other site', () => {
    expect(remoteFrameMoved('http://localhost:3000/', now)).toBeNull()
    expect(remoteFrameMoved('http://127.0.0.2:5173/', now)).toBeNull()
    expect(remoteFrameMoved('http://0.0.0.0:5173/', now)).toBeNull()
    expect(remoteFrameMoved('https://example.com:5173/', now)).toBeNull()
    expect(remoteFrameMoved('nonsense', now)).toBeNull()
  })
})

describe('remoteMovePorts', () => {
  const forwards = [
    { local: 5173, port: 5173 },
    { local: 40001, port: 3000 }
  ]
  it('is every forward that is here on its own number', () => {
    expect(remoteMovePorts(forwards, new Set())).toEqual([5173])
  })
  it('and a moved one only for a guest whose own page has been on it', () => {
    expect(remoteMovePorts(forwards, new Set([40001]))).toEqual([5173, 40001])
  })
  it('never a port the guest has been on that is no forward of the Runtime now', () => {
    expect(remoteMovePorts(forwards, new Set([8080]))).toEqual([5173])
    expect(remoteMovePorts([], new Set([5173]))).toEqual([])
  })
})

describe('loopbackPortOf', () => {
  it('is the port of an address on this computer’s loopback, by whichever name', () => {
    expect(loopbackPortOf('http://localhost:5173/x')).toBe(5173)
    expect(loopbackPortOf('http://127.0.0.1:40001/')).toBe(40001)
    expect(loopbackPortOf('http://[::1]:3000/')).toBe(3000)
    expect(loopbackPortOf('http://localhost/')).toBe(80)
    expect(loopbackPortOf('https://localhost/')).toBe(443)
  })
  it('is null for any other address', () => {
    expect(loopbackPortOf('https://example.com:5173/')).toBeNull()
    expect(loopbackPortOf('about:blank')).toBeNull()
    expect(loopbackPortOf('')).toBeNull()
  })
})

