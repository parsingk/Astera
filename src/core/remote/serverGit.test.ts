// Server Git writes (server terminal and Git writes design, Part 2): what a Host that serves them names in its hello, and
// which of the git-* commands only read.
import { describe, it, expect } from 'vitest'
import { SERVER_GIT_CAPABILITY, SERVER_GIT_READS, SERVER_GIT_WRITES } from './serverGit'

describe('server Git commands', () => {
  it('names the capability and splits the commands into reads and writes', () => {
    expect(SERVER_GIT_CAPABILITY).toBe('remote.git-write')
    expect([...SERVER_GIT_READS]).toEqual(['git-status', 'git-diff', 'git-amend-info'])
    expect([...SERVER_GIT_WRITES]).toEqual(['git-stage', 'git-unstage', 'git-discard', 'git-commit', 'git-fetch', 'git-pull', 'git-push'])
  })
})
