import { describe, it, expect } from 'vitest'
import { columns, displayWidth, humanFor, quietFor, shellOf, stateWord } from './cliHuman'
import { dataFor } from './cliOutput'
import { blockedAdvice } from './blockedScreen'
import { ACTION_PHRASES, COVERAGE_NOTE_PHRASES } from '../audit/phrases'
import type { AuditAction, CoverageNote } from '../audit/types'
import { SANDBOX_COVERAGE } from '../sandbox/coverage'
import type { MessageKey } from '../i18n'
import { en } from '../i18n/messages/en'

describe('stateWord', () => {
  // 순서가 뜻이다 — 멈춘 것이 결과보다 앞선다
  it('멈춘 것과 아직 시작하지 않은 것이 결과를 이긴다', () => {
    expect(stateWord({ pendingStart: true, outcome: 'running' })).toBe('PENDING')
    expect(stateWord({ paused: true, outcome: 'running' })).toBe('PAUSED')
    expect(stateWord({ paused: true, schedule: { kind: 'daily' } })).toBe('PAUSED')
  })

  // 계획 자신은 돌지 않는다 — 도는 것은 발화가 만든 회차다
  it('예약은 결과가 아니라 예약이다', () => {
    expect(stateWord({ schedule: { kind: 'daily' }, outcome: 'running' })).toBe('SCHEDULED')
  })

  it('사람을 기다리는 것이 결과보다 앞선다', () => {
    expect(stateWord({ questionsOpen: 1, outcome: 'running' })).toBe('WAITING')
  })

  it('나머지는 Task 에서 나온 결과다', () => {
    expect(stateWord({ outcome: 'running' })).toBe('RUNNING')
    // Headless runtime design call 3: a Run whose session waits on a person's screen; an open question still comes first
    expect(stateWord({ outcome: 'running', blocked: [{ reason: 'consent' }] })).toBe('BLOCKED')
    expect(stateWord({ outcome: 'running', questionsOpen: 1, blocked: [{ reason: 'consent' }] })).toBe('WAITING')
    expect(stateWord({ outcome: 'running', blocked: [] })).toBe('RUNNING')
    // A Job with no Run (jobs get, jobs list): not started, whether or not pendingStart is still set
    expect(stateWord({ outcome: 'pending' })).toBe('PENDING')
    expect(stateWord({ outcome: 'completed' })).toBe('COMPLETE')
    expect(stateWord({ outcome: 'failed' })).toBe('FAILED')
    expect(stateWord({})).toBe('-')
  })
})

describe('displayWidth', () => {
  // **length 를 쓰면 한글 목록의 칸이 어긋난다** — 이 저장소의 Job 이름이 대개 한글이다
  it('한글·한자는 두 칸이다', () => {
    expect(displayWidth('매일 점검')).toBe(9)
    expect('매일 점검'.length).toBe(5)
    expect(displayWidth('astera')).toBe(6)
    expect(displayWidth('漢字')).toBe(4)
  })

  // UTF-16 두 칸을 차지하면서 한 글자다 — 코드포인트로 돌지 않으면 네 칸으로 센다
  it('이모지도 두 칸이다', () => {
    expect(displayWidth(String.fromCodePoint(0x1f680))).toBe(2)
  })
})

describe('columns', () => {
  // 목록의 칸이 맞는지는 이 줄로 정해진다 — 한글과 영문이 섞인 것이 보통이다
  it('한글과 영문이 섞여도 맞는다', () => {
    const out = columns([['매일 점검', 'x'], ['job', 'y']])
    expect(out).toBe(['매일 점검  x', 'job        y'].join('\n'))
  })

  it('칸을 맞춘다', () => {
    expect(columns([['a', 'xx'], ['bbb', 'y']])).toBe('a    xx\nbbb  y')
  })

  // 눈에 보이지 않는 공백이 줄 끝에 남으면 복사한 값이 조용히 달라진다
  it('마지막 칸은 채우지 않는다', () => {
    const out = columns([['a', 'long value'], ['b', 'x']])
    expect(out.split('\n').every((l) => l === l.trimEnd())).toBe(true)
  })

  it('빈 목록은 빈 글이다', () => {
    expect(columns([])).toBe('')
  })
})

describe('humanFor', () => {
  // Remote short resources design §5.5: the mockup's four lines
  // Remote update design §6: the mockup's lines
  // Remote logs and diagnosis design §5.8
  describe('runtime-logs and runtime-diagnose', () => {
    it('a log is its lines, and a list its columns', () => {
      expect(humanFor('runtime-logs', { name: 'host', text: 'a\nb\n', lines: 2 })).toBe('a\nb')
      expect(humanFor('runtime-logs', { name: 'host', text: '', lines: 0 })).toBe('nothing was written to it')
      expect(humanFor('runtime-logs', { name: 'host', text: 'a\n', lines: 1, unchecked: ['Slack'] })).toBe('a\n(could not be read, so not looked for in these lines: the secrets of Slack)')
      const list = { logs: [{ name: 'host', group: 'astera', label: null, size: 2_097_152, at: '2026-12-26T05:00:00.000Z' }, { name: 'lsp:typescript-0a1b2c3d', group: 'lsp', label: 'typescript · promo', size: 900, at: 'nonsense' }], total: 2_098_052 }
      const lines = humanFor('runtime-logs', list)?.split('\n') ?? []
      expect(lines[0]).toMatch(/^host {24}2\.0 MB {2,}\S/)
      expect(lines[1]).toBe('lsp:typescript-0a1b2c3d     900 B       nonsense   typescript · promo')
      expect(humanFor('runtime-logs', { logs: [], total: 0 })).toBe('no log yet')
    })
    it('a diagnostic file is where it is and what is not in it', () => {
      expect(humanFor('runtime-diagnose', { file: '/home/u/a.zip', size: 421_888, leftOut: ['3 review transcripts, 1 MB: conversations and code'], madeBy: 'command line', why: 'no Host is running' })?.split('\n')).toEqual([
        'wrote /home/u/a.zip (412 KB)',
        'made by this command: no Host is running',
        'not in it, or not all of it:',
        '  3 review transcripts, 1 MB: conversations and code'
      ])
      expect(humanFor('runtime-diagnose', { file: 'a.zip', size: 900, leftOut: [], madeBy: 'host' })).toBe('wrote a.zip (900 B)')
      // With --stdout the answer is the file itself: no text stands for it
      expect(humanFor('runtime-diagnose', { name: 'a.zip', size: 1, sha256: 'x', base64: 'eA==', leftOut: [] })).toBeNull()
    })
  })

  describe('runtime-update and runtime-restore', () => {
    const waiting = { state: 'waiting', installed: '1.6.0', running: '1.5.12', working: [], counts: { job: 1, session: 0, run: 1 }, more: 0, ends: { sessions: 2, terminals: 1, coordinated: 0 } }

    it('a wait says what it waits for and what ends', () => {
      expect(humanFor('runtime-update', waiting)?.split('\n')).toEqual([
        'installed     1.6.0',
        'running       1.5.12',
        'waiting for   1 job, 1 run',
        'ends          2 idle sessions, 1 terminal',
        'new Job work starts on 1.6.0'
      ])
      expect(humanFor('runtime-update', { ...waiting, ends: { sessions: 0, terminals: 0, coordinated: 2 } })).toContain('ends          2 coordinators (start them again after it)')
      expect(humanFor('runtime-update', { ...waiting, ends: { sessions: 0, terminals: 0, coordinated: 0 } })).not.toContain('ends')
    })

    it('says that it changed, that nothing changes, and that no Host runs', () => {
      expect(humanFor('runtime-update', { state: 'changed', installed: '1.6.0', running: '1.6.0' })).toBe('changed to 1.6.0')
      expect(humanFor('runtime-update', { state: 'none', installed: '1.6.0', running: '1.5.12' })).toBe('not changing; 1.5.12 goes on running')
      expect(humanFor('runtime-update', { state: 'none', installed: '1.6.0', host: 'not running' })).toBe('no Host is running; the next one is 1.6.0')
    })

    it('lists the copies in columns, and says what a restore did', () => {
      const copies = [
        { name: '2026-12-26-0410', writtenBy: '1.5.12', madeFor: 'before 1.6.0', at: 'x' },
        { name: '2026-12-01-0900-2', writtenBy: null, madeFor: 'before a restore', at: 'x' }
      ]
      expect(humanFor('runtime-restore', { copies })?.split('\n')).toEqual([
        '2026-12-26-0410     before 1.6.0       written by 1.5.12',
        '2026-12-01-0900-2   before a restore   written by an earlier version'
      ])
      expect(humanFor('runtime-restore', { copies: [{ ...copies[0], without: ['orch/continuity.sqlite'] }] })).toMatch(/written by 1\.5\.12, without orch\/continuity\.sqlite$/)
      expect(humanFor('runtime-restore', { restored: 'a', writtenBy: '1.5.12', keptAs: 'b', without: ['orch/continuity.sqlite'], notUndone: 'x' })).toContain('without       orch/continuity.sqlite, which stays as it is')
      expect(humanFor('runtime-restore', { copies: [] })).toBe('no copy yet: one is made the first time a newer version starts')
      expect(humanFor('runtime-restore', { restored: 'a', writtenBy: '1.5.12', keptAs: 'b', notUndone: 'work folders stay' })?.split('\n')).toEqual([
        'put back      a, written by 1.5.12',
        'kept          what was there, as b',
        'not undone    work folders stay',
        'start it with `astera runtime start`, or `systemctl --user start astera-runtime` for the service'
      ])
    })
  })

  describe('runtime-limits', () => {
    const GIB = 1024 ** 3
    const limits = { jobWorkers: 6, freeDiskGb: 5, freeMemoryPercent: 5 }

    it('the three limits and what waits now, with the reason and its figure', () => {
      const text = humanFor('runtime-limits', { limits, enabled: true, waiting: { n: 3, hold: { why: 'disk', free: 3 * GIB, keep: 5 * GIB } } })
      expect(text?.split('\n')).toEqual(['job workers at once   6', 'free disk kept        5 GB', 'free memory kept      5%', 'waiting now           3 (disk: 3 GB free)'])
    })

    it('each reason in its own words, and a plain count with none', () => {
      const last = (waiting: unknown): string | undefined => humanFor('runtime-limits', { limits, enabled: true, waiting })?.split('\n').at(-1)
      expect(last({ n: 2, hold: { why: 'memory', total: 16 * GIB, available: 0.6 * GIB, keepPercent: 5 } })).toBe('waiting now           2 (memory: 15.4 of 16 GB in use)')
      expect(last({ n: 4, hold: { why: 'limit', limit: 6, open: 6 } })).toBe('waiting now           4 (limit: 6 of 6)')
      expect(last({ n: 0, hold: null })).toBe('waiting now           0')
      expect(last({ n: 0, hold: { why: 'disk', free: 3 * GIB, keep: 5 * GIB } })).toBe('waiting now           0 (disk: 3 GB free)')
      expect(last({ n: 1, hold: { why: 'weather' } })).toBe('waiting now           1')
    })

    it('no waiting line when no Host said, zero reads as never waiting, and a change says whether a Host took it', () => {
      expect(humanFor('runtime-limits', { limits, enabled: true })?.split('\n')).toEqual(['job workers at once   6', 'free disk kept        5 GB', 'free memory kept      5%'])
      expect(humanFor('runtime-limits', { limits: { jobWorkers: 4, freeDiskGb: 0, freeMemoryPercent: 0 }, enabled: true, host: 'running' })?.split('\n')).toEqual([
        'job workers at once   4',
        'free disk kept        0 GB (never waits for disk)',
        'free memory kept      0% (never waits for memory)',
        'the running Host read them'
      ])
      expect(humanFor('runtime-limits', { limits, enabled: true, host: 'not running' })?.split('\n').at(-1)).toBe('no Host is running; the next one reads them')
    })

    it('says the limits are not in force while Remote is off', () => {
      expect(humanFor('runtime-limits', { limits, enabled: false })?.split('\n').at(-1)).toBe('Remote Runtime is off: the limits apply only while other computers may connect (astera runtime start)')
    })

    it('a body it cannot read keeps the envelope', () => {
      expect(humanFor('runtime-limits', { limits: { jobWorkers: 'six' } })).toBeNull()
      expect(humanFor('runtime-limits', {})).toBeNull()
    })
  })

  it('runtime-status: the Runtime lines, then one line per check, with a fix: line under each warn and fail', () => {
    const text = humanFor('runtime-status', {
      enabled: true,
      listen: '127.0.0.1',
      port: 47831,
      host: 'running',
      gateway: { state: 'ready' },
      clients: [],
      install: { kind: 'host-package', version: '1.5.11', node: '24.15.0', arch: 'x64' },
      checks: [
        { id: 'terminal', status: 'ok', message: 'm1' },
        { id: 'settings', status: 'warn', message: 'm2', fix: 'f2' },
        { id: 'accounts', status: 'fail', message: 'm3', fix: 'f3' },
        { id: 'desk', status: 'skipped', message: 'm4' }
      ]
    })
    expect(text?.split('\n')).toEqual([
      'remote: on, listening on 127.0.0.1:47831',
      'host: running, gateway ready',
      'clients: none paired',
      'install: host-package 1.5.11 (node 24.15.0, x64)',
      'ok       terminal  m1',
      'warn     settings  m2',
      '                   fix: f2',
      'fail     accounts  m3',
      '                   fix: f3',
      'skipped  desk      m4'
    ])
  })

  // Final review: the Runtime's own fields come before the checks (design §4, "after the existing fields"), so a Gateway
  // that failed says why, and the fingerprint, the paired clients and the health counters stay in view.
  it('runtime-status keeps the Runtime fields: identity, a failed Gateway with its reason, clients, health', () => {
    const text = humanFor('runtime-status', {
      enabled: true,
      listen: '0.0.0.0',
      port: 47831,
      runtimeId: 'rt_1',
      displayName: 'build-box',
      fingerprint: 'FP1',
      host: 'running',
      gateway: { state: 'failed', code: 'BIND_IN_USE', message: '0.0.0.0:47831 is in use' },
      clients: [{ id: 'c1', name: 'laptop' }, { id: 'c2' }],
      health: { burnedCodes: 2, unsavedRevocations: ['c9'] },
      pairings: [{ code: 'x' }],
      install: { kind: 'host-package', version: '1.5.11', node: '24.15.0', arch: 'x64' },
      checks: []
    })
    expect(text?.split('\n')).toEqual([
      'remote: on, listening on 0.0.0.0:47831',
      'runtime: build-box (rt_1), fingerprint FP1',
      'host: running, gateway failed: BIND_IN_USE: 0.0.0.0:47831 is in use',
      'clients: laptop, c2',
      'pairing codes waiting: 1',
      'health: 2 burned codes, 1 unsaved revocation',
      'install: host-package 1.5.11 (node 24.15.0, x64)'
    ])
  })

  it('runtime-status with Remote off says off alone, and an unreadable identity says so', () => {
    const text = humanFor('runtime-status', {
      enabled: false,
      listen: '127.0.0.1',
      port: 47831,
      identityError: 'identity.json is not JSON',
      host: 'not running',
      checks: []
    })
    expect(text?.split('\n')).toEqual(['remote: off', 'runtime: the identity cannot be read: identity.json is not JSON', 'host: not running'])
  })

  // Remote status design §7.10
  it('runtime-status of a Runtime that was shut down says so, and what turns it on', () => {
    const text = humanFor('runtime-status', { enabled: true, shutDown: true, listen: '100.64.0.5', port: 47831, host: 'not running', checks: [] })
    expect(text?.split('\n')).toEqual([
      'remote: on, listening on 100.64.0.5:47831',
      'shut down: nothing connects and the service starts no Host until `astera runtime start`',
      'host: not running'
    ])
    expect(humanFor('runtime-status', { enabled: true, listen: '100.64.0.5', port: 47831, host: 'not running', checks: [] })).not.toContain('shut down')
  })

  // Mobile M1 design §5: the port is open for phones, which "off" alone would hide
  it('runtime-status says that phones are let in, with Remote off or on', () => {
    const at = { listen: '127.0.0.1', phonesListen: ['192.168.0.10', '100.64.0.5'], port: 47831, host: 'running', phones: true, checks: [] }
    expect(humanFor('runtime-status', { enabled: false, ...at })?.split('\n')).toEqual(['remote: off for computers; phones connect at 192.168.0.10:47831, 100.64.0.5:47831', 'host: running'])
    expect(humanFor('runtime-status', { enabled: true, ...at })?.split('\n')[0]).toBe('remote: on, listening on 127.0.0.1:47831; phones connect at 192.168.0.10:47831, 100.64.0.5:47831')
  })

  it('runtime-status from an older body with no checks keeps the envelope', () => {
    expect(humanFor('runtime-status', { enabled: false, host: 'not running' })).toBeNull()
  })

  it('jobs list 는 상태를 맨 앞에 둔다', () => {
    const out = humanFor('jobs-list', {
      jobs: [
        { id: 'job_1', objective: '인증 손보기', outcome: 'running', progress: { done: 3, total: 7 } },
        { id: 'job_2', objective: '결제 이전', outcome: 'running', questionsOpen: 1 },
        { id: 'job_3', objective: '이름 바꾸기', outcome: 'completed', progress: { done: 5, total: 5 } }
      ]
    })
    expect(out).toBe(
      [
        'RUNNING   job_1  인증 손보기  3/7',
        'WAITING   job_2  결제 이전    1 question',
        'COMPLETE  job_3  이름 바꾸기  5/5'
      ].join('\n')
    )
  })

  // Plugin 4d: a Job made from a ticket is named by the ticket's title, not by the objective Astera wrote
  it('jobs list names a Job made from a ticket by its title', () => {
    const out = humanFor('jobs-list', {
      jobs: [
        {
          id: 'job_1',
          objective: 'Resolve Linear ENG-101 (https://linear.app/acme/issue/ENG-101).\n\nThe following is the item’s content',
          outcome: 'pending',
          progress: { done: 0, total: 0 },
          source: { id: 'astera-linear-source', itemId: 'ENG-101', label: 'Linear ENG-101', title: 'Fix the login page on Safari' }
        }
      ]
    })
    expect(out).toBe('PENDING  job_1  Fix the login page on Safari  0/0')
  })

  // Lifecycle design §5: a scheduled Job that uses an archived profile waits, and the list says why ahead of its progress
  it('jobs list shows archived profile beside a scheduled Job', () => {
    const out = humanFor('jobs-list', {
      jobs: [
        { id: 'job_1', objective: 'nightly', outcome: 'pending', schedule: { kind: 'daily', time: '09:00' }, progress: { done: 0, total: 1 }, archivedProfiles: ['p1'] },
        { id: 'job_2', objective: 'weekly', outcome: 'pending', schedule: { kind: 'daily', time: '09:00' }, progress: { done: 0, total: 1 }, archivedProfiles: ['p1', 'p2'] }
      ]
    })
    expect(out).toBe(['SCHEDULED  job_1  nightly  archived profile: p1', 'SCHEDULED  job_2  weekly   archived profile: p1, p2'].join('\n'))
  })

  it('질문이 여럿이면 복수로 센다', () => {
    const out = humanFor('jobs-list', {
      jobs: [{ id: 'j', objective: 'o', outcome: 'running', questionsOpen: 3 }]
    })
    expect(out).toContain('3 questions')
  })

  it('runs list 는 번호를 싣는다', () => {
    const out = humanFor('runs-list', {
      runs: [{ id: 'run_1', jobId: 'job_1', ordinal: 3, outcome: 'completed', progress: { done: 2, total: 2 } }]
    })
    expect(out).toBe('COMPLETE  run_1  job_1  #3  2/2')
  })

  it('projects list 는 이름과 경로다', () => {
    expect(humanFor('projects-list', { projects: [{ id: 'p1', name: 'astera', path: 'D:/a' }] }))
      .toBe('p1  astera  D:/a')
  })

  // Plugin Phase 5 C6: what each plugin offers, so a person finds the plugin:<id> a Task's checks can name
  it('plugins list puts the status first in capitals, then the id, the version, the trust level, what was granted and what it offers', () => {
    expect(
      humanFor('plugins-list', {
        plugins: [
          { id: '@acme/astera-jira', version: '1.0.0', status: 'stopped', trust: 'trusted', permissions: ['jobs.read', 'jobs.create'], capabilities: ['completion-check'] },
          { id: 'astera-hello', version: '0.1.0', status: 'incompatible', permissions: [], capabilities: ['event', 'job-source'], reason: 'this Astera does not run event plugins yet' },
          { id: 'hello-panel', version: '0.1.0', status: 'ready', trust: 'restricted-ui', permissions: ['panels.register'] },
          { id: 'dusk-theme', version: '1.0.0', status: 'ready', trust: 'declarative', permissions: ['themes.register'] }
        ]
      })
    ).toBe(
      [
        'STOPPED       @acme/astera-jira  1.0.0  trusted        jobs.read,jobs.create  completion-check',
        `INCOMPATIBLE  astera-hello       0.1.0  trusted        -${' '.repeat(22)}event,job-source  this Astera does not run event plugins yet`,
        `READY         hello-panel        0.1.0  restricted-ui  panels.register${' '.repeat(8)}-`,
        `READY         dusk-theme         1.0.0  declarative    themes.register${' '.repeat(8)}-`
      ].join('\n')
    )
  })

  // Screen check of the Phase 2 gate: an empty list printed nothing at all
  it('plugins list says when nothing is installed', () => {
    expect(humanFor('plugins-list', { plugins: [] })).toBe('no plugins installed')
  })

  // Agent Profiles design §6: a row per profile, its state first as plugins list does, then its id, name, permission,
  // sandbox switch (sandbox design §6; a profile from a Host before it reads as off) and accounts in order
  it('agent-profiles list is a row per profile, and one profile is its fields', () => {
    expect(
      humanFor('agent-profiles-list', {
        profiles: [
          { id: 'ap_1', name: 'Reviewer', status: 'active', accountIds: ['acc_a', 'acc_b'], mcpExclude: [], permission: 'ask', sandbox: true },
          { id: 'ap_2', name: 'Night', status: 'archived', accountIds: [], mcpExclude: ['m'], permission: 'inherit', sandbox: false },
          { id: 'ap_3', name: 'Old', status: 'active', accountIds: ['acc_a'], mcpExclude: [], permission: 'bypass' }
        ]
      })
    ).toBe(
      [
        'ACTIVE    ap_1  Reviewer  ask      on   acc_a,acc_b',
        'ARCHIVED  ap_2  Night     inherit  off  -',
        'ACTIVE    ap_3  Old       bypass   off  acc_a'
      ].join(String.fromCharCode(10))
    )
    expect(humanFor('agent-profiles-show', { id: 'ap_1', name: 'Reviewer' })).toContain('Reviewer')
    expect(humanFor('agent-profiles-delete', { id: 'ap_1', name: 'Reviewer', deleted: true })).toContain('ap_1')
  })

  it('prints one line a model profile, with archived ones marked', () => {
    const p = (name: string, status: string) => ({ name, status, modelProviderId: 'ollama', modelId: 'qwen3:4b', endpoint: { baseUrl: 'http://127.0.0.1:11434' } })
    expect(humanFor('model-profiles-list', { profiles: [p('Qwen', 'active'), p('Old', 'archived')], allowedEndpoints: [] })).toBe(
      ['Qwen  ollama · qwen3:4b · http://127.0.0.1:11434', 'Old  ollama · qwen3:4b · http://127.0.0.1:11434  [archived]'].join(String.fromCharCode(10))
    )
  })

  // Phase 3 Part 1: what a repair request did, or would do
  it('tasks repair says the attempt it opened, or how the Task would take one', () => {
    expect(humanFor('tasks-repair', { taskId: 't1', via: 'reopen', repairDispatchId: 'dsp_2', asked: 3 })).toBe('asked task t1 to fix 3 findings (attempt dsp_2)')
    expect(humanFor('tasks-repair', { taskId: 't1', via: 'reopen', repairDispatchId: 'dsp_2', asked: 1 })).toBe('asked task t1 to fix 1 finding (attempt dsp_2)')
    expect(humanFor('tasks-repair', { taskId: 't1', via: 'failed' })).toBe('task t1 can take a repair: it failed')
    expect(humanFor('tasks-repair', { taskId: 't1', via: 'reopen' })).toBe('task t1 can take a repair: it is completed and nothing has moved on from it')
    expect(humanFor('tasks-repair', { taskId: 't1', via: 'exhausted-gate' })).toBe('task t1 can take a repair: through its exhausted repairs question')
    expect(humanFor('tasks-repair', { taskId: 't1', via: 'failed', asked: 20 })).toBe('task t1 can take a repair: it failed (20 findings would go)')
  })

  it('tasks recheck says how many checks run again', () => {
    expect(humanFor('tasks-recheck', { taskId: 't1', checks: 2 })).toBe('running the 2 checks of task t1 again')
    expect(humanFor('tasks-recheck', { taskId: 't1', checks: 1 })).toBe('running the check of task t1 again')
  })

  // Phase 3 Part 1b
  it('tasks findings lists each finding on its line, and dismiss and undismiss say how many', () => {
    expect(humanFor('tasks-dismiss', { taskId: 't1', dismissed: 2 })).toBe('dismissed 2 findings of task t1')
    expect(humanFor('tasks-undismiss', { taskId: 't1', undismissed: 1 })).toBe('undismissed 1 finding of task t1')
    const findings = [
      { ref: 'check:t1:a', state: 'open', text: 'error a', changes: 0 },
      { ref: 'review:t1:b', state: 'dismissed', text: 'warning b', note: 'known', changes: 1 },
      { ref: 'check:t1:c', state: 'verified', changes: 2 }
    ]
    expect(humanFor('tasks-findings', { taskId: 't1', findings })).toBe(
      ['check:t1:a  open  error a', 'review:t1:b  dismissed  warning b  (note: known)', 'check:t1:c  verified'].join('\n')
    )
    expect(humanFor('tasks-findings', { taskId: 't1', findings: [] })).toBe('task t1 has no findings')
  })

  it('plugins logs prints the lines, and says when there are none', () => {
    expect(humanFor('plugins-logs', { id: 'x', file: 'f', lines: ['one', 'two'] })).toBe('one' + String.fromCharCode(10) + 'two')
    expect(humanFor('plugins-logs', { id: 'x', file: 'f', lines: [] })).toBe('no log yet')
  })

  // Phase 2 gate: one record a line, on the person's clock, what is absent left out
  it('plugins audit prints a record a line on the local clock, and says when there are none', () => {
    const at = new Date(2026, 10, 26, 9, 5, 3).getTime()
    expect(
      humanFor('plugins-audit', {
        entries: [
          { at, plugin: 'acme.hello', event: 'updated', by: 'cli', version: '1.1.0', detail: 'was 1.0.0; restricted-ui; granted nothing', repeated: 3 },
          { at: at + 1000, plugin: 'acme.hello', event: 'enabled' }
        ]
      })
    ).toBe(
      [
        '2026-11-26 09:05:03  acme.hello  updated 1.1.0  was 1.0.0; restricted-ui; granted nothing  (by cli)  (3 times)',
        '2026-11-26 09:05:04  acme.hello  enabled'
      ].join(String.fromCharCode(10))
    )
    expect(humanFor('plugins-audit', { entries: [] })).toBe('no audit records yet')
  })

  // Final review M5: a time no date can hold, from a Host that is not this one, is shown as it came rather than failing
  it('plugins audit shows a time no date can hold as it came, and the rest as usual', () => {
    expect(humanFor('plugins-audit', { entries: [{ at: 1e20, plugin: 'p', event: 'enabled' }] })).toBe('100000000000000000000  p  enabled')
  })

  // Phase 2 step 4a: a folder that would install says which plugin it is and how it is trusted
  it('plugins validate names the plugin, its version and trust when nothing is wrong', () => {
    expect(humanFor('plugins-validate', { valid: true, plugin: { id: 'dusk', name: 'dusk', version: '1.0.0', trust: 'declarative' }, problems: [] })).toBe('dusk 1.0.0, themes only: no problem found')
    expect(humanFor('plugins-validate', { valid: true, plugin: { id: 'hello', name: 'hello', version: '0.1.0', trust: 'restricted-ui' }, problems: [] })).toBe(
      'hello 0.1.0, restricted UI: no problem found'
    )
    expect(humanFor('plugins-validate', { valid: true, plugin: { id: 'run', name: 'run', version: '1.0.0', trust: 'trusted' }, problems: [] })).toBe(
      'run 1.0.0, trusted code: no problem found'
    )
    // What an install takes but this Astera would not run is a warning line under it
    expect(
      humanFor('plugins-validate', { valid: true, plugin: { id: 'run', version: '1.0.0', trust: 'trusted' }, problems: [], warnings: [{ code: 'INCOMPATIBLE', message: 'the plugin needs Astera >=9.0.0; this is 1.6.0' }] })
    ).toBe(['run 1.0.0, trusted code: no problem found', 'warning INCOMPATIBLE: the plugin needs Astera >=9.0.0; this is 1.6.0'].join(String.fromCharCode(10)))
  })

  it('plugins init says where it wrote the plugin, then what to run next', () => {
    expect(humanFor('plugins-init', { folder: '/w/my-plugin', template: 'ui', files: [], next: ['astera plugins validate --path /w/my-plugin', 'astera plugins install --path /w/my-plugin'] })).toBe(
      ['wrote /w/my-plugin (ui)', 'next: astera plugins validate --path /w/my-plugin', 'next: astera plugins install --path /w/my-plugin'].join(String.fromCharCode(10))
    )
  })

  it('plugins pack says where the package is, its checksum, and what it left out', () => {
    expect(humanFor('plugins-pack', { file: '/w/a-0.1.0.tgz', files: 4, bytes: 900, sha256: 'ab12', leftOut: ['.env'] })).toBe(
      ['wrote /w/a-0.1.0.tgz (4 files, 900 bytes)', 'sha256 ab12', 'left out: .env'].join(String.fromCharCode(10))
    )
    expect(humanFor('plugins-pack', { file: '/w/a-0.1.0.tgz', files: 4, bytes: 900, sha256: 'ab12', leftOut: [] })).not.toContain('left out')
    expect(humanFor('plugins-pack', { file: '/w/a.tgz', files: 4, bytes: 900, sha256: 'ab12', leftOut: [], skipped: 1 })).toContain('not packed: 1 file outside files or in node_modules')
    expect(humanFor('plugins-pack', { file: '/w/a.tgz', files: 4, bytes: 900, sha256: 'ab12', leftOut: [], skipped: 3 })).toContain('not packed: 3 files outside files or in node_modules')
  })

  it('plugins test says a plugin this Astera would not run under its checks', () => {
    expect(humanFor('plugins-test', { plugin: { id: 'x' }, ok: true, checks: [{ name: 'page', ok: true, detail: 'fine' }], warnings: [{ code: 'INCOMPATIBLE', message: 'the plugin needs Astera >=9.0.0; this is 1.6.0' }] })).toBe(
      ['ok  page  fine', 'warning INCOMPATIBLE: the plugin needs Astera >=9.0.0; this is 1.6.0'].join(String.fromCharCode(10))
    )
  })

  it('plugins test prints one line per check, a failure in capitals', () => {
    expect(humanFor('plugins-test', { plugin: { id: 'x', version: '0.1.0' }, ok: true, checks: [{ name: 'starts', ok: true, detail: 'running' }, { name: 'stops', ok: true, detail: 'stopped when asked' }] })).toBe(
      ['ok  starts  running', 'ok  stops   stopped when asked'].join(String.fromCharCode(10))
    )
  })

  it('plugins doctor prints one line per check, a failure in capitals', () => {
    expect(
      humanFor('plugins-doctor', {
        id: 'x',
        ok: false,
        checks: [
          { name: 'manifest', ok: true, detail: 'x 1.0.0, Plugin API 1' },
          { name: 'native-addons', ok: true, warn: true, detail: '1 native addon (a.node)' },
          { name: 'entry', ok: false, detail: 'index.js is not a file' }
        ]
      })
    ).toBe(
      ['ok    manifest       x 1.0.0, Plugin API 1', 'warn  native-addons  1 native addon (a.node)', 'FAIL  entry          index.js is not a file'].join(String.fromCharCode(10))
    )
  })

  // Plugins 2c: a secret setting says only whether it is set.
  it('plugins settings prints one row per setting, a secret one only as set or not', () => {
    const data = {
      id: 'x',
      fields: [
        { key: 'baseUrl', type: 'string', required: true },
        { key: 'pageSize', type: 'integer', default: 50, required: false },
        { key: 'token', type: 'string', secret: true, required: true },
        { key: 'project', type: 'string', required: false }
      ],
      values: { baseUrl: 'https://jira.example.com', pageSize: 50 },
      secrets: { token: 'set' }
    }
    const expected = [
      'baseUrl   https://jira.example.com  required',
      'pageSize  50',
      'token     (secret, set)             required',
      'project   (not set)'
    ].join(String.fromCharCode(10))
    expect(humanFor('plugins-settings', data)).toBe(expected)
    expect(humanFor('plugins-configure', { ...data, restarted: true })).toBe(`${expected}${String.fromCharCode(10)}(restarted)`)
    expect(humanFor('plugins-settings', { id: 'x', fields: [], values: {}, secrets: {} })).toBe('no settings')
  })

  // 2c final review M6: configure says how the plugin stands, not only that it restarted.
  it('plugins configure ends with how the plugin stands after the change', () => {
    const lf = String.fromCharCode(10)
    const data = { id: 'x', fields: [{ key: 'token', type: 'string', secret: true, required: true }], values: {}, secrets: { token: 'set' } }
    const row = 'token  (secret, set)  required'
    expect(humanFor('plugins-configure', { ...data, status: 'running', restarted: true })).toBe(`${row}${lf}(restarted)`)
    expect(humanFor('plugins-configure', { ...data, status: 'running' })).toBe(`${row}${lf}(running)`)
    expect(humanFor('plugins-configure', { ...data, status: 'stopped', reason: 'needs settings: token; set them with astera plugins configure --id x' })).toBe(
      `${row}${lf}(stopped: needs settings: token; set them with astera plugins configure --id x)`
    )
    expect(humanFor('plugins-configure', { ...data, status: 'failed', reason: 'activate threw: x' })).toBe(
      `${row}${lf}(failed: activate threw: x; start it again with astera plugins enable --id x)`
    )
    expect(humanFor('plugins-settings', { ...data, status: 'running' })).toBe(row)
  })

  it('one plugin reads as its fields, like one project', () => {
    const one = { id: 'astera-hello', version: '0.1.0', status: 'disabled', enabled: false }
    // plugins-remove answers what it kept and deleted, not a plugin (PE-D part 3)
    for (const cmd of ['plugins-get', 'plugins-install', 'plugins-enable', 'plugins-disable'])
      expect(humanFor(cmd, one), cmd).toBe(humanFor('projects-get', one))
  })

  it('tasks list 와 questions list 는 상태를 대문자로 앞에 둔다', () => {
    expect(humanFor('tasks-list', { tasks: [{ id: 't1', title: '제목', status: 'ready' }] }))
      .toBe('READY  t1  제목')
    // 다른 컴퓨터의 Task 가 있으면 그 이름이 줄 끝에 붙는다
    expect(humanFor('tasks-list', { tasks: [{ id: 't1', title: '제목', status: 'ready', computer: 'build-box' }, { id: 't2', title: 'b', status: 'ready' }] }))
      .toBe('READY  t1  제목  on build-box\nREADY  t2  b')
    expect(
      humanFor('questions-list', {
        questions: [{ id: 'g1', taskId: 't1', question: '어느 쪽인가', status: 'open' }]
      })
    ).toBe('OPEN  g1  t1  어느 쪽인가')
  })

  // 접어 실은 회차를 한 줄 JSON 으로 내면 읽으라고 만든 모드가 읽힐 수 없게 된다
  it('jobs get 은 접힌 회차를 들여써 펀쳐 쓴다', () => {
    const out = humanFor('jobs-get', {
      id: 'job_1',
      progress: { done: 1, total: 2 },
      run: { id: 'run_1', ordinal: 3, progress: { done: 1, total: 2 } }
    })
    expect(out).toBe(
      ['id        job_1', 'progress  1/2', '', 'run', '  id        run_1', '  ordinal   3', '  progress  1/2'].join('\n')
    )
  })

  it('runs list says BLOCKED and the reason where the progress goes', () => {
    const out = humanFor('runs-list', { runs: [{ id: 'run_1', jobId: 'job_1', ordinal: 1, outcome: 'running', progress: { done: 0, total: 1 }, blocked: [{ who: 'worker', taskId: 't1', reason: 'consent', since: 'x' }] }] })
    expect(out).toBe('BLOCKED  run_1  job_1  #1  blocked: consent')
  })

  // 진행은 사람이 가장 자주 읽는 값이다 — 목록과 같은 모양이어야 한다
  // 무엇을 내보낼지는 가림막이 이미 정했다 — 여기서 또 고르면 두 곳이 갈라진다
  it('단건은 가림막이 남긴 칸을 그대로 이름과 값으로 편다', () => {
    const out = humanFor('runs-get', { id: 'run_1', ordinal: 2, progress: { done: 1, total: 4 } })
    expect(out).toBe(['id        run_1', 'ordinal   2', 'progress  1/4'].join('\n'))
  })

  // Headless runtime design §4: who waits on a person's screen, in which session, at what, since when, under the fields,
  // then the plain sentence on what to do for each reason (final review: the sentence was only in the exit-8 message)
  it('runs get prints its blocked sessions under the fields, one line each, then what to do', () => {
    const since = '2026-12-20T01:02:03.000Z'
    const d = new Date(since)
    const p = (n: number) => String(n).padStart(2, '0')
    const local = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
    const out = humanFor('runs-get', {
      id: 'run_1',
      blocked: [
        { who: 'worker', taskId: 'tsk_1', sessionId: 's-w1', reason: 'consent', since },
        { who: 'coordinator', sessionId: 's-coord', reason: 'sign-in', since }
      ]
    })
    expect(out).toBe(
      [
        'id  run_1',
        '',
        'blocked:',
        `  worker tsk_1  s-w1     consent  since ${local}`,
        `  coordinator   s-coord  sign-in  since ${local}`,
        `  ${blockedAdvice('consent')}`,
        `  ${blockedAdvice('sign-in')}`
      ].join('\n')
    )
  })

  // Model profiles Task 9 (design 3.9): a Run's external usage, one line per agent, model, profile and runtime; a run on
  // no profile says unknown, never another model
  it('runs get prints the external usage under the fields, one line per agent and model', () => {
    const out = humanFor('runs-get', {
      id: 'run_1',
      ordinal: 2,
      externalUsage: [
        { agentId: 'ext_a', modelProviderId: 'ollama', modelId: 'gpt-oss:20b', modelProfileId: 'mp_0123456789ab', runtimeId: 'local', billingKind: 'local', attempts: 2, tokens: { input: 10, output: 2, total: 12 }, costs: [{ currency: 'USD', amount: 0.75 }] },
        { agentId: 'ext_b', modelProviderId: 'unknown', modelId: null, modelProfileId: null, runtimeId: 'local', billingKind: 'unknown', attempts: 1 }
      ]
    })
    expect(out).toBe(
      [
        'id       run_1',
        'ordinal  2',
        '',
        'external usage:',
        '  ext_a  ollama · gpt-oss:20b  mp_0123456789ab  local  2 attempts  input 10, output 2, total 12  USD 0.75',
        '  ext_b  unknown               -                local  1 attempt'
      ].join('\n')
    )
  })

  // features 는 배열이다 — fields() 가 객체를 다루는 자리(단건 칸)를 그대로 타므로 [object
  // Object] 가 아니라 읽을 수 있는 모양으로 나와야 한다.
  it('host status 는 배열 칸(features)도 읽을 수 있게 편다', () => {
    const out = humanFor('host-status', {
      running: true,
      pid: 42,
      version: '1.3.25',
      protocol: 3,
      features: ['proc', 'orch'],
      profile: 'D:/p',
      jobs: 3
    })
    expect(out).not.toContain('[object Object]')
    expect(out).toBe(
      [
        'running   true',
        'pid       42',
        'version   1.3.25',
        'protocol  3',
        'features  ["proc","orch"]',
        'profile   D:/p',
        'jobs      3'
      ].join('\n')
    )
  })

  // host-start 는 host-status 와 같은 몸을 낸다(runHostCommand 가 같은 hostStatus() 를 쓴다) — 표도
  // 같아야 한다. Task 2 의 수정에서 host-status 만 이 목록에 들어가고 host-start 는 빠졌었다.
  it('host start 도 host status 와 같은 표로 편다', () => {
    const out = humanFor('host-start', {
      running: true,
      pid: 42,
      version: '1.3.25',
      protocol: 3,
      features: ['proc', 'ping'],
      profile: 'D:/p',
      jobs: 0
    })
    expect(out).toBe(
      [
        'running   true',
        'pid       42',
        'version   1.3.25',
        'protocol  3',
        'features  ["proc","ping"]',
        'profile   D:/p',
        'jobs      0'
      ].join('\n')
    )
  })

  // host-stop 의 답도 평평한 칸이다(Task 4) — 세 host-* 명령을 나중에 갈라 넣을 이유가 없다.
  it('host stop 도 평평한 칸이면 표로 편다', () => {
    expect(humanFor('host-stop', { stopped: true, pid: 42 })).toBe(['stopped  true', 'pid      42'].join('\n'))
  })

  // 시한이 지난 ask 는 아무 일도 없이 돌아오므로 실패처럼 보인다 — 사람에게도 다음 수를 준다
  it('시한이 지난 ask 는 다시 기다리라는 문장과 그 줄이다', () => {
    expect(
      humanFor('ask', {
        answered: false,
        timedOut: true,
        questionId: 'msg_1',
        nextSteps: ['astera ask --resume msg_1']
      })
    ).toBe(
      [
        'the deadline passed and the question is still open. Do not ask again; keep waiting:',
        '  astera ask --resume msg_1'
      ].join('\n')
    )
  })

  // 칠 수 있는 줄이 없으면 그 사실이 문장이다 — 두 모드가 같은 칸에서 말한다
  it('다시 기다릴 수 없으면 왜인지를 말한다', () => {
    expect(
      humanFor('ask', { answered: false, timedOut: true, nextSteps: [], cannotResume: '이유' })
    ).toBe('the deadline passed and the question is still open, but 이유')
  })

  // 답이 온 ask 를 읽는 것은 워커이고, 워커가 읽는 것은 JSON 이다
  it('답이 온 ask 는 예전처럼 봉투로 되돌린다', () => {
    expect(humanFor('ask', { answered: true, answer: '그대로', questionId: 'msg_1' })).toBe(null)
  })

  // 계정×스킬 한 줄씩. install 은 설정이 꺼져 켜지 않은 스킬과 그 설정을 표 아래에 적는다.
  it('skills list 와 install 은 계정마다 스킬 한 줄이다', () => {
    const accounts = [
      { id: 'a1', provider: 'claude', skills: [{ name: 'astera-orchestration', enabled: true, installed: 'current' }] },
      { id: 'a2', provider: 'codex', skills: [{ name: 'astera-browser', enabled: false, installed: 'missing' }] }
    ]
    expect(humanFor('skills-list', { accounts })).toBe(
      ['a1  claude  astera-orchestration  on   current', 'a2  codex   astera-browser        off  missing'].join('\n')
    )
    expect(
      humanFor('skills-install', {
        accounts: [{ id: 'a1', provider: 'claude', skills: [{ name: 'astera-orchestration', result: 'written' }] }],
        notEnabled: [{ name: 'astera-browser', setting: 'Settings → Agents → Agent browser' }],
        note: 'Open a new session.'
      })
    ).toBe(
      [
        'a1  claude  astera-orchestration  written',
        '',
        'not enabled:',
        '  astera-browser  Settings → Agents → Agent browser',
        '',
        'Open a new session.'
      ].join('\n')
    )
  })

  it('accounts list 는 id·provider·label 이다', () => {
    expect(humanFor('accounts-list', { accounts: [{ id: 'a1', label: '일', provider: 'claude' }] }))
      .toBe('a1  claude  일')
  })

  it('run-configs list 는 id·type·name 이다', () => {
    expect(humanFor('run-configs-list', { runConfigs: [{ id: 'c1', name: 'test', type: 'npm' }] })).toBe(
      'c1  npm  test'
    )
  })

  it('jobs create 와 tasks add 는 단건처럼 편다', () => {
    expect(humanFor('jobs-create', { id: 'job_1', pendingStart: true })).toBe(
      ['id            job_1', 'pendingStart  true'].join('\n')
    )
    expect(humanFor('tasks-add', { id: 't1', status: 'ready' })).toBe(['id      t1', 'status  ready'].join('\n'))
  })

  // Universal agents Task 10: the Task as tasks add prints it, then who places it
  it('tasks delegate prints its Task, then who places it or that its key made it before', () => {
    expect(humanFor('tasks-delegate', { task: { id: 't1', status: 'ready' }, placedBy: 'astera' })).toBe(['id      t1', 'status  ready', 'Astera places it'].join('\n'))
    expect(humanFor('tasks-delegate', { task: { id: 't1' }, deduplicated: true })).toBe(['id  t1', 'delegated before with this key: nothing was started'].join('\n'))
    expect(quietFor({ task: { id: 't1' }, placedBy: 'astera' }, 'tasks-delegate')).toBe('t1')
  })

  // Universal agents Task 12: the Task, then the revision it is on now or that its key made it before
  it('tasks move prints its Task and the computer it starts over on, and a repair there its revision', () => {
    expect(humanFor('tasks-move', { task: { id: 't1', status: 'ready' }, computer: 'mac' })).toBe(['id      t1', 'status  ready', 'starts over on mac'].join('\n'))
    expect(quietFor({ task: { id: 't1' }, computer: 'mac' }, 'tasks-move')).toBe('t1')
    expect(humanFor('tasks-repair', { taskId: 't1', via: 'revision', asked: 1, revision: 2 })).toBe('sent task t1 back to its computer to fix 1 finding (revision 2)')
    expect(humanFor('tasks-repair', { taskId: 't1', via: 'revision', asked: 2 })).toBe('task t1 can take a repair: by another attempt on its computer (2 findings would go)')
  })
  it('tasks revise prints its Task, then the revision it was sent back as or that its key made it before', () => {
    expect(humanFor('tasks-revise', { task: { id: 't1', status: 'ready' }, revision: 2 })).toBe(['id      t1', 'status  ready', 'sent back as revision 2'].join('\n'))
    expect(humanFor('tasks-revise', { task: { id: 't1' }, revision: 2, deduplicated: true })).toBe(['id  t1', 'revised before with this key: still revision 2, nothing changed'].join('\n'))
    // A Run a person drives by hand: the note says the next attempt is theirs to start
    expect(humanFor('tasks-revise', { task: { id: 't1' }, revision: 2, placedBy: 'hand', note: 'start it by hand' })).toBe(['id  t1', 'sent back as revision 2', 'start it by hand'].join('\n'))
    expect(quietFor({ task: { id: 't1' }, revision: 2 }, 'tasks-revise')).toBe('t1')
  })

  // Universal agents Task 13: the Task, then who reviews it, how it stands to the worker, and whether it starts now
  it('tasks review prints its Task, then the reviewer with its independence label and whether the review starts now', () => {
    const independence = { sameAgent: false, sameProvider: false, label: 'cross-agent' }
    expect(humanFor('tasks-review', { task: { id: 't1', status: 'reviewing' }, review: { reviewer: 'acc_x1', independence } })).toBe(
      ['id      t1', 'status  reviewing', 'reviewer acc_x1 (cross-agent): the review starts now'].join('\n')
    )
    expect(humanFor('tasks-review', { task: { id: 't1' }, review: { reviewer: 'ext_0000000b', independence, queued: true } })).toBe(
      ['id  t1', 'reviewer ext_0000000b (cross-agent): it takes the review still to come'].join('\n')
    )
    expect(humanFor('tasks-review', { task: { id: 't1' }, review: { reviewer: 'acc_x1', independence }, placedBy: 'hand', note: 'start it by hand' })).toBe(
      ['id  t1', 'reviewer acc_x1 (cross-agent): the review starts now', 'start it by hand'].join('\n')
    )
    expect(quietFor({ task: { id: 't1' }, review: { reviewer: 'acc_x1', independence } }, 'tasks-review')).toBe('t1')
  })

  // Model profiles design 3.11 and the person's ruling 26: the model word beside the label only when a model profile is in
  // the review, the work's (the Task's `modelProfileId`, which each attempt's Dispatch records its binding from) or the
  // reviewer's (its `reviewer.modelProfileId`). A review where neither side runs on one prints the line from before the
  // feature, and a Host from before it prints the label alone; the JSON keeps `independence.model` on every review
  it('tasks review says whether the reviewer runs a different model beside the label, when a model profile is in the review', () => {
    const independence = { sameAgent: false, sameProvider: false, label: 'cross-agent', model: 'different-model' }
    const work = { id: 't1', modelProfileId: 'mp_0123456789ab' }
    expect(humanFor('tasks-review', { task: work, review: { reviewer: 'ext_0000000b', independence } })).toBe(
      ['id              t1', 'modelProfileId  mp_0123456789ab', 'reviewer ext_0000000b (cross-agent, different-model): the review starts now'].join('\n')
    )
    const unknown = { ...independence, model: 'model-unknown' }
    const byProfile = { id: 't1', reviewer: { agentId: 'ext_0000000b', modelProfileId: 'mp_0123456789ab' } }
    expect(humanFor('tasks-review', { task: byProfile, review: { reviewer: 'ext_0000000b', independence: unknown, queued: true } })).toContain(
      'reviewer ext_0000000b (cross-agent, model-unknown): it takes the review still to come'
    )
    const same = { ...independence, model: 'same-model' }
    expect(humanFor('tasks-review', { task: work, review: { reviewer: 'ext_0000000b', independence: same } })).toContain('reviewer ext_0000000b (cross-agent, same-model): the review starts now')
  })

  it('a review with no model profile on either side (Claude to Codex) prints the line from before model profiles', () => {
    const independence = { sameAgent: false, sameProvider: false, label: 'cross-agent', model: 'different-model' }
    const task = { id: 't1', status: 'reviewing', reviewer: { accountIds: ['acc_x1'] } }
    const before = humanFor('tasks-review', { task, review: { reviewer: 'acc_x1', independence: { sameAgent: false, sameProvider: false, label: 'cross-agent' } } })
    expect(humanFor('tasks-review', { task, review: { reviewer: 'acc_x1', independence } })).toBe(before)
    expect(before).toContain('reviewer acc_x1 (cross-agent): the review starts now')
    // An external agent on no model profile, reviewed by one on none: no word either
    expect(humanFor('tasks-review', { task: { id: 't1', reviewer: { agentId: 'ext_0000000b' } }, review: { reviewer: 'ext_0000000b', independence: { ...independence, model: 'model-unknown' } } })).toContain(
      'reviewer ext_0000000b (cross-agent): the review starts now'
    )
    // A refusal for a different model still says its reason
    const refused = humanFor('tasks-review', { task: { id: 't1' }, review: { reviewer: 'acc_x2', independence: { ...independence, model: 'model-unknown' }, modelRefusal: 'the reviewer runs the same model as the work, or its model is unknown (model-unknown), and this review requires a different model.' } })
    expect(refused).toBe(
      [
        'id  t1',
        'reviewer acc_x2 (cross-agent): the review starts now',
        'the review will be refused when it starts: the reviewer runs the same model as the work, or its model is unknown (model-unknown), and this review requires a different model.'
      ].join('\n')
    )
  })

  // Universal agents Task 14: the Task, whether its stop was seen, and the Tasks it leaves waiting
  it('tasks cancel prints the Task, whether the stop was seen, and the Tasks left pending; quiet prints its id', () => {
    const at = '2026-12-10T00:00:00.000Z'
    expect(humanFor('tasks-cancel', { task: { id: 't1', status: 'failed' }, cancelled: { by: 'person', at, confirmed: true }, dependents: ['t2', 't3'] })).toBe(
      ['id      t1', 'status  failed', 'cancelled: the stop was seen', 'left pending: t2, t3'].join('\n')
    )
    expect(humanFor('tasks-cancel', { task: { id: 't1' }, cancelled: { by: 'person', at, confirmed: false }, dependents: [] })).toBe(
      ['id  t1', 'cancelled: the stop is not confirmed yet, so its work may still be running (tasks result says unknown until it is)'].join('\n')
    )
    expect(humanFor('tasks-cancel', { task: { id: 't1' }, cancelled: { by: 'sess_c', at, confirmed: true }, dependents: [], repeated: true })).toBe(
      ['id  t1', `cancelled before, by sess_c at ${at}; cancelled: the stop was seen`].join('\n')
    )
    expect(quietFor({ task: { id: 't1' }, cancelled: { by: 'person', at, confirmed: true }, dependents: ['t2'] }, 'tasks-cancel')).toBe('t1')
  })

  // Universal agents Task 19: a header, a row per pair with its status, the kinds of record that show it ran and why it is
  // blocked, then the pair tallies (a pair may count as both kinds) and each role's. A pair with no record reads
  // unverified: nothing is called verified or supported without one
  it('agents matrix prints a row per pair under a header, then the tallies of the pairs and of each role', () => {
    const roles = {
      coordinator: { eligible: 2, realAccount: 2, contract: 0, unverified: 0 },
      worker: { eligible: 3, realAccount: 2, contract: 1, unverified: 0 },
      reviewer: { eligible: 3, realAccount: 2, contract: 0, unverified: 1 }
    }
    const data = {
      pairs: [
        { coordinator: 'claude', worker: 'codex', status: 'eligible', reasons: {}, verified: 'real-account', records: ['contract', 'real-account'] },
        { coordinator: 'claude', worker: 'opencode', status: 'eligible', reasons: {}, verified: 'contract', records: ['contract'] },
        { coordinator: 'codex', worker: 'claude', status: 'eligible', reasons: {}, verified: 'none', records: [] },
        { coordinator: 'opencode', worker: 'claude', status: 'blocked', reason: 'coordinator: no tools', reasons: { coordinator: 'no tools' }, verified: 'none', records: [] }
      ],
      triples: [{ coordinator: 'claude', worker: 'codex', reviewer: 'claude', independence: 'cross-agent', verified: 'none', records: [] }],
      counts: { eligiblePairs: 3, contractPassed: 2, realPassed: 1, unverified: 1 },
      roles
    }
    const tallies = [
      'eligible coordinators: 2 (real-account 2, contract 0, unverified 0)',
      'eligible workers: 3 (real-account 2, contract 1, unverified 0)',
      'eligible reviewers: 3 (real-account 2, contract 0, unverified 1)'
    ]
    expect(humanFor('agents-matrix', data)).toBe(
      [
        'coordinator  worker    status    ran                     reason',
        'claude       codex     eligible  contract, real-account',
        'claude       opencode  eligible  contract',
        'codex        claude    eligible  unverified',
        'opencode     claude    blocked   unverified              coordinator: no tools',
        '',
        'eligible pairs: 3 (real-account 1, contract 2, unverified 1; a pair may count as both kinds); blocked: 1',
        ...tallies,
        'triples with a reviewer: 1 (in the JSON output)'
      ].join('\n')
    )
    const unrecorded = humanFor('agents-matrix', { ...data, pairs: data.pairs.slice(2), counts: { eligiblePairs: 1, contractPassed: 0, realPassed: 0, unverified: 1 } })!
    expect(unrecorded).not.toMatch(/\bverified\b|supported/)
    // The rows claim no run; only the tallies name the kinds
    expect(unrecorded.split('\n\n')[0]).not.toMatch(/real-account|contract/)
    expect(humanFor('agents-matrix', { pairs: [], triples: [], counts: { eligiblePairs: 0, contractPassed: 0, realPassed: 0, unverified: 0 }, roles })).toBe(
      ['(no agents)', '', 'eligible pairs: 0 (real-account 0, contract 0, unverified 0; a pair may count as both kinds); blocked: 0', ...tallies, 'triples with a reviewer: 0 (in the JSON output)'].join('\n')
    )
  })

  // One row per Task, and the failure under it: the summary is what a person reads the command for.
  it('runs checks 는 Task 마다 한 줄, 실패의 요약은 그 아래 줄이다', () => {
    expect(
      humanFor('runs-checks', {
        runId: 'run_1',
        tasks: [
          {
            id: 't1',
            title: '빌드',
            status: 'failed',
            validation: { status: 'failed' },
            review: { status: 'not-required', verdict: null },
            failureSummary: 'build failed (exit 1)'
          },
          {
            id: 't22',
            title: 'docs',
            status: 'completed',
            validation: { status: 'not-required' },
            review: { status: 'passed', verdict: 'accepted' },
            failureSummary: null
          }
        ]
      })
    ).toBe(
      [
        'FAILED     t1   validation failed        review not-required  빌드',
        '  build failed (exit 1)',
        'COMPLETED  t22  validation not-required  review passed        docs'
      ].join('\n')
    )
    expect(humanFor('runs-checks', { runId: 'run_1', tasks: [] })).toBe('(no tasks in run_1)')
  })

  // 5d (performance review H1): the Host keeps 20 findings and their count; the count says how many are not shown
  it('runs checks 는 Host 가 남기지 않은 지적까지 세어 "and N more" 로 말한다', () => {
    const kept = Array.from({ length: 20 }, (_, i) => ({ file: 'src/a.js', line: i + 1, message: 'adds TODO' }))
    const out = humanFor('runs-checks', {
      runId: 'run_1',
      tasks: [
        {
          id: 't1',
          title: 'login',
          status: 'failed',
          validation: { status: 'failed', checks: [{ configId: 'plugin:x', name: 'D', status: 'failed', summary: '150 leftovers', diagnostics: kept, diagnosticsTotal: 150 }] },
          review: { status: 'not-required' },
          failureSummary: 'D failed: 150 leftovers'
        }
      ]
    })
    expect(out?.split('\n')).toContain('    … and 145 more')
  })

  // Plugin Phase 5 C13: a plugin check's findings under its row, its link, one that could not run said so, and one a
  // person skipped. Every line a plugin wrote is one line here (Review Focus 5).
  it('runs checks 는 플러그인 검사의 지적 다섯 개와 링크, 할 수 없었던 검사와 건너뛴 검사를 줄 아래에 둔다', () => {
    const found = Array.from({ length: 7 }, (_, i) => ({ file: 'src/a.js', line: i + 1, message: i === 0 ? 'adds\nconsole.log' : 'adds TODO' }))
    const d = { configId: 'plugin:x', name: 'Debug leftovers' }
    expect(
      humanFor('runs-checks', {
        runId: 'run_1',
        tasks: [
          {
            id: 't1',
            title: 'login',
            status: 'failed',
            validation: {
              status: 'failed',
              checks: [{ ...d, status: 'failed', summary: '7 debug leftovers in 1 file', diagnostics: found, externalUrl: 'https://ci.example/1' }]
            },
            review: { status: 'not-required' },
            failureSummary: 'Debug leftovers failed: 7 debug leftovers in 1 file'
          },
          {
            id: 't2',
            title: 'docs',
            status: 'blocked',
            validation: { status: 'pending', checks: [{ configId: 'npm-test', name: 'test', status: 'passed' }, { ...d, status: 'error', summary: 'git diff: fatal:\nnot a git repository' }] },
            review: { status: 'not-required' },
            failureSummary: null
          },
          {
            id: 't3',
            title: 'api',
            status: 'completed',
            validation: { status: 'passed', checks: [{ ...d, status: 'not-run', skipped: true, summary: 'Skipped by a person: git is missing' }] },
            review: { status: 'not-required' },
            failureSummary: null
          }
        ]
      })
    ).toBe(
      [
        'FAILED     t1  validation failed   review not-required  login',
        '  Debug leftovers failed: 7 debug leftovers in 1 file',
        '    src/a.js:1 adds console.log',
        '    src/a.js:2 adds TODO',
        '    src/a.js:3 adds TODO',
        '    src/a.js:4 adds TODO',
        '    src/a.js:5 adds TODO',
        '    … and 2 more',
        '    Details: https://ci.example/1',
        'BLOCKED    t2  validation pending  review not-required  docs',
        '  Debug leftovers could not run: git diff: fatal: not a git repository',
        'COMPLETED  t3  validation passed   review not-required  api',
        '  Debug leftovers: Skipped by a person: git is missing'
      ].join('\n')
    )
  })

  // 5b final review M5, M6, M7: a round being run again shows nothing stale; a skipped check's line comes before the
  // failure it did not cause, so the findings sit under their own check; a round a person failed says why once
  it('runs checks 는 다시 도는 검사의 지난 줄을 내지 않고, 지적은 제 검사 아래에, 실패 처리된 검사는 한 번만 말한다', () => {
    const a = { configId: 'plugin:a', name: 'A' }
    const b = { configId: 'plugin:b', name: 'B' }
    const row = (id: string, status: string, validation: Record<string, unknown>, failureSummary: string | null) => ({
      id,
      title: id,
      status,
      validation,
      review: { status: 'not-required' },
      failureSummary
    })
    expect(
      humanFor('runs-checks', {
        runId: 'run_1',
        tasks: [
          row('t1', 'validating', { status: 'running', checks: [{ ...b, status: 'failed', summary: 'old', diagnostics: [{ file: 'x.js', line: 1, message: 'adds TODO' }] }, { ...a, status: 'error', summary: 'down' }] }, null),
          row('t2', 'failed', { status: 'failed', checks: [{ ...a, status: 'not-run', skipped: true, summary: 'Skipped by a person: down' }, { ...b, status: 'failed', summary: '1 leftover', diagnostics: [{ file: 'y.js', line: 2, message: 'adds TODO' }] }] }, 'B failed: 1 leftover'),
          row('t3', 'failed', { status: 'failed', checks: [{ ...a, status: 'error', summary: 'down' }] }, 'A could not run: down')
        ]
      })
    ).toBe(
      [
        'VALIDATING  t1  validation running  review not-required  t1',
        'FAILED      t2  validation failed   review not-required  t2',
        '  A: Skipped by a person: down',
        '  B failed: 1 leftover',
        '    y.js:2 adds TODO',
        'FAILED      t3  validation failed   review not-required  t3',
        '  A could not run: down'
      ].join('\n')
    )
  })

  // The last line of a follow that ended well. The other endings are errors and print as one (run.ts).
  it('runs follow 의 끝은 한 줄이다', () => {
    expect(humanFor('runs-follow', { state: 'completed', runId: 'run_1', progress: { done: 3, total: 3 } })).toBe(
      'run run_1 completed, 3/3 tasks done'
    )
  })

  // The protection column: `sandbox` (the CLI's own sandbox), `deny-only` (Claude Code on Windows), `sandboxed` for a kind
  // this build does not name, and `-` for a session outside the sandbox
  it('sessions list 는 살았는지·하는 일·id·종류·보호·제목이다', () => {
    expect(
      humanFor('sessions-list', {
        sessions: [
          { id: 's1', kind: 'terminal', title: 'repo', alive: true, state: 'working' },
          { id: 's2', kind: 'chat', title: '대화', alive: false, state: 'unknown' },
          { id: 's3', kind: 'terminal', title: 'box', alive: true, state: 'unknown', sandboxed: true, sandboxKind: 'sandbox' },
          { id: 's4', kind: 'chat', title: 'deny', alive: true, state: 'unknown', sandboxed: true, sandboxKind: 'deny-only' },
          { id: 's5', kind: 'chat', title: 'old', alive: true, state: 'unknown', sandboxed: true }
        ]
      })
    ).toBe(
      [
        'ALIVE  working  s1  terminal  -          repo',
        'ENDED  unknown  s2  chat      -          대화',
        'ALIVE  unknown  s3  terminal  sandbox    box',
        'ALIVE  unknown  s4  chat      deny-only  deny',
        'ALIVE  unknown  s5  chat      sandboxed  old'
      ].join('\n')
    )
  })

  // Model profiles (Task 5): an OpenCode session started on a model profile says its model after its title, and a read of
  // one says it on its first line; every other row and read prints as before
  describe('a session on a model profile', () => {
    const model = {
      profileId: 'mp_0123456789ab',
      revision: 2,
      name: 'GPT OSS',
      modelProviderId: 'ollama',
      modelId: 'gpt-oss:20b',
      baseUrl: 'http://127.0.0.1:11434',
      runtimeId: 'local',
      billingKind: 'local',
      authKind: 'local-no-auth'
    }

    it('sessions list puts the model after the title, and a Claude row is as it was', () => {
      expect(
        humanFor('sessions-list', {
          sessions: [
            { id: 'agt_1', kind: 'terminal', title: 'build', alive: true, state: 'working', model },
            { id: 's1', kind: 'terminal', title: 'repo', alive: true, state: 'working' }
          ]
        })
      ).toBe(['ALIVE  working  agt_1  terminal  -  build [ollama · gpt-oss:20b]', 'ALIVE  working  s1     terminal  -  repo'].join('\n'))
    })

    it('sessions list gives a row with no title the model alone, with no space before it', () => {
      for (const title of [null, '', undefined])
        expect(humanFor('sessions-list', { sessions: [{ id: 'agt_1', kind: 'terminal', title, alive: true, state: 'working', model }] }), String(title)).toBe(
          'ALIVE  working  agt_1  terminal  -  [ollama · gpt-oss:20b]'
        )
    })

    it('sessions read starts with the model line, for a terminal and a chat', () => {
      expect(humanFor('sessions-read', { id: 'agt_1', kind: 'terminal', alive: true, model, screen: ['c'], scrollback: ['a'] })).toBe(
        'model: GPT OSS (ollama · gpt-oss:20b)\na\nc'
      )
      expect(humanFor('sessions-read', { id: 'acp_1', kind: 'chat', alive: true, model, turns: [{ role: 'user', text: 'hi', tools: [] }] })).toBe(
        'model: GPT OSS (ollama · gpt-oss:20b)\nuser:\n  hi'
      )
      expect(humanFor('sessions-read', { id: 'acp_1', kind: 'chat', alive: true, model, turns: [] })).toBe('model: GPT OSS (ollama · gpt-oss:20b)\n(no turns yet)')
    })
  })

  // 읽으라고 부른 것이므로 화면 그대로다 — 표로 싸면 사람이 읽으려던 것을 가린다.
  it('sessions read 는 화면 글 그대로, sessions send 는 단건이다', () => {
    // 위의 줄들이 먼저, 그 아래 화면 — 터미널에서 보던 순서다.
    expect(humanFor('sessions-read', { id: 's1', alive: true, screen: ['c', 'd'], scrollback: ['a', 'b'] })).toBe(
      'a\nb\nc\nd'
    )
    expect(humanFor('sessions-send', { id: 's1', sent: true, enter: true })).toBe(
      ['id     s1', 'sent   true', 'enter  true'].join('\n')
    )
  })

  // 대화는 턴 단위로 — 누가 말했는지, 무슨 말을, 무엇을 돌렸는지. 기다리는 카드는 맨 끝에.
  it('대화 세션의 read 는 턴을 차례로, 열린 카드를 끝에 적는다', () => {
    expect(
      humanFor('sessions-read', {
        id: 'c1',
        kind: 'chat',
        alive: true,
        turns: [
          { role: 'user', text: '빌드 봐줘', tools: [] },
          { role: 'assistant', text: '고쳤습니다.\n\n지나갑니다.', tools: ['Bash npm run build (failed: exit 1)', 'Edit src/a.ts (ok)'] }
        ],
        pending: { kind: 'approval', summary: 'Bash: npm test' }
      })
    ).toBe(
      [
        'user:',
        '  빌드 봐줘',
        '',
        'assistant:',
        '  고쳤습니다.',
        '',
        '  지나갑니다.',
        '  [tool] Bash npm run build (failed: exit 1)',
        '  [tool] Edit src/a.ts (ok)',
        '',
        'waiting on an approval: Bash: npm test'
      ].join('\n')
    )
    expect(humanFor('sessions-read', { id: 'c1', kind: 'chat', alive: true, turns: [] })).toBe('(no turns yet)')
  })

  it('chats pending is one row per prompt: session, id, kind, tool, summary', () => {
    const out = humanFor('chats-pending', { prompts: [{ sessionId: 'c1', id: 'r1', kind: 'approval', tool: 'Bash', summary: 'Bash: ls' }], complete: true })
    expect(out).toMatch(/c1\s+r1\s+approval\s+Bash\s+Bash: ls/)
  })
  it('says so when Astera could not be asked', () => {
    expect(humanFor('chats-pending', { prompts: [], complete: false })).toMatch(/Astera could not be asked/)
  })
  it('says there are none for an empty complete list, and prints chats answer as fields', () => {
    expect(humanFor('chats-pending', { prompts: [], complete: true })).toBe('(no open prompts)')
    expect(humanFor('chats-answer', { sessionId: 'c1', id: 'r1', decision: 'deny', answered: true })).toMatch(/decision\s+deny/)
  })

  // 억지로 표를 씌우면 가이드가 시키는 것을 못 읽게 된다
  it('공개 표면이 아닌 명령은 null 이다', () => {
    expect(humanFor('dispatch-show', { id: 'd1' })).toBe(null)
    expect(humanFor('worker-read', { items: [] })).toBe(null)
  })
})

describe('quietFor', () => {
  it('목록의 id 를 한 줄에 하나씩 낸다', () => {
    expect(quietFor({ jobs: [{ id: 'job_1' }, { id: 'job_2' }] })).toBe('job_1\njob_2')
  })

  it('단건은 그 id 하나다', () => {
    expect(quietFor({ id: 'run_1', ordinal: 1 })).toBe('run_1')
  })

  // 없는 것을 지어내는 것보다 빈 줄이 정직하다
  it('id 가 없으면 아무것도 내지 않는다', () => {
    expect(quietFor({ running: true, jobs: 3 })).toBe('')
    expect(quietFor({ cli: '1.0.0', app: null })).toBe('')
  })

  // Universal agents Task 6: an agent's id is its agentId, the value `agents inspect --agent` takes
  it('agents list prints each agentId', () => {
    expect(quietFor({ agents: [{ agentId: 'claude', instances: [{ kind: 'account' }] }, { agentId: 'custom.ext_00c0ffee', instances: [{ kind: 'external', id: 'ext_00c0ffee' }] }] }, 'agents-list')).toBe(
      'claude\ncustom.ext_00c0ffee'
    )
  })
})

// Plugin Phase 4 J21: the job-source commands as a person reads them
describe('humanFor — the job-source commands', () => {
  it('lists the sources, ready or with why not', () => {
    expect(
      humanFor('sources-list', {
        sources: [
          { id: 'github', displayName: 'GitHub issues', ready: true, needsProject: true },
          { id: 'astera-linear-source', displayName: 'Linear', ready: false, reason: 'astera-linear-source is disabled', needsProject: false }
        ]
      })
    ).toBe(['READY      github                GitHub issues', 'NOT READY  astera-linear-source  Linear         astera-linear-source is disabled'].join('\n'))
  })

  it('lists a page of items with their Jobs, why one cannot be picked, and the next cursor', () => {
    expect(
      humanFor('sources-items', {
        items: [
          { id: 'ENG-1', title: 'Fix login', status: 'Todo', selectable: true, jobs: ['job_1'] },
          { id: '13', title: 'Add a thing', status: 'open', selectable: false, reason: 'written by a NONE', jobs: [] }
        ],
        nextCursor: 'c2'
      })
    ).toBe(['ENG-1  Todo  Fix login    job_1', '13     open  Add a thing  cannot be picked: written by a NONE', '', 'more: --cursor c2'].join('\n'))
    expect(humanFor('sources-items', { items: [], cut: true })).toBe("(no items)\n(cut to Astera's limits)")
  })

  it('shows an item: its fields, then its body as text', () => {
    expect(
      humanFor('sources-show', { id: 'ENG-1', title: 'Fix', status: 'Todo', body: 'It fails\non Safari', fields: { team: 'ENG' }, selectable: true, jobs: [] })
    ).toBe(['id          ENG-1', 'title       Fix', 'status      Todo', 'selectable  true', 'jobs        []', '', 'fields', '  team  ENG', '', 'It fails', 'on Safari'].join('\n'))
  })

  it('gives the Job made as jobs create does', () => {
    expect(humanFor('jobs-create-from-source', { id: 'job_1', objective: 'Resolve' })).toBe(humanFor('jobs-create', { id: 'job_1', objective: 'Resolve' }))
  })
})

// Observe mode design §11, §12: a call is shown by a plain phrase for its action, never by the action's name
describe('humanFor — audit and policies', () => {
  const two = (n: number): string => String(n).padStart(2, '0')
  /** The local time a person reads, as the table prints it. */
  const local = (iso: string): string => {
    const d = new Date(iso)
    return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`
  }
  const push = { id: 'au_2', at: '2026-10-23T03:00:02.000Z', sessionId: 'sess_a', action: 'git.remote.write', target: 'git push', decision: 'would-deny', ruleId: 'starter-git-remote-write' }
  const read = { id: 'au_1', at: '2026-10-23T03:00:01.000Z', sessionId: 'sess_bb', action: 'filesystem.read', target: 'src/a.ts', decision: 'allow' }

  it('audit list is a row per call: time, session, what it did, its target, the decision and the rule', () => {
    expect(humanFor('audit-list', { records: [push, read], truncated: false, next: null })).toBe(
      [
        `${local(push.at)}  sess_a   git push to a remote  git push  would-deny  starter-git-remote-write`,
        `${local(read.at)}  sess_bb  read a file           src/a.ts  allow       -`
      ].join('\n')
    )
    expect(humanFor('audit-list', { records: [], truncated: false, next: null })).toBe('(no records)')
  })

  it('audit list prints a call the hook stopped as blocked, with what stopped it', () => {
    const stopped = { ...push, decision: 'blocked', ruleId: 'builtin-settings-command' }
    expect(humanFor('audit-list', { records: [stopped], truncated: false, next: null })).toBe(
      `${local(push.at)}  sess_a  git push to a remote  git push  blocked  builtin-settings-command`
    )
  })

  it('audit list says how to ask for the next page when the limit cut it', () => {
    const out = humanFor('audit-list', { records: [push], truncated: true, next: { until: push.at, beforeId: push.id } })
    expect(out?.split('\n').slice(-2)).toEqual(['', `more: --until ${push.at} --before-id ${push.id}`])
  })

  // Task 7 minor: the next page is the same question, so the hint repeats the filters that were used, in place of the
  // cursor they had
  it('audit list’s next page hint repeats the filters that were used', () => {
    const data = { records: [push], truncated: true, next: { until: push.at, beforeId: push.id } }
    const args = {
      session: 'sess_a', agentProfile: 'Reviewer Bot', action: 'git.*', decision: 'would-deny', since: '2026-10-23T00:00:00Z',
      until: '2026-10-24T00:00:00Z', beforeId: 'au_9', limit: 50
    }
    expect(humanFor('audit-list', data, args)?.split('\n').at(-1)).toBe(
      `more: --session sess_a --agent-profile 'Reviewer Bot' --action 'git.*' --decision would-deny --since 2026-10-23T00:00:00Z --limit 50 --until ${push.at} --before-id ${push.id}`
    )
  })

  // The hint is pasted into the shell the person types in: single quotes there never expand a `$`, and a quote in the
  // value is doubled in PowerShell and closed, escaped and reopened in a POSIX shell.
  it('audit list’s next page hint quotes each value for the shell it is pasted into', () => {
    const data = { records: [push], truncated: true, next: { until: push.at, beforeId: push.id } }
    const hint = (shell: 'powershell' | 'posix', args: Record<string, unknown>): string => humanFor('audit-list', data, args, shell)?.split('\n').at(-1) ?? ''
    const tail = ` --until ${push.at} --before-id ${push.id}`
    expect(hint('powershell', { agentProfile: "it's $HOME" })).toBe(`more: --agent-profile 'it''s $HOME'${tail}`)
    expect(hint('posix', { agentProfile: "it's $HOME" })).toBe(`more: --agent-profile 'it'\\''s $HOME'${tail}`)
    expect(hint('posix', { action: 'git.*', agentProfile: 'a b' })).toBe(`more: --agent-profile 'a b' --action 'git.*'${tail}`)
    // Only safe characters stay bare, and a number is text like the rest
    for (const shell of ['powershell', 'posix'] as const)
      expect(hint(shell, { session: 'sess_a', agentProfile: 'Reviewer.v2:x/y@z=1+2-3', limit: 50 })).toBe(
        `more: --session sess_a --agent-profile Reviewer.v2:x/y@z=1+2-3 --limit 50${tail}`
      )
    // A comma and a percent sign are not safe: PowerShell reads the one as an array and cmd the other as a variable
    expect(hint('powershell', { agentProfile: 'a,b%c' })).toBe(`more: --agent-profile 'a,b%c'${tail}`)
    // A leading @ is splatting in PowerShell
    expect(hint('powershell', { agentProfile: '@bot' })).toBe(`more: --agent-profile '@bot'${tail}`)
    // PowerShell ends a single quoted string at a curly single quote too: each of the four is doubled
    for (const quote of ['\u2018', '\u2019', '\u201A', '\u201B'])
      expect(hint('powershell', { agentProfile: `Bob${quote}s bot` }), quote).toBe(`more: --agent-profile 'Bob${quote}${quote}s bot'${tail}`)
    expect(hint('posix', { agentProfile: 'Bob’s bot' })).toBe(`more: --agent-profile 'Bob’s bot'${tail}`)
  })

  // The shell is told from the platform and the environment: Git Bash on Windows is win32 with a POSIX shell
  it('the hint is quoted for the shell the environment names', () => {
    expect(shellOf('win32', {})).toBe('powershell')
    expect(shellOf('win32', { MSYSTEM: 'MINGW64' })).toBe('posix')
    expect(shellOf('win32', { SHELL: '/usr/bin/bash' })).toBe('posix')
    expect(shellOf('win32', { SHELL: 'C:\\Program Files\\Git\\bin\\zsh.exe' })).toBe('posix')
    expect(shellOf('win32', { SHELL: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe' })).toBe('powershell')
    expect(shellOf('linux', {})).toBe('posix')
    expect(shellOf('darwin', { SHELL: '/bin/zsh' })).toBe('posix')
  })

  // The parser takes a `-` as "read stdin" and a `--…` as the next flag, so no quoting makes them a value
  it('the hint leaves out a filter whose value the CLI could not take back, and says so', () => {
    const data = { records: [push], truncated: true, next: { until: push.at, beforeId: push.id } }
    for (const bad of ['-', '--x']) {
      const out = humanFor('audit-list', data, { session: 'sess_a', agentProfile: bad }, 'posix')?.split('\n')
      expect(out?.at(-1), bad).toBe(`more: --session sess_a --until ${push.at} --before-id ${push.id}`)
      expect(out?.at(-3), bad).toBe('(--agent-profile is not repeated below: its value cannot be given on the command line)')
    }
    // A single dash first is a plain value to the parser
    expect(humanFor('audit-list', data, { agentProfile: '-x' }, 'posix')?.split('\n').at(-1)).toBe(`more: --agent-profile '-x' --until ${push.at} --before-id ${push.id}`)
  })

  // Task 5 minor: the CLI's English is the screen's English, so the two cannot drift
  describe('the English the CLI prints is the one the screen says', () => {
    const screen = (key: MessageKey): string => en[key]
    const rowOf = (record: Record<string, unknown>): string => humanFor('audit-list', { records: [record], truncated: false, next: null }) ?? ''

    it('an action is its screen phrase, in audit list and in audit summary', () => {
      for (const action of Object.keys(ACTION_PHRASES) as AuditAction[]) {
        const phrase = screen(ACTION_PHRASES[action])
        expect(rowOf({ ...read, action }), action).toContain(`  ${phrase}  `)
        const summary = humanFor('audit-summary', { allow: 1, wouldDeny: 0, unknown: 0, byAction: { [action]: { allow: 1, wouldDeny: 0, unknown: 0 } } })
        expect(summary, action).toContain(phrase)
      }
    })

    it('a coverage note is its screen phrase', () => {
      for (const note of Object.keys(COVERAGE_NOTE_PHRASES) as CoverageNote[]) {
        const out = humanFor('policies-show', {
          mode: 'observe',
          policy: { rules: [], otherwise: 'allow' },
          coverage: [{ provider: 'claude', kind: 'chat', classes: { shell: { level: 'partial', note } } }]
        })
        expect(out, note).toContain(`partial (${screen(COVERAGE_NOTE_PHRASES[note])})`)
      }
    })

    // Where the CLI deliberately differs: its words are the ones a flag takes back (`--decision would-deny`), so a script
    // reads the table it prints and a person types what it says. The screen has its own label for the same three
    // decisions, five coverage classes and three levels (the keys exist there); the wording is the screen's to change.
    it('decisions, coverage classes and levels are the CLI’s own words, each with a screen label', () => {
      for (const d of ['allow', 'would-deny', 'unknown']) {
        expect(rowOf({ ...push, decision: d, ruleId: undefined }), d).toContain(`  ${d}  `)
        expect(Object.hasOwn(en, `settings.security.decision.${d}`), d).toBe(true)
      }
      const classes = { shell: { level: 'seen' }, 'file-read': { level: 'partial' }, 'file-write': { level: 'none' }, mcp: { level: 'seen' }, network: { level: 'none' } }
      const coverage = humanFor('policies-show', { mode: 'observe', policy: { rules: [], otherwise: 'allow' }, coverage: [{ provider: 'claude', kind: 'chat', classes }] })
      const [head, row] = (coverage ?? '').split('\n\n')[2].split('\n')
      expect(head.trim().split(/\s{2,}/)).toEqual(['shell', 'file read', 'file write', 'MCP', 'network'])
      expect(row.replace('claude chat', '').trim().split(/\s{2,}/)).toEqual(['seen', 'partial', 'none', 'seen', 'none'])
      for (const key of Object.keys(classes)) expect(Object.hasOwn(en, `settings.security.coverage.class.${key}`), key).toBe(true)
      for (const key of ['seen', 'partial', 'none']) expect(Object.hasOwn(en, `settings.security.coverage.level.${key}`), key).toBe(true)
    })
  })

  // Enforce: a count of the calls the hook stopped, shown once there are any, so an observe-only summary reads as before
  it('audit summary counts the blocked calls once there are any', () => {
    expect(
      humanFor('audit-summary', {
        allow: 1,
        wouldDeny: 0,
        unknown: 0,
        blocked: 2,
        byAction: { 'git.remote.write': { allow: 0, wouldDeny: 0, unknown: 0, blocked: 2 }, 'filesystem.read': { allow: 1, wouldDeny: 0, unknown: 0, blocked: 0 } },
        stoppedAtLimit: false
      })
    ).toBe(
      [
        'allow 1, would-deny 0, unknown 0, blocked 2',
        '',
        'git push to a remote  git.remote.write  allow 0  would-deny 0  unknown 0  blocked 2',
        'read a file           filesystem.read   allow 1  would-deny 0  unknown 0  blocked 0'
      ].join('\n')
    )
  })

  it('audit summary is the totals, then a row per action, the most seen first', () => {
    expect(
      humanFor('audit-summary', {
        allow: 2,
        wouldDeny: 2,
        unknown: 1,
        byAction: {
          'filesystem.read': { allow: 2, wouldDeny: 0, unknown: 0 },
          'git.remote.write': { allow: 0, wouldDeny: 2, unknown: 1 }
        },
        stoppedAtLimit: false
      })
    ).toBe(
      [
        'allow 2, would-deny 2, unknown 1',
        '',
        'git push to a remote  git.remote.write  allow 0  would-deny 2  unknown 1',
        'read a file           filesystem.read   allow 2  would-deny 0  unknown 0'
      ].join('\n')
    )
    const stopped = humanFor('audit-summary', { allow: 0, wouldDeny: 0, unknown: 0, byAction: {}, stoppedAtLimit: true })
    expect(stopped?.split('\n')[0]).toBe('allow 0, would-deny 0, unknown 0')
    expect(stopped).toContain('size limit')
    // Follow-up R-F6, item 5: days dropped to keep under it say so in place of the stopped line
    const dropped = humanFor('audit-summary', { allow: 0, wouldDeny: 0, unknown: 0, byAction: {}, stoppedAtLimit: true, droppedAtLimit: true })
    expect(dropped?.split('\n').slice(1)).toEqual(['', '(days of this period were removed to stay under the size limit, so it holds fewer calls than were made)'])
  })

  const policy = {
    version: 1,
    mode: 'observe',
    rules: [
      { id: 'starter-git-remote-write', effect: 'deny', action: 'git.remote.write' },
      { id: 'starter-write-outside', effect: 'deny', action: 'filesystem.write', scope: 'outside-project' },
      { id: 'ar_1', effect: 'allow', action: 'git.*' }
    ],
    otherwise: 'allow'
  }
  const rules = [
    'mode       observe',
    'otherwise  allow',
    '',
    '0  deny   git.remote.write  anywhere         starter-git-remote-write',
    '1  deny   filesystem.write  outside-project  starter-write-outside',
    '2  allow  git.*             anywhere         ar_1'
  ]

  it('policies show is the mode, the rules in order with their place, and what observe can see', () => {
    const coverage = [
      { provider: 'claude', kind: 'terminal', classes: { shell: { level: 'seen' }, 'file-read': { level: 'seen' }, 'file-write': { level: 'seen' }, mcp: { level: 'seen' }, network: { level: 'partial', note: 'web-tools-only' } } },
      { provider: 'codex', kind: 'chat', classes: { shell: { level: 'seen' }, 'file-read': { level: 'partial', note: 'shell-text-only' }, 'file-write': { level: 'seen' }, mcp: { level: 'seen' }, network: { level: 'partial' } } }
    ]
    expect(humanFor('policies-show', { mode: 'observe', policy, coverage })).toBe(
      [
        ...rules,
        '',
        '                 shell  file read                  file write  MCP   network',
        'claude terminal  seen   seen                       seen        seen  partial (web tools only)',
        'codex chat       seen   partial (shell text only)  seen        seen  partial'
      ].join('\n')
    )
  })

  // Enforce: what it blocks while it is on, as the screen's table follows the mode
  it('policies show in enforce prints what enforce blocks', () => {
    const coverage = [{ provider: 'codex', kind: 'chat', classes: { shell: { level: 'seen' }, 'file-read': { level: 'seen' }, 'file-write': { level: 'seen' }, mcp: { level: 'seen' }, network: { level: 'seen' } } }]
    const enforceCoverage = [
      { provider: 'codex', kind: 'chat', classes: { shell: { level: 'enforced' }, 'file-read': { level: 'partial', note: 'shell-text-only' }, 'file-write': { level: 'enforced' }, mcp: { level: 'enforced' }, network: { level: 'partial' } } }
    ]
    const out = humanFor('policies-show', { mode: 'enforce', policy: { ...policy, mode: 'enforce' }, coverage, enforceCoverage })
    expect(out?.split('\n').at(-1)).toBe('codex chat  enforced  partial (shell text only)  enforced    enforced  partial')
    expect(humanFor('policies-show', { mode: 'observe', policy, coverage, enforceCoverage })).not.toContain('enforced')
  })

  // Sandbox design §6: what the sandbox blocks, a row per CLI and OS, under what observe or enforce covers; the network
  // reads allowed (E3), and a note is its screen phrase
  it('policies show prints what the sandbox blocks, one row per provider and OS', () => {
    const out = humanFor('policies-show', { mode: 'observe', policy, coverage: [], sandboxCoverage: SANDBOX_COVERAGE }) ?? ''
    const block = out.split('\n\n').at(-1)?.split('\n') ?? []
    const table = block.slice(0, 7)
    expect(table[0].trim().split(/\s{2,}/)).toEqual(['sandbox', 'write', 'login folders', 'OS secret store', 'network'])
    expect(table.slice(1).map((l) => l.split(/\s{2,}/)[0])).toEqual([
      'claude Windows',
      'claude macOS',
      'claude Linux',
      'codex Windows',
      'codex macOS',
      'codex Linux'
    ])
    // Task 8 fix round 1: beside the Claude Windows row, that its shell is not restricted
    expect(table[1].split(/\s{2,}/).slice(1)).toEqual(['enforced (when the shell is in Codex’s sandbox, which needs a Codex account with its Windows sandbox set up)', 'enforced (when the shell is in Codex’s sandbox, which needs a Codex account with its Windows sandbox set up)', 'enforced (when the shell is in Codex’s sandbox, which needs a Codex account with its Windows sandbox set up)', 'allowed', "Windows: the shell runs in Codex’s sandbox when a Codex account’s Windows sandbox is set up; otherwise only the file tools are kept out. In a session whose shell runs there, the PowerShell tool is off, and .claude (made if missing) and an existing .mcp.json are read-only to the shell. After such a session ran in a folder, no sandboxed session’s shell can write them there (the file tools still can)."])
    // Final fix pass (minor 5): every cell Claude's sandbox enforces on macOS and Linux says it was measured on the runtime
    expect(table[2].split(/\s{2,}/).slice(1)).toEqual(['enforced (measured on the runtime)', 'enforced (measured on the runtime)', 'enforced (measured on the runtime)', 'allowed'])
    expect(table[6].split(/\s{2,}/).slice(1)).toEqual(['enforced', 'enforced', 'enforced (when the session bus is a file path)', 'allowed'])
    // And under it, that the home stays readable outside the login folders
    expect(block.slice(7)).toEqual(["Outside the login folders, the home folder stays readable inside the sandbox. In a Claude session on macOS and Linux, commands the person types with `!` usually run outside the sandbox (see Claude Code’s sandboxing docs); on Windows they run inside it when the shell is in Codex’s sandbox. The agent’s own commands run inside it."])
    // A Host that does not answer it prints the rules and the coverage as before
    expect(humanFor('policies-show', { mode: 'observe', policy })).toBe(rules.join('\n'))
  })

  it('a change answers the rules as they are now', () => {
    for (const cmd of ['policies-set-mode', 'policies-set-otherwise', 'policies-rules-add', 'policies-rules-edit', 'policies-rules-remove', 'policies-rules-move', 'policies-rules-reset'])
      expect(humanFor(cmd, { mode: 'observe', policy, rule: policy.rules[2] }), cmd).toBe(rules.join('\n'))
    expect(humanFor('policies-rules-reset', { mode: 'compatibility', policy: { ...policy, mode: 'compatibility', rules: [] } })?.split('\n').at(-1)).toBe('(no rules)')
  })
})

// The Credentials list (credentials design §7): a row per entry, never a value; doctor's lines with their level
describe('humanFor — credentials', () => {
  const list = {
    entries: [
      { kind: 'hide-only', id: 'hc_1', alias: 'Cloud', envNames: ['STRIPE_KEY'], presets: ['aws'], hide: { on: true, projects: ['D:/p'] }, createdAt: '2026-10-26T00:00:00.000Z' },
      { kind: 'mcp-secret', id: 'mcp:m1', serverId: 'm1', serverName: 'linear', secretNames: ['linear-key'], envNames: ['LINEAR_API_KEY'], protectedNames: [], hide: { on: false } }
    ],
    presets: []
  }
  it('lists each entry with its kind, what it hides and where', () => {
    const out = humanFor('credentials-list', list) ?? ''
    expect(out).toContain('Cloud')
    expect(out).toContain('STRIPE_KEY, preset aws')
    expect(out).toContain('hidden in D:/p')
    expect(out).toContain('linear')
    expect(out).toContain('not hidden')
    expect(out).not.toContain('linear-key')
    expect(humanFor('credentials-list', { entries: [], presets: [] })).toBe('(nothing listed)')
  })
  it('prints doctor’s lines with their level', () => {
    expect(humanFor('credentials-doctor', { lines: [{ level: 'ok', text: 'fine' }, { level: 'warn', text: 'careful' }] })).toBe(['ok    fine', 'warn  careful'].join('\n'))
  })
})

// Lifecycle design §7: the findings as the CLI's --json carries them (cliOutput.ts), in the English the Host worded
describe('humanFor — agent-profiles audit', () => {
  const unused = { key: 'unused-profile:ap_1', rule: 'unused-profile', subject: { kind: 'profile', id: 'ap_1', name: 'Reviewer' }, reason: 'Not used in 120 days.', action: 'Archive the profile.', ignored: false }
  const stale = { key: 'stale-runtime:rt_1', rule: 'stale-runtime', subject: { kind: 'runtime', id: 'rt_1', name: 'lab' }, reason: 'Not reached in 40 days.', action: 'Remove the pairing.', ignored: false }
  const report = (over: Record<string, unknown> = {}) => ({ findings: [], info: [], observe: { on: true, days: 30 }, unread: [], ...over })

  it('prints the Observe note, then a line per finding: rule, subject, reason and the action', () => {
    expect(humanFor('agent-profiles-audit', report({ observe: { on: false, days: 0 }, findings: [unused, stale] }))).toBe(
      [
        'Usage findings need Observe on for 30 days. Observe is off.',
        '',
        'unused-profile  Reviewer  Not used in 120 days.    → Archive the profile.',
        'stale-runtime   lab       Not reached in 40 days.  → Remove the pairing.'
      ].join('\n')
    )
  })

  it('says how many days Observe has been on while under 30, and nothing once it has had them', () => {
    expect(humanFor('agent-profiles-audit', report({ observe: { on: true, days: 12 } }))).toBe(
      ['Usage findings need Observe on for 30 days. It has been on for 12 day(s).', '', 'No findings.'].join('\n')
    )
    expect(humanFor('agent-profiles-audit', report())).toBe('No findings.')
  })

  it('--all marks the ignored ones, with the note when there is one', () => {
    const out = humanFor('agent-profiles-audit', report({ findings: [unused, { ...stale, ignored: true, ignoredAt: '2026-10-30T12:00:00.000Z', note: 'the lab is shut' }] }), { all: true })
    expect(out?.split('\n')).toEqual([
      'unused-profile  Reviewer  Not used in 120 days.    → Archive the profile.',
      'stale-runtime   lab       Not reached in 40 days.  → Remove the pairing.  (ignored: the lab is shut)'
    ])
    const bare = humanFor('agent-profiles-audit', report({ findings: [{ ...unused, ignored: true }] }), { all: true })
    expect(bare).toBe('unused-profile  Reviewer  Not used in 120 days.  → Archive the profile.  (ignored)')
  })

  it('prints the information lines under the findings', () => {
    const info = [{ subject: { kind: 'extension', id: 'skill_1', name: 'lint' }, reason: 'No recorded use in Claude in 30 days. Codex cannot tell.' }]
    expect(humanFor('agent-profiles-audit', report({ findings: [unused], info }))).toBe(
      ['unused-profile  Reviewer  Not used in 120 days.  → Archive the profile.', '', 'lint  No recorded use in Claude in 30 days. Codex cannot tell.'].join('\n')
    )
  })

  it('closes with the sources it could not read, and leaves out the Observe note when the rules file is one', () => {
    expect(humanFor('agent-profiles-audit', report({ findings: [stale], unread: ['profiles'] }))).toBe(
      ['stale-runtime  lab  Not reached in 40 days.  → Remove the pairing.', '', 'Could not read: agent profiles'].join('\n')
    )
    // An unread policy reads { on: false }, which is not "Observe is off" (FindingsReport.observe)
    // Nothing found is said of what could be read (final fix pass, M-8)
    expect(humanFor('agent-profiles-audit', report({ observe: { on: false, days: 0 }, unread: ['profiles', 'policy'] }))).toBe(
      ['No findings in what could be read.', '', 'Could not read: agent profiles, rules file'].join('\n')
    )
  })

  it('nothing found reads no findings', () => {
    expect(humanFor('agent-profiles-audit', report())).toBe('No findings.')
  })

  // Remote governance ruling R12-1: a snapshot's time reads on this computer's clock, as the audit records do; --json
  // keeps the ISO the Host worded
  it('prints an ISO time in a reason as local time, and --json keeps the ISO', () => {
    const at = '2026-10-31T23:30:00.000Z'
    const missing = {
      key: 'runtime-missing-extension:rt_1:sk_1',
      rule: 'runtime-missing-extension',
      subject: { kind: 'runtime', id: 'rt_1', name: 'Office' },
      message: { key: 'findings.reason.runtimeExtension.missing', params: { extension: 'my-skill', at } },
      reason: `my-skill is not there, as of ${at}.`,
      action: 'Update Astera on Office.',
      ignored: false
    }
    const data = dataFor('agent-profiles-audit', report({ findings: [missing] }))
    expect((data.findings as Array<{ reason: string }>)[0].reason).toBe(`my-skill is not there, as of ${at}.`)
    const d = new Date(at)
    const two = (n: number): string => String(n).padStart(2, '0')
    const local = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`
    expect(humanFor('agent-profiles-audit', data)).toBe(`runtime-missing-extension  Office  my-skill is not there, as of ${local}.  → Update Astera on Office.`)
  })

  // As other commands print ids under --quiet: the key each finding is ignored by, the ignored ones too under --all
  it('--quiet prints each finding key, one per line', () => {
    expect(quietFor(report({ findings: [unused, { ...stale, ignored: true }] }), 'agent-profiles-audit')).toBe(['unused-profile:ap_1', 'stale-runtime:rt_1'].join('\n'))
    expect(quietFor(report(), 'agent-profiles-audit')).toBe('')
    // Any other command reads ids as before
    expect(quietFor({ findings: [unused] })).toBe('')
  })

  it('an ignore and an unignore say what changed', () => {
    expect(humanFor('agent-profiles-audit-ignore', { key: 'stale-runtime:rt_1' })).toBe('ignored stale-runtime:rt_1')
    expect(humanFor('agent-profiles-audit-unignore', { key: 'stale-runtime:rt_1', removed: true })).toBe('brought back stale-runtime:rt_1')
    expect(humanFor('agent-profiles-audit-unignore', { key: 'x', removed: false })).toBe('x was not ignored')
  })
})

// Mobile M1 design §11: what a person reads while they pair a phone from a shell
describe('phones', () => {
  const phone = { id: 'ph_1', name: 'Pixel 9', connected: true, lastSeenAt: null, endsAt: '2027-01-28T00:00:00.000Z', grant: { actions: ['reply', 'control'], projects: ['p1', 'gone'], namesOnly: true } }
  const projects = [{ id: 'p1', name: 'astera' }, { id: 'p2', name: 'web' }]
  it('on says where', () => {
    expect(humanFor('phones-on', { phones: true, enabled: false, listen: ['192.168.0.10'], port: 47831 })).toBe('phones: on, listening on 192.168.0.10:47831\npair one: astera phones pair')
  })
  it('off says that computers still connect, and where', () => {
    expect(humanFor('phones-off', { phones: false, enabled: false, listen: '192.168.0.10', port: 47831, host: 'running' })).toBe('phones: off')
    expect(humanFor('phones-off', { phones: false, enabled: true, listen: '192.168.0.10', port: 47831, host: 'running' })).toBe('phones: off\nother computers still connect at 192.168.0.10:47831 (astera runtime stop)')
  })
  it('pair says the digits and the line that approves them', () => {
    const text = humanFor('phones-pair', { name: 'Pixel 9', platform: 'android', digits: '482190', until: 'T', projects })
    expect(text).toContain('Pixel 9 asks to pair: 482 190')
    expect(text).toContain('astera phones approve 482190 --project ')
    expect(text).toMatch(/p1 +astera\np2 +web/)
  })
  it('status has a line for each phone, and the one that asks', () => {
    const base = { on: true, gateway: { state: 'ready' }, listen: ['192.168.0.10'], at: ['192.168.0.10'], port: 47831, host: 'running', name: 'desk', projects, unsaved: [], offer: null }
    expect(humanFor('phones-status', { on: false, listen: '127.0.0.1', port: 47831, host: 'not running' })).toBe('phones: off\nhost: not running')
    expect(humanFor('phones-status', { ...base, phones: [] })).toBe('phones: on, listening on 192.168.0.10:47831\nhost: running, gateway ready\nnone paired')
    // A laptop away from home: a phone finds it at the other address only
    expect(humanFor('phones-status', { ...base, listen: ['192.168.0.10', '100.64.0.5'], at: ['100.64.0.5'], phones: [] })?.split('\n')[0]).toBe('phones: on, listening on 192.168.0.10:47831 (not now), 100.64.0.5:47831')
    const text = humanFor('phones-status', { ...base, phones: [phone], offer: { id: 'o', state: 'asked', name: 'Thief', digits: '000111' } })
    expect(text).toContain('asks to pair now: Thief, 000 111')
    expect(text).toMatch(/ph_1 +Pixel 9 +connected +sees, reply, control \(names only\) +astera, gone/)
  })
  it('a change and a removal name the phone', () => {
    expect(humanFor('phones-approve', { phone })).toContain('paired Pixel 9 (ph_1)')
    expect(humanFor('phones-set', { phone })).toContain('changed Pixel 9 (ph_1)')
    expect(humanFor('phones-revoke', { removed: true, id: 'ph_1', name: 'Pixel 9' })).toBe('unpaired Pixel 9 (ph_1)')
  })
})

// Remote governance design §8.2 to §8.4 (ruling R8-1): `runtime revoke` says, in the catalog's English, how many scheduled
// Jobs it paused and how many it could not tell the maker of, then each Job whose pause was refused
describe('runtime revoke', () => {
  it('runtime revoke says how many scheduled Jobs it paused and how many have no maker on record', () => {
    expect(humanFor('runtime-revoke', { revoked: true, clientId: 'cli_1', name: 'laptop', pausedJobs: 2, unrecordedScheduled: 1, notPaused: [] })).toBe(
      'Unpaired laptop. Scheduled Jobs it made, now paused: 2. Scheduled Jobs with no maker on record, which keep their schedule: 1.'
    )
    // A Host that names no controller (ruling R8-3): the id stands in
    expect(humanFor('runtime-revoke', { revoked: true, clientId: 'cli_1', pausedJobs: 2, unrecordedScheduled: 1, notPaused: [] })).toBe(
      'Unpaired cli_1. Scheduled Jobs it made, now paused: 2. Scheduled Jobs with no maker on record, which keep their schedule: 1.'
    )
    expect(
      humanFor('runtime-revoke', {
        revoked: true,
        clientId: 'cli_1',
        pausedJobs: 0,
        unrecordedScheduled: 0,
        notPaused: [
          { jobId: 'job_a', error: 'a worker is retained (worker-retain)' },
          { jobId: 'job_b', error: 'a worker is still starting; the pause is retried in 95 s', reason: 'still-starting' }
        ]
      })
    ).toBe(
      [
        'Unpaired cli_1. Scheduled Jobs it made, now paused: 0. Scheduled Jobs with no maker on record, which keep their schedule: 0.',
        'job job_a: a worker is retained (worker-retain)',
        'job job_b: a worker is still starting; the pause is retried in 95 s (reason: still-starting)'
      ].join('\n')
    )
  })

  // Ruling R8-3: a controller that made no scheduled Job is just unpaired, as before this release
  it('says only that it unpaired when nothing was paused, unrecorded or refused', () => {
    expect(humanFor('runtime-revoke', { revoked: true, clientId: 'cli_1', name: 'laptop', pausedJobs: 0, unrecordedScheduled: 0, notPaused: [] })).toBe('Unpaired laptop.')
  })

  // An older Host answers without the counts: the envelope as before, not a sentence with holes in it
  it('leaves an older Host answer to the envelope', () => {
    expect(humanFor('runtime-revoke', { revoked: true, clientId: 'cli_1' })).toBeNull()
  })
})

// Remote governance design §10.2, §4.3, §5.4, ruling C6: the words come from the catalog's English, as the detail says them
describe('runtimes get and ping', () => {
  const two = (n: number): string => String(n).padStart(2, '0')
  const local = (iso: string): string => {
    const d = new Date(iso)
    return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`
  }
  const SEEN = '2026-10-08T01:02:03.000Z'
  const READ = '2026-10-08T04:05:06.000Z'
  const ext = (id: string, kind: string, over: Record<string, unknown> = {}) => ({ id, kind, name: id, enabled: true, providers: ['claude'], ...over })
  const row = (id: string, kind: string, expected: boolean, state: string | null, here: boolean, there: boolean) => ({
    id, kind, name: id.toUpperCase(), expected, state, here: here ? ext(id, kind) : null, there: there ? ext(id, kind) : null
  })
  const REPORT = {
    version: 1,
    astera: { version: '1.4.8', platform: 'darwin' },
    extensions: [ext('skill-a', 'skill')],
    profiles: [{ id: 'p1', name: 'Review', status: 'active', permission: 'bypass', sandbox: true, mcpExclude: [], accountsThere: 1, accountsNamed: 2 }],
    appBypass: false,
    policy: {
      mode: 'observe',
      otherwise: 'allow',
      rules: 3,
      enforce: { claude: { terminal: null, chat: 'hooks-off' }, codex: { terminal: 'codex-daemon', chat: null } },
      cliVersions: { claude: '2.1.300', codex: null }
    },
    sandbox: { claude: { kind: 'sandbox', blocker: 'userns-restricted' }, codex: { kind: 'deny-only', blocker: null } },
    credentials: { hideOnly: [{ alias: 'npm', presets: ['npm'], envNames: ['NPM_TOKEN'], hidden: true }], mcp: [{ serverId: 'mcp-gh', serverName: 'GitHub', names: ['GH_TOKEN'], hidden: false }] },
    secretStore: { kind: 'owner-only-files', ok: false, code: 'secret-file-unsafe' },
    findings: { total: 4, byRule: { 'stale-runtime': 1 } }
  }
  const detail = (over: Record<string, unknown> = {}) => ({
    runtimeId: 'rt_a',
    name: 'Office',
    fingerprint: 'A'.repeat(43),
    permission: 'full-control',
    createdAt: SEEN,
    lastSeenAt: SEEN,
    facts: { asteraVersion: '1.4.8', platform: 'darwin', hostProtocol: 4, capabilities: [], readAt: SEEN },
    here: '1.5.0',
    older: true,
    answering: true,
    snapshot: { readAt: READ, report: REPORT },
    comparison: [
      row('mcp-a', 'mcp', true, 'missing', true, false),
      row('mcp-b', 'mcp', true, 'secret-missing', true, true),
      row('skill-a', 'skill', true, 'different', true, true),
      row('skill-b', 'skill', true, 'off', true, true),
      row('skill-c', 'skill', true, 'same', true, true),
      row('skill-d', 'skill', false, null, true, false),
      row('skill-z', 'skill', false, null, false, true)
    ],
    ...over
  })
  const lines = (d: Record<string, unknown>): string[] => (humanFor('runtimes-get', d) ?? '').split('\n').map((l) => l.trimEnd())

  it('runtimes-get names the Runtime, both versions, its OS and when it was last seen, and says to update when older', () => {
    const out = lines(detail())
    expect(out[0]).toBe(`Office  rt_a  Astera 1.4.8 there, 1.5.0 here  darwin  Last seen ${local(SEEN)}`)
    expect(out[1]).toBe('Update Astera on that computer.')
    expect(out).toContain(`Read ${local(READ)}`)
    // A newer or equal Runtime is shown, not told to update; one never reached says so
    const newer = lines(detail({ older: false, lastSeenAt: null }))
    expect(newer[0]).toBe('Office  rt_a  Astera 1.4.8 there, 1.5.0 here  darwin  Not reached yet')
    expect(newer).not.toContain('Update Astera on that computer.')
  })

  it('runtimes-get shows a line per comparison row with its state word', () => {
    const out = lines(detail())
    const at = out.indexOf('Extensions')
    expect(out.slice(at + 1, at + 8).map((l) => l.split(/\s{2,}/))).toEqual([
      ['Not there', 'mcp', 'MCP-A', 'mcp-a'],
      ['Secret missing there', 'mcp', 'MCP-B', 'mcp-b'],
      ['Different there', 'skill', 'SKILL-A', 'skill-a'],
      ['Off there', 'skill', 'SKILL-B', 'skill-b'],
      ['Same', 'skill', 'SKILL-C', 'skill-c'],
      ['-', 'skill', 'SKILL-D', 'skill-d'],
      ['Only there', 'skill', 'SKILL-Z', 'skill-z']
    ])
  })

  it('runtimes-get shows the report parts, with values staying on that computer', () => {
    const text = humanFor('runtimes-get', detail()) ?? ''
    for (const part of [
      'Run agents without permission checks is off there.',
      'policy observe, otherwise allow, 3 rules',
      'Enforce cannot start: hooks-off',
      'Enforce can start',
      'userns-restricted',
      'Values stay on that computer. Astera never copies them.',
      'NPM_TOKEN',
      'Secret store: owner-only files, check fails (secret-file-unsafe)',
      'Findings there: 4'
    ])
      expect(text, part).toContain(part)
    // Ruling R2-1: a word this build does not know is shown as it came
    const newer = { ...REPORT, secretStore: { kind: 'os-keychain', ok: true }, sandbox: { ...REPORT.sandbox, codex: { kind: 'microvm', blocker: null } } }
    const shown = humanFor('runtimes-get', detail({ snapshot: { readAt: READ, report: newer } })) ?? ''
    expect(shown).toContain('Secret store: os-keychain, check passes')
    expect(shown).toContain('microvm')
  })

  it('runtimes-get says not read yet, offline, and the update line for a Runtime that cannot report', () => {
    const never = lines(detail({ snapshot: null, comparison: [], answering: true, refusal: { code: 'RUNTIME_CAPABILITY_MISSING', message: 'this Runtime cannot report its setup; update Astera there' } }))
    expect(never).toContain('Not read yet')
    expect(never).toContain('This Runtime cannot report its setup. Update Astera there.')
    expect(never).not.toContain('Values stay on that computer. Astera never copies them.')
    // The last snapshot under the line that it does not answer, with its read time (§5.4)
    const offline = lines(detail({ answering: false, refusal: { code: 'RUNTIME_OFFLINE', message: 'connect ECONNREFUSED' } }))
    expect(offline.indexOf('Does not answer (RUNTIME_OFFLINE)')).toBeGreaterThan(0)
    expect(offline.indexOf(`Read ${local(READ)}`)).toBeGreaterThan(offline.indexOf('Does not answer (RUNTIME_OFFLINE)'))
    const refused = lines(detail({ refusal: { code: 'RUNTIME_PERMISSION_DENIED', message: 'control-plane-report answers a person on another computer' } }))
    expect(refused).toContain('RUNTIME_PERMISSION_DENIED: control-plane-report answers a person on another computer')
  })

  // Ruling R9-3: a Runtime that could not read its registry is not one with nothing installed
  it('runtimes-get says it could not read its extensions in place of the rows', () => {
    const out = lines(detail({ snapshot: { readAt: READ, report: { ...REPORT, extensions: null } }, comparison: [row('skill-a', 'skill', true, null, true, false)] }))
    const at = out.indexOf('Extensions')
    expect(out[at + 1]).toBe('Could not read its extensions.')
    expect(out.join('\n')).not.toContain('skill-a')
  })

  it('runtimes-ping says it answers with the version and OS, or does not answer with the code', () => {
    expect(humanFor('runtimes-ping', { runtimeId: 'rt_a', answers: true, asteraVersion: '1.5.1', platform: 'linux' })).toBe('Answers: Astera 1.5.1 on linux')
    expect(humanFor('runtimes-ping', { runtimeId: 'rt_a', answers: false, code: 'RUNTIME_OFFLINE' })).toBe('Does not answer (RUNTIME_OFFLINE)')
  })
})

// Phase 4: the catalog, Safe Mode and the registry tools as a person reads them
describe('humanFor and the catalog', () => {
  it('plugins catalog says where it is from and when it was read, then a row per plugin', () => {
    const out = humanFor('plugins-catalog', {
      configured: true,
      url: 'https://x.invalid/index.json',
      sequence: 4,
      fetchedAt: new Date(2026, 10, 27, 1, 2, 3).getTime(),
      expired: false,
      plugins: [
        { id: 'astera-hello-panel', publisher: 'example', trustLevel: 'restricted-ui', latest: { version: '0.2.0' }, installed: { version: '0.1.0', enabled: true, fromCatalog: true }, newPermissions: ['workspace.read'] },
        { id: 'astera-dusk-theme', publisher: 'example', trustLevel: 'declarative', latest: null, installed: null }
      ]
    })
    expect(out).toContain('catalog https://x.invalid/index.json, index 4')
    // PE-D part 2b final check: the time it was read where the person is, as plugins audit says times
    expect(out).toContain('read 2026-11-27 01:02:03')
    expect(out).toMatch(/astera-hello-panel\s+0\.2\.0\s+0\.1\.0\s+restricted UI\s+example\s+update asks for workspace\.read/)
    expect(out).toMatch(/astera-dusk-theme\s+-\s+-\s+themes only\s+example/)
  })

  it('names the official catalog, says when the index expired, and why the last refresh failed', () => {
    expect(humanFor('plugins-catalog', { configured: true, official: true, url: 'https://o.invalid/index.json', sequence: 2, plugins: [] })?.split('\n')[0]).toBe(
      'official catalog https://o.invalid/index.json, index 2'
    )
    expect(humanFor('plugins-catalog', { configured: true, official: true, url: 'u', plugins: [], unavailable: [{ id: 'a', reason: 'r' }] })).toContain('1 entry needs a newer Astera')
    const out = humanFor('plugins-catalog', { configured: true, url: '/r/index.json', sequence: 1, expired: true, problem: 'the index is not a file', plugins: [] })
    expect(out).toContain('the index expired: it installs nothing until it is refreshed')
    expect(out).toContain('the last refresh failed: the index is not a file')
  })

  // PE-D part 2a: the Host's automatic check
  it('says when revocations are not checked automatically, and what configure turned', () => {
    expect(humanFor('plugins-catalog', { configured: true, url: 'u', plugins: [], autoCheck: false })).toContain(
      'revocations are not checked automatically; refresh the catalog to check'
    )
    expect(humanFor('plugins-catalog', { configured: true, url: 'u', plugins: [], autoCheck: true })).not.toContain('not checked automatically')
    expect(humanFor('plugins-catalog-configure', { configured: true, autoCheck: false, changed: true })).toBe('automatic catalog check off')
    expect(humanFor('plugins-catalog-configure', { configured: true, autoCheck: true, changed: true })).toBe('automatic catalog check on')
  })

  it('plugins safe-mode says what it is now', () => {
    expect(humanFor('plugins-safe-mode', { safeMode: true, changed: true })).toBe('Safe Mode is on: no plugin runs')
    expect(humanFor('plugins-safe-mode', { safeMode: false, changed: false })).toBe('Safe Mode is off: enabled plugins run')
    expect(humanFor('plugins-safe-mode', { safeMode: true, changed: true, offline: true })).toBe('Safe Mode is on: no plugin runs (set in the profile; no Host was running)')
  })

  it('plugins publish prints the entry, and says nothing was uploaded', () => {
    const out = humanFor('plugins-publish', { entry: { id: 'a' }, file: '/p/a-1.0.0.tgz', sha256: 'f'.repeat(64), uploaded: false })
    expect(out).toContain('wrote /p/a-1.0.0.tgz')
    expect(out).toContain('nothing was uploaded')
    expect(out).toContain('"id": "a"')
  })

  it('plugins registry-keygen prints the public key and where the private one is', () => {
    expect(humanFor('plugins-registry-keygen', { keyId: 'main', publicKey: 'PUB', privateKeyFile: '/k/main.pem' })).toBe('key main\npublic key PUB\nprivate key /k/main.pem (keep it private)')
    expect(humanFor('plugins-registry-keygen', { keyId: 'root-a', role: 'root', publicKey: 'PUB', privateKeyFile: '/k/root-a.root.pem' })).toBe(
      'key root-a (root)\npublic key PUB\nprivate key /k/root-a.root.pem (keep it private)'
    )
  })

  // PE-C: the key list, the stamp, and the review items
  it('plugins registry-keys-sign, registry-stamp and registry-validate’s review items read as a person reads them', () => {
    expect(humanFor('plugins-registry-keys-sign', { signature: '/r/keys.json.sig', keyId: 'root-a', version: 2 })).toBe('wrote /r/keys.json.sig (key root-a, key list version 2)')
    expect(humanFor('plugins-registry-stamp', { sequence: 5, generatedAt: '2027-01-01T00:00:00Z', expires: '2027-04-01T00:00:00Z' })).toBe('index 5, generated 2027-01-01T00:00:00Z, good until 2027-04-01T00:00:00Z')
    expect(humanFor('plugins-registry-validate', { sequence: 5, plugins: 2, artifactsChecked: 0, review: ['new plugin acme-b'] })).toBe(
      'index 5: 2 plugins, 0 packages checked, no problem found\nfor a maintainer to review:\n  new plugin acme-b'
    )
  })

  // PE-J: a warning (an SDK copy nothing imports, a version asking for more) reaches the maintainer reading the output
  it('prints registry-validate warnings under their own heading', () => {
    expect(humanFor('plugins-registry-validate', { sequence: 5, plugins: 2, artifactsChecked: 1, warnings: ['w1', 'w2'] })).toBe(
      'index 5: 2 plugins, 1 packages checked, no problem found\nwarnings:\n  w1\n  w2'
    )
  })

  // PE-E part 2: the snapshot astera.run is built from
  it('plugins registry-snapshot reads as a person reads it', () => {
    expect(humanFor('plugins-registry-snapshot', { out: '/w/content/plugins/snapshot.json', official: true, sequence: 2, plugins: 3, screenshots: 4, expires: '2027-03-01T00:00:00.000Z' })).toBe(
      'snapshot of index 2 (3 plugins, 4 screenshots) written to /w/content/plugins/snapshot.json; good until 2027-03-01T00:00:00.000Z'
    )
  })

  // PE-J design §6: the light metrics a maintainer reads without any server
  it('prints the snapshot’s counts', () => {
    const counts = { packages: 3, versions: 5, official: 2, community: 1, deprecated: 1, revoked: 2 }
    expect(humanFor('plugins-registry-snapshot', { out: '/w/s.json', official: true, sequence: 2, plugins: 3, screenshots: 0, expires: 'E', counts })).toBe(
      'snapshot of index 2 (3 plugins, 0 screenshots) written to /w/s.json; good until E\n3 packages, 5 versions; 2 official, 1 community; 1 deprecated; 2 versions revoked'
    )
  })
})

// Phase 4 screen check: the catalog's changes as a person reads them, not as JSON
describe('humanFor the catalog changes', () => {
  it('plugins catalog-install reads as an install, and catalog-configure says what is set', () => {
    expect(humanFor('plugins-catalog-install', { id: 'astera-dusk-theme', version: '0.1.0', status: 'ready', permissions: ['themes.register'] })).toBe(
      humanFor('plugins-install', { id: 'astera-dusk-theme', version: '0.1.0', status: 'ready', permissions: ['themes.register'] })
    )
    expect(humanFor('plugins-catalog-configure', { configured: true, url: '/r/index.json', keys: ['main', 'next'], changed: true })).toBe('catalog set: /r/index.json, checked with keys main, next')
    expect(humanFor('plugins-catalog-configure', { configured: true, official: true, url: 'https://o.invalid/index.json', changed: true })).toBe('using the official catalog: https://o.invalid/index.json')
  })
})

// Phase 4 final review I6: the list says a catalog install and a revoked version
describe('plugins list and the catalog', () => {
  it('marks a catalog install and a revoked version, before the reason it does not run', () => {
    const out = humanFor('plugins-list', {
      plugins: [
        { id: 'a', version: '1.0.0', status: 'stopped', trust: 'restricted-ui', permissions: [], source: { kind: 'catalog' }, revoked: 'leaks a token', reason: 'disabled' },
        { id: 'b', version: '1.0.0', status: 'ready', trust: 'restricted-ui', permissions: [], source: { kind: 'folder', path: '/b' } }
      ]
    }) as string
    const [a, b] = out.split('\n')
    expect(a).toMatch(/from the catalog\s+revoked: leaks a token\s+disabled$/)
    expect(b).not.toContain('catalog')
  })

  // PE-B part 3 final review minor: an install plugins dev made says so, as the app's badge does
  it('marks an install plugins dev made', () => {
    const out = humanFor('plugins-list', {
      plugins: [
        { id: 'a', version: '0.1.0', status: 'running', trust: 'trusted', permissions: [], dev: true, source: { kind: 'folder', path: '/a' } },
        { id: 'b', version: '0.1.0', status: 'running', trust: 'trusted', permissions: [], source: { kind: 'folder', path: '/b' } }
      ]
    }) as string
    const [a, b] = out.split('\n')
    expect(a).toMatch(/in development$/)
    expect(b).not.toContain('development')
  })

  // PE-D part 2a: what the catalog says about an installed plugin
  it('plugins list and get say update available, what to install instead, and a revocation elsewhere', () => {
    const base = { status: 'running', trust: 'trusted', permissions: [], source: { kind: 'catalog' } }
    const out = humanFor('plugins-list', {
      plugins: [
        { ...base, id: 'a', version: '0.1.0', update: { version: '0.2.0' } },
        { ...base, id: 'b', version: '0.1.0', enabled: false, revoked: 'leaks a token', replacement: { version: '0.2.0' } },
        { ...base, id: 'c', version: '0.1.0', source: { kind: 'npm' }, catalogRevoked: 'leaks a token' }
      ]
    }) as string
    const [a, b, c] = out.split('\n')
    expect(a).toMatch(/update available: 0\.2\.0$/)
    expect(b).toMatch(/revoked: leaks a token\s+install 0\.2\.0 instead$/)
    expect(c).toMatch(/the catalog revoked this version: leaks a token$/)
    const plain = { id: 'b', version: '0.1.0', status: 'disabled', enabled: false }
    expect(humanFor('plugins-get', { ...plain, revoked: 'leaks a token', replacement: { version: '0.2.0' } })).toBe(
      `revoked: leaks a token\ninstall 0.2.0 instead\n${humanFor('projects-get', plain)}`
    )
    expect(humanFor('plugins-get', { ...plain, update: { version: '0.3.0' }, catalogRevoked: 'old' })).toBe(
      `update available: 0.3.0\nthe catalog revoked this version: old\n${humanFor('projects-get', plain)}`
    )
  })

  // PE-J design §2: a deprecated plugin in plugins list and get, and in the catalog
  it('marks a deprecated plugin in plugins list, plugins get and the catalog', () => {
    const base = { status: 'running', trust: 'trusted', permissions: [], source: { kind: 'catalog' } }
    const dep = { reason: 'Use b', replacement: 'b', replacementName: 'B Panel' }
    const listed = humanFor('plugins-list', { plugins: [{ ...base, id: 'a', version: '0.1.0', deprecated: dep }] }) as string
    expect(listed).toMatch(/deprecated: Use b \(replaced by B Panel\)$/)
    const plain = { id: 'a', version: '0.1.0', status: 'running', enabled: true }
    const got = humanFor('plugins-get', { ...plain, deprecated: { reason: 'Gone' } }) as string
    expect(got).toBe(`deprecated: Gone\n${humanFor('projects-get', plain)}`)
    const catalog = humanFor('plugins-catalog', {
      configured: true,
      url: 'u',
      plugins: [
        { id: 'a', publisher: 'example', trustLevel: 'trusted', latest: { version: '0.2.0' }, installed: null, deprecated: { reason: 'Use b' } },
        { id: 'c', publisher: 'example', trustLevel: 'trusted', latest: { version: '0.2.0' }, installed: { version: '0.1.0' }, deprecated: { reason: 'Use d' }, installedRevoked: 'leaks' }
      ]
    }) as string
    expect(catalog).toMatch(/\ba\s+0\.2\.0\s+-\s+.*example\s+deprecated: Use b/)
    expect(catalog).toMatch(/\bc\s+.*installed version revoked: leaks/)
    // PE-J final review M5: a deprecation does not hide what an update asks for
    const both = humanFor('plugins-catalog', {
      configured: true,
      url: 'u',
      plugins: [{ id: 'e', publisher: 'example', trustLevel: 'trusted', latest: { version: '0.2.0' }, installed: { version: '0.1.0' }, deprecated: { reason: 'Use f' }, newPermissions: ['jobs.read'] }]
    }) as string
    expect(both).toMatch(/deprecated: Use f; update asks for jobs\.read/)
  })

  // PE-D part 2b: auto-update and the backups
  it('plugins list and get say auto-update, why it waits, what it skips and what it installed, and get lists the backups', () => {
    const base = { status: 'running', trust: 'trusted', permissions: [], source: { kind: 'catalog' } }
    const out = humanFor('plugins-list', {
      plugins: [
        { ...base, id: 'a', version: '0.1.0', autoUpdate: true, update: { version: '0.2.0' }, autoUpdateWaits: { version: '0.2.0', why: 'changes', detail: 'new permission network.request' } },
        { ...base, id: 'b', version: '0.3.0', autoUpdate: true, autoUpdated: { from: '0.2.0', to: '0.3.0', at: 1 } },
        { ...base, id: 'c', version: '0.1.0', autoUpdate: false, autoUpdateSkip: '0.2.0' }
      ]
    }) as string
    const [a, b, c] = out.split('\n')
    expect(a).toMatch(/update available: 0\.2\.0\s+auto-update on\s+auto-update waits for 0\.2\.0: new permission network\.request$/)
    expect(b).toMatch(/auto-update on\s+auto-updated from 0\.2\.0 to 0\.3\.0$/)
    expect(c).toMatch(/0\.2\.0 skipped$/)
    expect(c).not.toContain('auto-update on')
    const plain = { id: 'a', version: '0.1.0', status: 'running', enabled: true }
    const waits = (why: string, detail?: string) => humanFor('plugins-get', { ...plain, autoUpdate: true, autoUpdateWaits: { version: '0.2.0', why, ...(detail ? { detail } : {}) } })
    expect(waits('settings', 'token')).toBe(`auto-update on\nauto-update waits for 0.2.0: needs settings token\n${humanFor('projects-get', plain)}`)
    expect(waits('check-off')).toContain('auto-update waits for 0.2.0: the automatic catalog check is off')
    // Final review M7: with the check off and no update offered, the wait names no version
    expect(humanFor('plugins-get', { ...plain, autoUpdate: true, autoUpdateWaits: { why: 'check-off' } })).toContain('auto-update waits: the automatic catalog check is off')
    expect(waits('rolled-back')).toContain('auto-update waits for 0.2.0: it failed its check before')
    // Provider plugin SDK §8: while its agents are in use, naming what uses them
    expect(waits('in-use', 'Mock chat, Fix the login')).toContain('auto-update waits for 0.2.0: its agents are in use by Mock chat, Fix the login')
    expect(waits('failed', 'boom')).toContain('auto-update waits for 0.2.0: the last try failed: boom')
    expect(humanFor('plugins-get', { ...plain, backups: [{ version: '0.1.0', at: new Date(2026, 11, 3, 1, 0).getTime() }, { version: '0.0.9', at: new Date(2026, 11, 1, 23, 30).getTime() }] })).toBe(
      `backups: 0.1.0 (2026-12-03), 0.0.9 (2026-12-01)\n${humanFor('projects-get', plain)}`
    )
    expect(humanFor('plugins-get', { ...plain, backups: [] })).toBe(humanFor('projects-get', plain))
    expect(humanFor('plugins-auto-update', { id: 'a', autoUpdate: false, trust: 'trusted' })).toBe('auto-update off for a')
    expect(humanFor('plugins-auto-update', { id: 'a', autoUpdate: true, trust: 'restricted-ui' })).toBe('auto-update on for a')
    expect(humanFor('plugins-auto-update', { id: 'a', autoUpdate: true, trust: 'trusted' })).toBe(
      'auto-update on for a\nupdates from the same publisher at the same trust level that ask for nothing new now install without asking'
    )
  })

  // PE-D part 3: what a removal kept and deleted, with no Host too, and the kept data of removed plugins in the list
  it('plugins remove says what was kept and deleted, and that a token may still work', () => {
    const out = humanFor('plugins-remove', {
      id: 'a',
      version: '1.0.0',
      removed: true,
      kept: { settings: 2, storageBytes: 10, backups: 1, dir: '/p' },
      deletedSecrets: ['api', 'token']
    }) as string
    // Final review I4: where it was kept, and how to delete it, as the design's words say
    expect(out.split('\n')).toEqual([
      'removed a 1.0.0',
      'kept its settings and panel data (2 settings, 10 bytes, 1 backup) in /p for an install from the same place',
      'astera plugins remove --id a --delete-data deletes them, as Delete under the kept data in Settings, Plugins does',
      'deleted its secrets: api, token; a token you gave it may still work at its service: revoke it there'
    ])
    expect(humanFor('plugins-remove', { id: 'a', version: '1.0.0', removed: true, deletedSecrets: [], offline: true })).toBe(
      'removed a 1.0.0 (with no Host running; the Host reads it when it starts)'
    )
    expect(humanFor('plugins-remove', { id: 'a', removed: false, keptDataDeleted: true })).toBe('deleted the kept data of a')
    expect(humanFor('plugins-disable', { disabled: ['a', 'b'], offline: true })).toBe('turned off: a, b (with no Host running; the Host reads it when it starts)')
  })

  it('plugins list shows kept data of removed plugins', () => {
    const at = new Date(2026, 11, 4, 9, 30).getTime()
    const kept = [{ id: 'gone', keptAt: at, from: { kind: 'npm' }, settings: 3, storageBytes: 20, backups: 2 }]
    const out = humanFor('plugins-list', { plugins: [{ id: 'a', version: '1.0.0', status: 'running', trust: 'trusted', permissions: [] }], kept }) as string
    const lines = out.split('\n')
    expect(lines).toContain('kept data of removed plugins:')
    expect(lines.at(-1)).toMatch(/^ {2}gone\s+kept 2026-12-04\s+3 settings, 20 bytes, 2 backups$/)
    expect(humanFor('plugins-list', { plugins: [], kept })).toContain('kept data of removed plugins:')
    expect(humanFor('plugins-list', { plugins: [], kept: [] })).toBe('no plugins installed')
  })

  // PE-E part 1: what is being installed, a cancel, and a cancelled auto-update in the list
  it('plugins progress and cancel read as a person reads them', () => {
    const changes = [
      { id: 'astera-hello-panel', stage: 'downloading', bytes: 1258291, total: 5242880, startedAt: 1, cancellable: true },
      { id: 'b', stage: 'installing-dependencies', startedAt: 1, cancellable: true },
      { id: 'c', stage: 'copying', startedAt: 1, cancellable: true },
      { id: 'd', stage: 'committing', startedAt: 1, cancellable: false },
      { id: 'e', stage: 'downloading', bytes: 2048, startedAt: 1, cancellable: true },
      // Final review minor 2: a cancel taken, still unwinding
      { id: 'f', stage: 'installing-dependencies', startedAt: 1, cancellable: false, cancelling: true }
    ]
    expect((humanFor('plugins-progress', { changes }) as string).split('\n')).toEqual([
      'downloading astera-hello-panel: 1.2 MB of 5.0 MB',
      'installing dependencies of b',
      'copying c',
      'placing d (can no longer be cancelled)',
      'downloading e: 2.0 KB',
      'installing dependencies of f (cancelling)'
    ])
    expect(humanFor('plugins-progress', { changes: [] })).toBe('nothing is being installed')
    expect(humanFor('plugins-cancel', { id: 'a', cancelled: true })).toBe('cancelled the install of a')
    const row = { id: 'a', version: '1.0.0', status: 'running', trust: 'trusted', permissions: [], autoUpdate: true, autoUpdateCancelled: '1.1.0' }
    expect(humanFor('plugins-list', { plugins: [row], kept: [] })).toContain('auto-update skips 1.1.0: you cancelled it')
    expect(humanFor('plugins-get', row)).toContain('auto-update skips 1.1.0: you cancelled it')
    expect(humanFor('plugins-get', row)).not.toContain('autoUpdateCancelled')
  })

  // Final review m8: an install with --yes says what it did with kept data
  it('plugins install says it used or deleted kept data', () => {
    const plain = { id: 'a', version: '1.0.0', status: 'ready', enabled: true }
    expect((humanFor('plugins-install', { ...plain, keptDataUsed: true }) as string).split('\n')[0]).toBe('used the settings and panel data kept from the earlier install')
    expect((humanFor('plugins-catalog-install', { ...plain, keptDataDeleted: true }) as string).split('\n')[0]).toBe(
      'deleted the settings and panel data kept from an earlier install from another place'
    )
    expect(humanFor('plugins-install', { ...plain, keptDataUsed: true })).not.toContain('keptDataUsed')
  })

  it('plugins list says Safe Mode is on and why', () => {
    const at = new Date(2026, 11, 4, 9, 30, 5).getTime()
    const row = { id: 'a', version: '1.0.0', status: 'stopped', trust: 'trusted', permissions: [] }
    const lines = (humanFor('plugins-list', { plugins: [row], kept: [], safeMode: true, safeModeBy: 'crash-loop', safeModeAt: at }) as string).split('\n')
    expect(lines.slice(0, 2)).toEqual([
      'Safe Mode is on: no plugin runs',
      'the Host stopped 3 times within 10 minutes while starting plugins (2026-12-04 09:30:05); turn off or remove the plugin at fault, then astera plugins safe-mode --off'
    ])
    // Turned on by a person: only that it is on
    const person = (humanFor('plugins-list', { plugins: [row], kept: [], safeMode: true }) as string).split('\n')
    expect(person[0]).toBe('Safe Mode is on: no plugin runs')
    expect(person[1]).not.toContain('the Host stopped')
  })

  // PE-D part 1: a new copy under its check, and the last rollback, as the app shows them
  it('plugins get and list say checking and the rollback', () => {
    const rolledBack = { from: '1.1.0', to: '1.0.0', reason: 'activate threw: boom', at: 1 }
    const plain = { id: 'a', version: '1.1.0', status: 'running', enabled: true }
    expect(humanFor('plugins-get', { ...plain, checking: true })).toBe(`checking that it starts\n${humanFor('projects-get', plain)}`)
    expect(humanFor('plugins-get', { ...plain, version: '1.0.0', rolledBack })).toBe(
      `rolled back from 1.1.0 to 1.0.0: activate threw: boom\n${humanFor('projects-get', { ...plain, version: '1.0.0' })}`
    )
    // The install's answer says the check began, once, and keeps its operation id among the fields
    const installed = humanFor('plugins-install', { ...plain, checking: true, operationId: 'op-1', activation: 'checking' }) as string
    expect(installed).toBe(`checking that it starts\n${humanFor('projects-get', { ...plain, operationId: 'op-1' })}`)
    // An update to a disabled plugin is checked once it starts
    expect(humanFor('plugins-catalog-install', { ...plain, status: 'disabled', enabled: false, activation: 'checking' })).toBe(
      `checked once it starts\n${humanFor('projects-get', { ...plain, status: 'disabled', enabled: false })}`
    )
    const out = humanFor('plugins-list', {
      plugins: [
        { id: 'a', version: '1.1.0', status: 'running', trust: 'trusted', permissions: [], checking: true, source: { kind: 'folder', path: '/a' } },
        { id: 'b', version: '1.0.0', status: 'running', trust: 'trusted', permissions: [], rolledBack, source: { kind: 'folder', path: '/b' } },
        { id: 'c', version: '1.0.0', status: 'running', trust: 'trusted', permissions: [], source: { kind: 'folder', path: '/c' } }
      ]
    }) as string
    const [a, b, c] = out.split('\n')
    expect(a).toMatch(/checking that it starts$/)
    expect(b).toMatch(/rolled back from 1\.1\.0 to 1\.0\.0: activate threw: boom$/)
    expect(c).not.toMatch(/checking|rolled back/)
  })
})

// PE-B part 1: astera plugins grants
describe('plugins grants, for a person', () => {
  it('lists origins, secrets and stored size', () => {
    const body = {
      id: 'http-client',
      origins: [
        { origin: 'https://api.example.com', access: 'send', private: false, at: 1, by: 'install' },
        { origin: 'http://localhost:3000', access: 'read', private: true, at: 2, by: 'prompt' }
      ],
      secrets: [{ name: 'token', origins: ['https://api.example.com'] }],
      storageBytes: 2048
    }
    expect(humanFor('plugins-grants', body)).toBe(
      [
        'https://api.example.com  read and send  (allowed at install)',
        'http://localhost:3000  read, this computer or local network  (allowed when asked)',
        'secret token: sent to https://api.example.com',
        'stored panel state: 2048 bytes'
      ].join('\n')
    )
    expect(humanFor('plugins-grants', { id: 'x', origins: [], secrets: [], storageBytes: 2 })).toBe(['no addresses allowed', 'no secrets', 'stored panel state: 2 bytes'].join('\n'))
  })
})

// Final review m16: a revoke that matched nothing says so before the list
describe('plugins grants --revoke-origin that matched nothing', () => {
  it('says nothing was taken back', () => {
    const out = humanFor('plugins-grants', { id: 'x', origins: [], secrets: [], storageBytes: 2, changed: false })
    expect(out?.split('\n')[0]).toBe('nothing was taken back: no such address or secret')
    expect(humanFor('plugins-grants', { id: 'x', origins: [], secrets: [], storageBytes: 2, changed: true })?.split('\n')[0]).toBe('no addresses allowed')
  })
})

// PE-B part 2: a check that could not tell says so under its row while its question waits
describe('runs checks --human, a check that could not tell', () => {
  it('says it could not tell, in its own words', () => {
    const out = humanFor('runs-checks', {
      runId: 'run_1',
      tasks: [
        {
          id: 't1',
          title: 'api',
          status: 'blocked',
          validation: { status: 'pending', checks: [{ configId: 'plugin:s', name: 'Sonar', status: 'error', unknown: true, summary: 'still pending after 30 minutes (the plugin said: queued)' }] },
          review: { status: 'not-required' },
          failureSummary: null
        }
      ]
    })
    expect(out).toContain('  Sonar could not tell: still pending after 30 minutes (the plugin said: queued)')
    expect(out).not.toContain('could not run')
  })
})
