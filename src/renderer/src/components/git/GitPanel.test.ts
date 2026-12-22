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
    const w = src.slice(src.indexOf('const write = async'), src.indexOf('const unstagedCount'))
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
    const w = src.slice(src.indexOf('const write = async'), src.indexOf('const unstagedCount'))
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
    expect(src).toMatch(/onPush=\{async \(req\) => \{ await write\(\(\) => window\.api\.gitPanel\.push\(root, req\)\) \}\}/)
  })

  it('asks past the agent sessions before a checkout', () => {
    expect(src).toMatch(/if \(!\(await askPastAgents\(agents, t, 'git\.agent\.askCheckout'\)\)\) return\s*await write\(\(\) => window\.api\.gitPanel\.checkout\(root, req\), \{ switchTo: req \}\)/)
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
    expect(between('const write = async', 'const unstagedCount')).toMatch(/!answer\.ok && \(answer\.reason === 'conflicts' \|\| answer\.reason === 'stashConflicts'\)\) setSel\(\{ kind: 'working' \}\)/)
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
    expect(src).toMatch(/rowMenu\(hash, \{ head: status\?\.head \?\? null, busy: operation !== null \|\| noCommit[,} ]/)
  })

  describe('stash', () => {
    const cut = (from: string, to: string): string => {
      const at = src.indexOf(from)
      return src.slice(at, src.indexOf(to, at + from.length))
    }

    it('puts Stash between 병합 and 버리기, off without changes, with conflicts, in an operation or while writing', () => {
      const merge = src.indexOf("t('git.toolbar.merge')")
      const stash = src.indexOf("t('git.toolbar.stash')")
      expect(merge).toBeGreaterThan(0)
      expect(stash).toBeGreaterThan(merge)
      expect(src.indexOf("t('git.toolbar.discard')")).toBeGreaterThan(stash)
      const button = src.slice(src.lastIndexOf('<button', stash), stash)
      expect(button).toContain('running !== null')
      expect(button).toContain('info.operation')
      expect(button).toContain('!info.stashable')
      expect(button).toContain('info.noCommit')
      expect(button).toContain("ask('stash')")
      expect(src).toMatch(/const stashable = status !== null && status\.total > 0 && workingLists\(status\)\.conflicted\.length === 0/)
      expect(src).toMatch(/operation: inOperation, stashable \}/)
    })

    it('reads the selected stash and shows it in the right column', () => {
      expect(src).toMatch(/window\.api\.gitPanel\.stashDetail\(root, selectedStash\)/)
      expect(src).toContain('<StashDetails')
      expect(src).toMatch(/onSelectBase=\{selectTip\}/)
      expect(src).toMatch(/busy=\{writing \|\| running !== null \|\| operation !== null\}/)
    })

    it('keeps a stash selection across reads by hash', () => {
      expect(cut('const keepStash = ', 'const load = ')).toContain('stashAfterReload(stashes, cur)')
      expect(cut('const keepStash = ', 'const load = ')).toMatch(/next === 'gone' \? firstSelection\(s, histRef\.current\) : next/)
      expect(cut('const load = ', 'const loadMore')).toContain('if (r !== null) setSel((cur) => keepStash(r.stashes, cur, s))')
      expect(cut('const refresh = ', 'useEffect(() => {')).toMatch(/setSel\(\(cur\) => keepStash\(r\.stashes, cur, s\)\)\s*const key = refsKey/)
      // The selection set after the history is read keeps a stash
      expect(cut('const load = ', 'const loadMore')).toMatch(/cur\?\.kind === 'stash'\s*\?\s*cur\s*:/)
    })

    it('asks before applying, with a box to drop after and the files footer', () => {
      const apply = cut('const applyStashQ = ', 'const dropStashQ')
      expect(apply).toMatch(/title: t\('git\.stash\.applyTitle'\)/)
      expect(apply).toMatch(/choices: \[\{ id: 'drop', label: t\('git\.stash\.dropAfter'\) \}\]/)
      expect(apply).toContain('...filesFooter()')
      expect(apply).toMatch(/applyStash\(root, \{ ref: s\.ref, hash: s\.hash, drop: answer\.checked\.includes\('drop'\) \}\)/)
    })

    it('asks before dropping, naming the sessions whose work may be in it, Enter cancelling', () => {
      const drop = cut('const dropStashQ = ', 'const stashSwitchTo')
      expect(drop).toMatch(/title: t\('git\.stash\.dropTitle'\)/)
      expect(drop).toMatch(/t\('git\.agent\.inStash', \{ name: a\.name \}\)/)
      expect(drop).toContain('cancelFocus: true')
      expect(drop).toMatch(/dropStash\(root, \{ ref: s\.ref, hash: s\.hash \}\)/)
    })

    it('opens the conflict list on stashConflicts as on conflicts', () => {
      expect(cut('const write = ', 'const unstagedCount')).toMatch(/answer\.reason === 'conflicts' \|\| answer\.reason === 'stashConflicts'/)
    })

    it('offers Stash 하고 전환 after a refused checkout while there are changes, asking past the sessions', () => {
      expect(cut('const checkoutRef = ', 'const createBranchAt')).toMatch(/\{ switchTo: req \}/)
      // Never while something is in progress: a stash would reset a merge, cherry-pick or revert away
      expect(src).toMatch(/onStashSwitch=\{writeFailure\.switchTo !== undefined && total > 0 && operation === null \?/)
      const go = cut('const stashSwitchTo = ', '\n  }\n')
      expect(go).toMatch(/askPastAgents\(agents, t, 'git\.agent\.askStash'\)/)
      expect(go).toMatch(/stashSwitch\(root, \{ checkout: to, message: t\('git\.stash\.switchMessage', \{ branch: to\.branch \}\) \}\)/)
      expect(go).toMatch(/toast\.info\(t\('git\.stash\.switched', \{ branch: to\.branch \}\)\)/)
      // In the job, so a 다시 시도 that succeeds says so too
      expect(go).toMatch(/if \(answer\.ok\) toast\.info\([^\n]*\n\s*return answer/)
    })

    it('offers 다시 시도 after a stash write git refused only for a lock or an unreachable repository', () => {
      expect(cut('const write = ', 'const unstagedCount')).toMatch(/o\.noRetryAfterRefusal && answer\.reason === 'failed' \? \{\} : \{ again: \(\) => void write\(job, o\) \}/)
      for (const call of ['applyStash(root', 'dropStash(root', 'stashSave(root, req)', 'stashSwitch(root']) {
        const at = src.indexOf(call)
        expect(at, call).toBeGreaterThan(0)
        expect(src.slice(at, src.indexOf('noRetryAfterRefusal: true', at)).length, call).toBeLessThan(400)
      }
    })

    it('opens the stash dialog with only untracked changes told apart, and saves through the queue', () => {
      expect(src).toMatch(/<GitStashDialog\s+onlyUntracked=\{status \? stashOnlyUntracked\(status\) : false\}/)
      expect(src).toMatch(/window\.api\.gitPanel\.stashSave\(root, req\)/)
    })

    it('applies a stash on a double click and draws its delete in the danger colour', () => {
      expect(cut('const activate = ', 'const MENU_LABEL')).toMatch(/item\.kind === 'stash'[\s\S]*applyStashQ\(item\.stash\)/)
      expect(src).toMatch(/danger: e\.action === 'delete' \|\| e\.action === 'deleteRemote' \|\| e\.action === 'dropStash'/)
    })
  })

  describe('search, file history and compare (G5b)', () => {
    const cut = (from: string, to: string): string => {
      const at = src.indexOf(from)
      expect(at, from).toBeGreaterThan(-1)
      return src.slice(at, src.indexOf(to, at + from.length))
    }

    it('puts the search box in the toolbar, off with no repository or no commit, and starts it empty for each repository', () => {
      expect(src).toMatch(/<GitSearchBox\s+text=\{search\.text\}\s+content=\{search\.content\}\s+disabled=\{root === null \|\| info\.noCommit\}/)
      expect(src).toMatch(/useEffect\(\(\) => setSearch\(\{ text: '', content: false \}\), \[root\]\)/)
      expect(src).toMatch(/search=\{search\}\s+onClearSearch=\{\(\) => setSearch\(\(s\) => \(\{ \.\.\.s, text: '' \}\)\)\}/)
    })

    it('searches a moment after the last key, in the scope shown, and lets only the newest answer land', () => {
      const go = cut('// Search (G5b', '// File history (G5b')
      expect(go).toMatch(/setTimeout\(\(\) => \{/)
      expect(go).toContain('SEARCH_DELAY')
      expect(go).toMatch(/window\.api\.gitPanel\.search\(root, \{ text: q, content: search\.content, scope \}\)/)
      expect(go).toMatch(/if \(my === searchGen\.current\)/)
      expect(go).toMatch(/if \(q !== ''\) setHistoryOf\(null\)/)
    })

    it('reads the file history of the path asked for, in the scope shown, and opening one clears the search', () => {
      const fh = cut('// File history (G5b', '// Compare (G5b')
      expect(fh).toMatch(/window\.api\.gitPanel\.fileHistory\(root, \{ path: historyOf, scope \}\)/)
      expect(fh).toMatch(/if \(my === historyGen\.current\)/)
      expect(cut('const openHistory = ', '\n  }\n')).toContain('onClearSearch()')
    })

    it('draws a search or a file history as plain rows with its bar, matches marked and renames noted', () => {
      expect(src).toMatch(/plain=\{listed !== null\}/)
      expect(src).toMatch(/t\('git\.history\.renamed', \{ from: renamedFrom\(p\) \}\)/)
      expect(src).toContain("t('git.search.clear')")
      expect(src).toContain("t('git.history.close')")
      expect(src).toMatch(/mark=\{historyOf !== null \? fileHist\?\.reply\?\.paths\[detail\.hash\]\?\.path : undefined\}/)
    })

    it('gives every file row in the right column the file menu', () => {
      const menu = cut('const openFileMenu = ', '\n  }\n')
      expect(menu).toContain("t('git.fileMenu.diff')")
      expect(menu).toContain("t('git.fileMenu.history')")
      for (const c of ['<WorkingChanges', '<StashDetails', '<CommitDetails', '<CompareDetails']) {
        const at = src.indexOf(c)
        expect(at, c).toBeGreaterThan(-1)
        expect(src.slice(at, src.indexOf('/>', at)), c).toContain('onFileMenu=')
      }
    })

    it('reads the two commits compared and opens a file diff between them', () => {
      const cmp = cut('// Compare (G5b', '/** Select a commit')
      expect(cmp).toMatch(/window\.api\.gitPanel\.compare\(root, \{ from: compareSel\.from, to: compareSel\.to \}\)/)
      expect(src).toMatch(/side: \{ commit: shown\.to, base: shown\.from \}/)
    })

    it('offers 두 커밋 비교에 추가 after a separator, comparing the rows shown', () => {
      const m = cut('const openRowMenu = ', '\n  }\n')
      expect(m).toMatch(/rowMenu\(hash, \{ head: status\?\.head \?\? null, busy: operation !== null \|\| noCommit, [^}]*compareWith \}\)/)
      expect(m).toMatch(/e\.action === 'compare' \? \['separator', item\] : \[item\]/)
      expect(m).toMatch(/setSel\(compareOf\(shownRows, compareWith, hash\)\)/)
    })

    it('keeps a search or a file history for a parent or a sidebar tip it lists, and otherwise leaves it and seeks', () => {
      for (const fn of ['const selectCommit = ', 'const selectTip = ']) {
        const body = cut(fn, '\n  }\n')
        expect(body, fn).toMatch(/listed\.rows\.some\(\(r\) => r\.hash === hash\)\) \{\s*setSel\(\{ kind: 'commit', hash \}\)\s*return\s*\}/)
        expect(body, fn).toContain('leaveList(true)')
        expect(body, fn).toContain('enqueue((g) => seek(g, hash))')
      }
      const leave = cut('const leaveList = ', '\n  }\n')
      expect(leave).toMatch(/if \(listing\) leaveSeeks\.current = seeks/)
      expect(leave).toMatch(/onClearSearch\(\)[\s\S]*setHistoryOf\(null\)/)
    })

    it('brings the selected commit into the history when a search or a file history closes', () => {
      const back = cut('// Back from a list', '\n  }, [listing])')
      expect(back).toMatch(/if \(wasListing\.current && !listing && !leaveSeeks\.current && sel\?\.kind === 'commit'\) \{\s*const hash = sel\.hash\s*enqueue\(\(g\) => seek\(g, hash\)\)/)
      expect(back).toContain('if (!listing) leaveSeeks.current = false')
      expect(src).toMatch(/const listing = q !== '' \|\| historyOf !== null/)
    })

    it('labels the rows shown with the text they matched while a newer search reads, and says when content was not searched', () => {
      expect(src).toMatch(/t\('git\.search\.found', \{ text: found\.text, count: listed\.rows\.length \}\)/)
      expect(src).toMatch(/highlight=\{listed\?\.kind === 'search' \? found\?\.text : undefined\}/)
      expect(src).toMatch(/found\.contentFailed && <span className="git-result-failed">\{t\('git\.search\.contentFailed'\)\}<\/span>/)
    })

    it('offers no file history in a repository with no commit yet', () => {
      expect(cut('const openFileMenu = ', '\n  }\n')).toMatch(/label: t\('git\.fileMenu\.history'\), disabled: noCommit,/)
    })

    it('keeps a compare across reads while both commits are there', () => {
      expect(cut('const load = ', 'const loadMore')).toMatch(/cur\?\.kind === 'compare' && known\(h, cur\.from\) && known\(h, cur\.to\)/)
      expect(cut('const refresh = ', 'useEffect(() => {')).toMatch(/cur\?\.kind === 'compare'/)
    })
  })

  describe('blame (G5c)', () => {
    const cut = (from: string, to: string): string => {
      const at = src.indexOf(from)
      expect(at, from).toBeGreaterThan(-1)
      return src.slice(at, src.indexOf(to, at + from.length))
    }

    it('switches to the repository a blame asks about, keeping a project work tree a project one', () => {
      const sw = cut('// A blame tab asks about', '\n  }, [panelAsk')
      expect(sw).toMatch(/if \(panelAsk === null \|\| sameRoot\(panelAsk\.root, root\)\) return/)
      expect(sw).toMatch(/choose\(r, sameRoot\(r, projectTop\) \|\| workTrees\.some\(\(w\) => sameRoot\(w\.path, r\)\) \? 'project' : 'opened'\)/)
    })

    it('hands the ask to the repository view of its root only', () => {
      expect(src).toMatch(/ask=\{panelAsk !== null && sameRoot\(panelAsk\.root, root\) \? panelAsk : null\}\s*onAskDone=\{onAskDone\}/)
    })

    it('answers an ask once: a commit revealed, the uncommitted changes, or a file history', () => {
      const h = cut('// An ask from a blame tab', '\n  }, [ask?.n])')
      expect(h).toMatch(/if \(ask\.kind === 'commit'\) revealCommit\(ask\.hash\)/)
      expect(h).toMatch(/else if \(ask\.kind === 'working'\) \{\s*leaveList\(\)\s*setSel\(\{ kind: 'working' \}\)/)
      expect(h).toMatch(/else openHistory\(ask\.path\)/)
      expect(h).toContain('onAskDone(ask.n)')
    })

    it('reveals a commit by reading pages, and widens to all branches for this once when the current branch ends without it', () => {
      const rv = cut('const revealCommit = ', '\n  }\n')
      expect(rv).toMatch(/const n = \+\+revealToken\.current/)
      expect(rv).toContain('leaveList(true)')
      // A newer click stops an older search, and an older one never widens after it
      expect(rv).toMatch(/const mine = \(\): boolean => n === revealToken\.current/)
      expect(rv).toMatch(/await seek\(g, hash, mine\)/)
      expect(rv).toMatch(/if \(g !== gen\.current \|\| !mine\(\) \|\| histRef\.current\.rows\.some\(\(r\) => r\.hash === hash\)\) return/)
      // Widened without remembering it: the person never chose all branches
      expect(rv).toMatch(/if \(scopeRef\.current === 'current'\) \{\s*pendingReveal\.current = \{ hash, n \}\s*setScope\('all'\)\s*\} else notInHistory\(\)/)
      expect(rv).not.toContain('chooseScope')
    })

    it('a stash blame line selects the stash, and a commit no history holds says so and puts the scope back', () => {
      const rv = cut('const revealCommit = ', '\n  }\n')
      expect(rv).toMatch(/const stash = refsRef\.current\?\.stashes\.find\(\(s\) => s\.hash === hash\)/)
      expect(rv).toMatch(/if \(stash\) \{\s*leaveList\(\)\s*setSel\(\{ kind: 'stash', ref: stash\.ref, hash \}\)\s*return\s*\}/)
      const ni = cut('const notInHistory = ', '\n  }\n')
      expect(ni).toContain("toast.info(t('git.blame.notInHistory'))")
      expect(ni).toMatch(/if \(widened\) setScope\('current'\)/)
      // After the widened history is read, the reveal looks again, and only if no newer one came
      const ld = cut('const load = (): void => {', '\n  // eslint-disable-next-line react-hooks/exhaustive-deps\n  useEffect(load')
      expect(ld).toMatch(/const rv = pendingReveal\.current\s*pendingReveal\.current = null\s*if \(rv !== null && rv\.n === revealToken\.current\) \{\s*await seek\(g, rv\.hash, \(\) => rv\.n === revealToken\.current\)/)
      expect(ld).toMatch(/if \(g === gen\.current && rv\.n === revealToken\.current && !histRef\.current\.rows\.some\(\(r\) => r\.hash === rv\.hash\)\) notInHistory\(true\)/)
    })

    it('seeks with pages as large as a read takes, and stops when told', () => {
      const sk = cut('async function seek(', '\n  }\n')
      expect(sk).toMatch(/async function seek\(g: number, hash: string, live: \(\) => boolean = \(\) => true\): Promise<void>/)
      expect(sk).toMatch(/while \(!h\.rows\.some\(\(r\) => r\.hash === hash\) && h\.more && live\(\)\)/)
      expect(sk).toMatch(/window\.api\.gitPanel\.log\(root, \{ skip: h\.rows\.length, scope: scopeRef\.current, count: GIT_LOG_MAX_COUNT \}\)/)
    })

    it('reads the repository before it answers an ask: the load effect is declared above the ask effect', () => {
      // A job queued by the ask under an older generation would be dropped without a word if load ran after it
      expect(src.indexOf('useEffect(load, [root, scope])')).toBeGreaterThan(-1)
      expect(src.indexOf('useEffect(load, [root, scope])')).toBeLessThan(src.indexOf('// An ask from a blame tab'))
    })

    it('offers Blame in the file menu, off for a file the side does not have or before the first commit', () => {
      const menu = cut('const openFileMenu = ', '\n  }\n')
      expect(menu).toMatch(/label: t\('git\.fileMenu\.blame'\), disabled: blame === null, onSelect: \(\) => blame && onOpenBlame\(blame\)/)
      expect(src).toMatch(/const blameAt = \(rev: string \| 'working', path: string, gone: boolean\): GitBlameTarget \| null => \(gone \|\| noCommit \? null : \{ root, rev, path \}\)/)
      expect(src).toMatch(/blameAt\(detail\.hash, f\.path, f\.status === 'deleted'\)/)
      expect(src).toMatch(/blameAt\(commit, f\.path, f\.status === 'deleted'\)/)
      expect(src).toMatch(/blameAt\(shown\.to, f\.path, f\.status === 'deleted'\)/)
      // A work tree blame reads the work tree file: a staged row whose file is gone from it has nothing to blame
      expect(src).toMatch(/blameAt\('working', e\.path, e\.worktree === 'deleted' \|\| \(side === 'staged' \? e\.index === 'deleted' : e\.worktree === 'untracked'\)\)/)
      // Each doc comment sits on its own function
      expect(src).toMatch(/\/\*\* A file row's right-click menu \(design §10\): its diff, its history or its blame\. \*\/\n  const openFileMenu = /)
    })
  })

  describe('interactive rebase (G5d)', () => {
    it('offers it from a history row of a branch and opens the dialog on that commit', () => {
      expect(src).toContain("interactiveRebase: 'git.menu.interactiveRebase'")
      expect(src).toMatch(/if \(action === 'interactiveRebase'\) setDialog\(\{ kind: 'irebase', base: hash, moved: 0 \}\)/)
      expect(src).toMatch(/rowMenu\(hash, \{ head: status\?\.head \?\? null, busy: operation !== null \|\| noCommit, branch: \(status\?\.branch \?\? null\) !== null, compareWith \}\)/)
    })

    it('draws the dialog with the folder agents and runs the rebase it makes as a write', () => {
      expect(src).toMatch(/dialog\?\.kind === 'irebase' && \(\s*<GitRebaseDialog\s+root=\{root\}\s+base=\{dialog\.base\}\s+agents=\{agents\}/)
      expect(src).toMatch(/const answer = await write\(\(\) => window\.api\.gitPanel\.interactiveRebase\(root, req\), \{ quiet: \['moved'\] \}\)/)
    })

    it('keeps the dialog open while git runs, and after a moved answer, so the person loses no edit', () => {
      expect(src).toMatch(/moved=\{dialog\.moved\}\s+busy=\{writing\}/)
      expect(src).toMatch(/setDialog\(\(d\) => \(d\?\.kind !== 'irebase' \? d : !answer\.ok && answer\.reason === 'moved' \? \{ \.\.\.d, moved: d\.moved \+ 1 \} : null\)\)/)
      expect(src).toMatch(/if \(!answer\.ok && answer\.reason !== 'cancelled' && !\(o\.quiet\?\.includes\(answer\.reason\) \?\? false\)\)/)
      expect(src).toMatch(/return answer\n  \}/)
    })
  })

  describe('remotes (G5e)', () => {
    it('adds a remote from the + on the 원격 heading, through its dialog, as a write', () => {
      expect(src).toMatch(/onAddRemote=\{\(\) => setDialog\(\{ kind: 'remote' \}\)\}/)
      expect(src).toMatch(/dialog\?\.kind === 'remote' && \(\s*<GitRemoteDialog\s+taken=\{remoteNames\}/)
      expect(src).toMatch(/void write\(\(\) => window\.api\.gitPanel\.addRemote\(root, req\)\)/)
    })

    it('labels the remote menu and marks only 삭제 as dangerous', () => {
      for (const [k, v] of [['fetchRemote', 'git.menu.fetchRemote'], ['renameRemote', 'git.menu.renameRemote'], ['removeRemote', 'git.menu.removeRemote']]) expect(src).toContain(`${k}: '${v}'`)
      expect(src).toMatch(/danger: e\.action === 'delete' \|\| e\.action === 'deleteRemote' \|\| e\.action === 'dropStash' \|\| e\.action === 'removeRemote'/)
    })

    it('fetches one remote with the remembered prune choice, shown and cancelled as Fetch is', () => {
      expect(src).toMatch(/if \(e\.action === 'fetchRemote'\) void fetchOne\(item\.name\)/)
      expect(src).toMatch(/onFetching\(true\)\s+try \{\s+await write\(\(\) => window\.api\.gitPanel\.fetch\(root, \{ prune: savedPrune\(\), remote \}\)\)\s+\} finally \{\s+onFetching\(false\)/)
    })

    it('renames a remote with the name question a branch rename uses, opened on the old name', () => {
      expect(src).toMatch(/title: t\('git\.remote\.renameTitle'\),\s+body: t\('git\.remote\.renameBody', \{ name \}\),\s+input: \{ label: t\('git\.remote\.name'\), maxLength: 255, initial: name, check: nameCheck\('git\.remote\.badName'\) \}/)
      expect(src).toMatch(/if \(to === null \|\| to === '' \|\| to === name\) return\s+await write\(\(\) => window\.api\.gitPanel\.renameRemote\(root, \{ from: name, to \}\)\)/)
    })

    it('asks before removing a remote, naming it and its URL, with Cancel holding the focus', () => {
      expect(src).toMatch(/title: t\('git\.remote\.removeTitle'\),\s+body: t\('git\.remote\.removeBody', \{ name \}\),\s+code: url === null \? name : `\$\{name\}  \$\{url\}`,\s+confirmLabel: t\('git\.confirm\.delete'\),\s+cancelFocus: true/)
      expect(src).toMatch(/if \(ok\) await write\(\(\) => window\.api\.gitPanel\.removeRemote\(root, name\)\)/)
    })
  })

  describe('submodules (G5e)', () => {
    it('reads the submodules with the refs and hands them to the sidebar', () => {
      expect(src).toMatch(/window\.api\.gitPanel\.submodules\(root\)/)
      expect(src).toMatch(/submodules=\{submodules\}\s+onOpenSubmodule=\{\(s\) => void openSubmoduleRow\(s\)\}/)
    })

    it('updates one after asking past the agent sessions, as a write', () => {
      expect(src).toMatch(/const updateSubmoduleRow = async \(s: GitSubmodule\): Promise<void> => \{\s+if \(!\(await askPastAgents\(agents, t, 'git\.agent\.askFiles'\)\)\) return\s+await write\(\(\) => window\.api\.gitPanel\.updateSubmodule\(root, s\.path\)\)/)
    })

    it('opens one through the outer panel, as an opened repository', () => {
      expect(src).toMatch(/const opened = await window\.api\.gitPanel\.openSubmodule\(root, s\.path\)\.catch\(\(\) => null\)\s+if \(opened !== null\) onOpenRepo\(opened\.root\)/)
      expect(src).toMatch(/onOpenRepo=\{\(r\) => void choose\(r, 'opened'\)\}/)
    })

    it('labels the menu, keeps a disabled entry off and copies the path as git lists it', () => {
      for (const [k, v] of [['updateSubmodule', 'git.menu.updateSubmodule'], ['openSubmodule', 'git.menu.openSubmodule'], ['copySubmodulePath', 'git.menu.copySubmodulePath']]) expect(src).toContain(`${k}: '${v}'`)
      expect(src).toMatch(/disabled: e\.disabled === true/)
      expect(src).toMatch(/if \(e\.action === 'copySubmodulePath'\) window\.api\.clipboard\.writeText\(item\.sub\.path\)/)
    })
  })

  describe('git-flow (G5e)', () => {
    it('draws the Git-flow button after 태그, off with no commit, a running write or an operation', () => {
      expect(src).toMatch(/disabled=\{root === null \|\| running !== null \|\| info\.noCommit \|\| info\.operation\} onClick=\{\(e\) => openFlow\(e\.currentTarget\)\}>\s*<GitFork size=\{14\} \/>\s*\{t\('git\.toolbar\.flow'\)\}/)
      expect(src.indexOf("t('git.toolbar.tag')")).toBeLessThan(src.indexOf("t('git.toolbar.flow')"))
    })

    it('opens the menu under the button from the flow state read when pressed', () => {
      expect(src).toMatch(/setFlowAt\(\{ x: r\.left, y: r\.bottom \+ 2 \}\)\s+ask\('flow'\)/)
      expect(src).toMatch(/const state = await window\.api\.gitPanel\.flow\(root\)\.catch\(\(\) => null\)/)
      expect(src).toMatch(/flowMenu\(state, status\?\.branch \?\? null, running !== null \|\| operation !== null\)/)
      expect(src).toMatch(/if \(asks\.flow !== was\.flow\) void openFlowMenu\(\)/)
    })

    it('asks past the agent sessions before a start and a resume; the finish dialog names them inside instead', () => {
      expect(src).toMatch(/const startFlowNamed = async \(kind: GitFlowKind, name: string\): Promise<void> => \{\s+if \(!\(await askPastAgents\(agents, t, 'git\.agent\.askCheckout'\)\)\) return/)
      expect(src).toMatch(/const resumeFlow = async \(finish: GitFlowFinish\): Promise<void> => \{\s+if \(!\(await askPastAgents\(agents, t, 'git\.agent\.askCheckout'\)\)\) return\s+await runFinish\(finish, true\)/)
      expect(src).toMatch(/<GitFlowFinishDialog\s+finish=\{dialog\.finish\}\s+config=\{dialog\.config\}\s+agentLines=\{discardFooter\(agents, t\)\}/)
    })

    it('says how to go on when a finish stops on conflicts, and names a tag already taken, saying on a resume that the merges stay', () => {
      expect(src).toMatch(/const answer = await write\(\(\) => window\.api\.gitPanel\.finishFlow\(root, finish\), \{ quiet: \['exists'\], noRetryAfterRefusal: true \}\)/)
      expect(src).toMatch(/if \(!answer\.ok && answer\.reason === 'conflicts'\) toast\.info\(t\('git\.flow\.stopped'\)\)/)
      expect(src).toMatch(/if \(!answer\.ok && answer\.reason === 'exists'\) toast\.info\(t\(resuming \? 'git\.flow\.tagExistsResume' : 'git\.flow\.tagExists', \{ tag: finish\.tag \}\)\)/)
    })

    it('offers no 다시 시도 on a flow write git refused: a retry would find the repository moved or repeat the refusal', () => {
      expect(src).toMatch(/write\(\(\) => window\.api\.gitPanel\.startFlow\(root, \{ kind, name \}\), \{ noRetryAfterRefusal: true \}\)/)
      expect(src).toMatch(/write\(\(\) => window\.api\.gitPanel\.setupFlow\(root, cfg\), \{ noRetryAfterRefusal: true \}\)/)
      expect(src).toMatch(/write\(\(\) => window\.api\.gitPanel\.forgetFlow\(root\), \{ noRetryAfterRefusal: true \}\)/)
    })

    it('reminds of a stopped finish after 계속 ends the merge, and after 중단, as the toast at the stop may be gone', () => {
      expect(src).toMatch(/const answer = await write\(\(\) => window\.api\.gitPanel\.continueOperation\(root, kind\)\)\s+if \(answer\.ok\) void remindFlow\('git\.flow\.resumeNow'\)/)
      expect(src).toMatch(/const answer = await write\(\(\) => window\.api\.gitPanel\.abortOperation\(root, kind\)\)\s+if \(answer\.ok\) void remindFlow\('git\.flow\.stillPending'\)/)
      expect(src).toMatch(/if \(state\?\.config && state\.pending\) toast\.info\(t\(key, \{ branch: `\$\{state\.config\[state\.pending\.kind\]\}\$\{state\.pending\.name\}` \}\)\)/)
    })

    it('starts the setup from the settings git holds and tells it the remotes', () => {
      expect(src).toMatch(/onSelect: \(\) => setDialog\(\{ kind: 'flowSetup', found: state\.found \}\)/)
      expect(src).toMatch(/<GitFlowSetupDialog\s+branches=\{refs\?\.branches\.map\(\(b\) => b\.name\) \?\? \[\]\}\s+remotes=\{refs\?\.remotes \?\? \[\]\}\s+current=\{status\?\.branch \?\? null\}\s+found=\{dialog\.found\}/)
    })

    it('shows the flow writes as running', () => {
      expect(src).toContain("flow: 'git.write.running.flow'")
    })
  })

  it('keeps every toolbar button on one line while a write runs: the search box gives way, then the running line', () => {
    const css = readFileSync(path.join(__dirname, '..', '..', 'styles.css'), 'utf8')
    const rule = (sel: string): string => css.match(new RegExp('^' + sel.replace(/[.]/g, '[.]') + ' [{]([^}]*)[}]', 'm'))?.[1] ?? ''
    expect(rule('.git-tool')).toMatch(/flex: none;/)
    expect(rule('.git-tool')).toMatch(/white-space: nowrap;/)
    expect(rule('.git-toolbar-running')).toMatch(/min-width: 0;/)
    expect(rule('.git-toolbar-running-text')).toMatch(/white-space: nowrap;/)
    expect(rule('.git-toolbar-running-text')).toMatch(/text-overflow: ellipsis;/)
    expect(src).toContain('<span className="git-toolbar-running-text">{t(RUNNING[running])}</span>')
    expect(rule('.git-picker')).toMatch(/flex: none;/)
  })

  // Task 3 review of the explorer picker, the same defect here: an older answer to the opened list arriving after a
  // newer one (× then the picker opened again) put back the repository just taken off
  it('keeps only the answer to the latest opened-list request, and reads the list again after a refused forget', () => {
    const load = src.slice(src.indexOf('const loadOpened = useCallback('), src.indexOf('useEffect(loadOpened, [loadOpened])'))
    expect(src).toContain('const openedSeq = useRef(0)')
    expect(load).toMatch(/const seq = \+\+openedSeq\.current/)
    expect(load).toMatch(/if \(seq === openedSeq\.current\) setOpened\(o\)/)
    expect(load).toMatch(/if \(seq === openedSeq\.current\) setOpened\(\[\]\)/)
    expect(src).toMatch(/window\.api\.gitPanel\.forget\(r\)\.then\(loadOpened, loadOpened\)/)
  })

  // Final review M4: choosing an opened repository marks it used; a refused mark was swallowed, so the list was not read
  // again. It is now, as after a refused forget
  it('reads the opened list again after a refused mark of a chosen repository as used', () => {
    const choose = src.slice(src.indexOf('const choose = (r: string, source:'), src.indexOf('const forget = (r: string)'))
    expect(choose).toMatch(/if \(source === 'opened'\) void window\.api\.gitPanel\.use\(r\)\.then\(loadOpened, loadOpened\)/)
    expect(choose).not.toContain('() => undefined')
  })
})

// Server Git writes (design Part 2): the commit box takes its calls; the local panel gives it main's, as it always ran them
describe('GitPanel commit box calls', () => {
  it("the local panel gives the commit box main's calls", () => {
    const box = src.slice(src.indexOf('<CommitBox'), src.indexOf('/>', src.indexOf('<CommitBox')))
    expect(box).toContain('commit={(req) => window.api.gitPanel.commit(root, req)}')
    expect(box).toContain('amendInfo={() => window.api.gitPanel.amendInfo(root)}')
    expect(box).toContain('onPush=')
  })
})

