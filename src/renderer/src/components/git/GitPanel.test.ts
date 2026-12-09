import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const src = readFileSync(path.join(__dirname, 'GitPanel.tsx'), 'utf8')

describe('GitPanel', () => {
  it('ends queued history reads when the repository view goes away', () => {
    expect(src).toMatch(/useEffect\(\s*\(\) => \(\) => \{\s*gen\.current\+\+\s*\},\s*\[\]\s*\)/)
  })

  it('a sidebar tip goes through scopeForTip before it is looked for', () => {
    expect(src).toMatch(/scopeForTip\(scope(Ref\.current)?, histRef\.current\.rows, hash\)/)
  })

  it('reads status again when a file inside its work tree changes, and keeps at most one refresh waiting', () => {
    expect(src).toMatch(/onFileChanges\(\(b\) => \{\s*if \(batchTouches\(root, b\)\) soon\(\)/)
    expect(src).toMatch(/if \(refreshWaiting\.current\) return/)
  })

  it('shows the history when the status or the refs cannot be read (a status that times out on a huge work tree)', () => {
    const load = src.slice(src.indexOf('const load = (): void =>'), src.indexOf('const loadMore'))
    expect(load).not.toMatch(/s === null \|\| r === null/)
    expect(load).toMatch(/lastKey\.current = s !== null && r !== null \? refsKey\(s, r\) : null/)
  })

  it('reads the history from the top in as few calls as the cap allows (a refresh after a ref move)', () => {
    expect(src).toMatch(/count: Math\.min\(GIT_LOG_MAX_COUNT, count - h\.rows\.length\)/)
  })

  it('reads nothing while hidden and reads again when shown', () => {
    expect(src).toMatch(/const soon = \(\): void => \{\s*if \(!visibleRef\.current\) return/)
  })

  it('keeps the uncommitted view when the last change is committed, and 파일 상태 opens it with no changes', () => {
    expect(src).not.toMatch(/cur\?\.kind === 'working' && s\.total === 0/)
    expect(src).toMatch(/onFileStatus=\{\(\) => setSel\(\{ kind: 'working' \}\)\}/)
  })

  it('reads status again after every write, whatever git answered', () => {
    const w = src.slice(src.indexOf('const write = async'), src.indexOf('const write = async') + 900)
    expect(w).toMatch(/finally \{[^}]*refresh\(\)/)
  })
  it('gives Cancel the focus in a discard question that lists no path in a code box', () => {
    const picked = src.slice(src.indexOf('confirmModalWithChoices({'))
    const NL = String.fromCharCode(10)
    expect(picked.slice(0, picked.indexOf(NL + '    })'))).toContain('cancelFocus: true')
    const tab = readFileSync(path.join(__dirname, 'GitDiffTab.tsx'), 'utf8')
    const at = tab.indexOf("title: t('git.discard.title')")
    expect(tab.slice(at, tab.indexOf(NL, at))).toContain('cancelFocus: true')
  })

  it('orders the toolbar 커밋, Pull, Push, Fetch, 브랜치, 버리기, 태그', () => {
    const keys = ['git.toolbar.commit', 'git.toolbar.pull', 'git.toolbar.push', 'git.toolbar.fetch', 'git.toolbar.branch', 'git.toolbar.discard', 'git.toolbar.tag']
    const at = keys.map((k) => src.indexOf(`{t('${k}')}`))
    expect(at.every((i) => i > 0)).toBe(true)
    expect([...at].sort((a, b) => a - b)).toEqual(at)
  })

  it('shows how far behind beside Pull and how far ahead beside Push', () => {
    expect(src).toMatch(/info\.behind > 0 && <span className="git-tool-count">↓\{info\.behind\}/)
    expect(src).toMatch(/info\.ahead > 0 && <span className="git-tool-count">↑\{info\.ahead\}/)
  })

  it('shows nothing for a fetch the person cancelled', () => {
    const w = src.slice(src.indexOf('const write = async'), src.indexOf('const write = async') + 900)
    expect(w).toMatch(/!answer\.ok && answer\.reason !== 'cancelled'/)
  })

  it('offers 취소 beside the running label while a fetch runs, which stops it', () => {
    expect(src).toMatch(/running === 'fetch'[\s\S]{0,240}cancelFetch\(root\)[\s\S]{0,120}git\.fetch\.cancel/)
  })

  it('keeps Pull, Push and Fetch off while any write runs', () => {
    for (const k of ['pull', 'push', 'fetch']) {
      const at = src.indexOf(`onClick={() => ask('${k}')}`)
      expect(src.slice(src.lastIndexOf('<button', at), at), k).toContain('running !== null')
    }
  })

  it('offers 취소 for a fetch this panel started, also while it waits behind another write', () => {
    expect(src).toMatch(/\(running === 'fetch' \|\| fetchPending\) && root !== null && \(/)
    const f = src.slice(src.indexOf('const askFetch = async'), src.indexOf('const askFetch = async') + 1200)
    expect(f).toMatch(/onFetching\(true\)[\s\S]*await write\(\(\) => window\.api\.gitPanel\.fetch\(root, \{ prune \}\)\)[\s\S]*finally \{\s*onFetching\(false\)/)
  })

  it('pushes after a commit through its own write, so a refusal and 다시 시도 outlive the commit box', () => {
    expect(src).toMatch(/onPush=\{\(req\) => write\(\(\) => window\.api\.gitPanel\.push\(root, req\)\)\}/)
  })

  it('asks past the agent sessions before a checkout', () => {
    expect(src).toMatch(/if \(!\(await askPastAgents\(agents, t, 'git\.agent\.askCheckout'\)\)\) return\s*await write\(\(\) => window\.api\.gitPanel\.checkout\(root, req\)\)/)
  })

  it('deletes an unmerged branch with force only after a question whose Enter keeps it', () => {
    const del = src.slice(src.indexOf('const deleteBranchRow'), src.indexOf('const deleteBranchRow') + 900)
    expect(del).toMatch(/row\.merged \? \{\} : \{ cancelFocus: true \}/)
    expect(del).toMatch(/force: !row\.merged/)
  })

  it('asks before deleting on a remote, with Enter keeping it', () => {
    const del = src.slice(src.indexOf('const deleteOnRemote'), src.indexOf('const deleteOnRemote') + 700)
    expect(del).toMatch(/code: `\$\{remote\}\/\$\{name\}`/)
    expect(del).toContain('cancelFocus: true')
  })
})
