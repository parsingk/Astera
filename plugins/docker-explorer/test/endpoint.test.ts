// Which Docker endpoints are this computer (PE-04): an action on any other is asked about twice, naming the address.
import { describe, it, expect } from 'vitest'

const { isLocalEndpoint } = await import('../lib/endpoint.mjs')

describe('a Docker endpoint', () => {
  it('tells this computer from another', () => {
    for (const e of ['npipe:////./pipe/dockerDesktopLinuxEngine', 'npipe:////./pipe/docker_engine', 'unix:///var/run/docker.sock', 'tcp://127.0.0.1:2375', 'tcp://127.5.6.7:2375', 'tcp://localhost:2375', 'tcp://[::1]:2375'])
      expect(isLocalEndpoint(e), e).toBe(true)
    for (const e of ['ssh://me@build', 'tcp://10.0.0.5:2376', 'tcp://docker.example.com:2376', 'tcp://127.0.0.1.example.com:2376', 'http://127.0.0.1:2375', '', 'nonsense'])
      expect(isLocalEndpoint(e), e).toBe(false)
  })
})
