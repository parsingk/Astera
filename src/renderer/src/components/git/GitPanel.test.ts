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

  it('orders the toolbar 커밋, Pull, Push, Fetch, 브랜치, 병합, 버리기, 태그', () => {
    const keys = ['git.toolbar.commit', 'git.toolbar.pull', 'git.toolbar.push', 'git.toolbar.fetch', 'git.toolbar.branch', 'git.toolbar.merge', 'git.toolbar.discard', 'git.toolbar.tag']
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

  // G4 (design §9): merge, rebase, cherry-pick, revert and reset, the operation bar and the conflict buttons
  const between = (from: string, to: string): string => {
    const at = src.indexOf(from)
    return src.slice(at, src.indexOf(to, at + from.length))
  }

  it('keeps 병합 off while an operation is in progress, before the first commit and while a write runs', () => {
    const at = src.indexOf("onClick={() => ask('merge')}")
    const tag = src.slice(src.lastIndexOf('<button', at), at)
    for (const word of ['running !== null', 'info.noCommit', 'info.operation']) expect(tag, word).toContain(word)
  })

  it('keeps Pull off while an operation is in progress, as git would only refuse it', () => {
    const at = src.indexOf("onClick={() => ask('pull')}")
    expect(src.slice(src.lastIndexOf('<button', at), at)).toContain('info.operation')
  })

  it('reads the operation with status and refs on every load and refresh', () => {
    const all = /Promise\.all\(\[\s*window\.api\.gitPanel\.status\(root\)[^\]]*window\.api\.gitPanel\.refs\(root\)[^\]]*window\.api\.gitPanel\.operation\(root\)/
    expect(between('const load = (): void =>', 'const loadMore')).toMatch(all)
    expect(between('const refresh = useCallback', '}, [root])')).toMatch(all)
  })

  it('opens the conflict list when a write stops on conflicts', () => {
    expect(between('const write = async', 'const unstagedCount')).toMatch(/!answer\.ok && answer\.reason === 'conflicts'\) setSel\(\{ kind: 'working' \}\)/)
  })

  it('asks before marking a file with markers resolved, then sends force', () => {
    const done = between('const markDone = ', 'const resolveFile')
    expect(done).toMatch(/first\.reason !== 'markers'\) return first/)
    expect(done).toMatch(/cancelFocus: true[\s\S]*markResolved\(root, \{ path: e\.path, force: true \}\)/)
    expect(done).toMatch(/\? window\.api\.gitPanel\.markResolved\(root, \{ path: e\.path, force: true \}\) : CANCELLED/)
    expect(src).toContain("const CANCELLED: GitWriteReply = { ok: false, reason: 'cancelled', output: '' }")
  })

  it('asks past the agent sessions before continuing a rebase', () => {
    expect(between('const continueOp = ', 'const abortOp')).toMatch(/askPastAgents\(agents, t, 'git\.agent\.askFiles'\)[\s\S]*continueOperation\(root, /)
  })

  it('asks before an abort or a skip with Enter keeping things as they are', () => {
    const abort = between('const abortOp = ', 'const skipOp')
    expect(abort).toMatch(/cancelFocus: true[\s\S]*abortOperation\(root, /)
    const skip = between('const skipOp = ', 'const markDone')
    expect(skip).toMatch(/cancelFocus: true[\s\S]*skipOperation\(root, /)
  })

  it('skips only the step the bar showed', () => {
    const skip = between('const skipOp = ', 'const markDone')
    expect(skip).toMatch(/const stop = stopOf\(operation\)/)
    expect(skip).toMatch(/skipOperation\(root, stop\)/)
  })

  it('puts focus on Cancel in every question that names agent sessions in the folder', () => {
    expect(between('const filesFooter = ', 'const subjectOf')).toMatch(/\{ footer: `\$\{lines\}\\n\$\{t\('git\.agent\.askFiles'\)\}`, cancelFocus: true \}/)
  })

  it('asks again before a hard reset, listing the files and the commits that leave', () => {
    const reset = between('const resetTo = ', 'const startMerge')
    expect(reset).toMatch(/mode === 'hard'/)
    expect(reset).toContain('window.api.gitPanel.leaving(')
    expect(reset).toMatch(/hardResetQuestion\(status, loss, here, t\)/)
    expect(reset).toContain('cancelFocus: true')
    expect(reset).toMatch(/window\.api\.gitPanel\.reset\(root, \{ hash, mode \}\)/)
  })

  it('asks past the agent sessions before a hard reset that loses nothing but still rewrites working files', () => {
    const reset = between('const resetTo = ', 'const startMerge')
    expect(reset).toMatch(/else if \(!\(await askPastAgents\(agents, t, 'git\.agent\.askFiles'\)\)\) return/)
  })

  it('sends 내 것으로 and 저쪽 것으로 with the operation shown, for main to map to git sides', () => {
    const take = between('const takeSide = ', 'const resolveFile')
    expect(take).toMatch(/const kind = operation\?\.kind \?\? null/)
    expect(take).toMatch(/resolveSide\(root, \{ path: e\.path, pick, kind, force: false \}\)/)
    expect(src).not.toMatch(/gitSide\(/)
  })

  it('asks before a side writes over a file changed by hand, with Enter keeping it, then sends force', () => {
    const take = between('const takeSide = ', 'const resolveFile')
    expect(take).toMatch(/first\.reason !== 'edited'\) return first/)
    expect(take).toMatch(/title: t\('git\.conflict\.editedTitle'\), body: t\('git\.conflict\.editedBody'\), code: e\.path/)
    expect(take).toMatch(/cancelFocus: true[\s\S]*\? window\.api\.gitPanel\.resolveSide\(root, \{ path: e\.path, pick, kind, force: true \}\) : CANCELLED/)
  })

  it('offers 편집기로 열기 only inside the open project', () => {
    expect(src).toMatch(/canEdit=\{\(p\) => projectRoot !== null && inFolder\(projectRoot, absPath\(root, p\)\)\}/)
    expect(src).toMatch(/onEdit=\{\(e\) => onOpenFile\(absPath\(root, e\.path\)\)\}/)
  })

  it('offers merge and rebase in the menus only when nothing is in progress', () => {
    expect(src).toMatch(/sideMenu\(item, remoteNames, \{ busy: operation !== null \|\| noCommit \}\)/)
    expect(src).toMatch(/rowMenu\(hash, \{ head: status\?\.head \?\? null, busy: operation !== null \|\| noCommit \}\)/)
  })
})
