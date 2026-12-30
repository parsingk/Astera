// Two projects for the tests of what a phone reads (Mobile M1 design §8): one it was given and one it was not. Every text, id
// and path of the second carries `SECRET-B`, so whatever leaks through whatever field is found by one search. Every text of
// the first that is not a name carries `CONTENT-A`. The second has a folder inside the first one's too, whose Job names no
// project: the nearest root owns it, not the one the phone may see.
import type { OrchState } from '../orchestration/state'

export const SECRET = 'SECRET-B'
export const CONTENT = 'CONTENT-A'
const AT = '2026-12-29T00:00:00.000Z'

export interface Side {
  project: string
  job: string
  run: string
  task: string
  question: string
  dispatch: string
  worker: string
  coordinator: string
}
const idsOf = (tag: string): Side => ({
  project: `prj_${tag}`,
  job: `job_${tag}`,
  run: `run_${tag}`,
  task: `task_${tag}`,
  question: `gate_${tag}`,
  dispatch: `disp_${tag}`,
  worker: `term_worker_${tag}`,
  coordinator: `term_coord_${tag}`
})
export const MINE = idsOf('a')
export const THEIRS = idsOf(SECRET)
export const NESTED = idsOf(`${SECRET}_nested`)

/** One project's records with every field a text can hide in. `name` marks what is a name, `text` everything else. */
function side(ids: Side, root: string, name: string, text: string, byFolder: boolean): Record<string, unknown[]> {
  const check = { configId: `cfg_${name}`, name: `${name} check`, status: 'failed', exitCode: 1, outputTail: `${text} tail`, summary: `${text} summary`, diagnostics: [{ message: `${text} diagnostic`, file: `${text}.ts`, detail: `${text} detail` }], externalUrl: `https://x/${text}`, startedAt: AT, endedAt: AT }
  const issue = { id: 'i1', severity: 'major', blocking: true, title: `${text} issue`, description: `${text} description`, file: `${text}.ts`, line: 1, suggestedFix: `${text} fix` }
  return {
    projects: [{ id: ids.project, path: root, name: `${name} project`, addedAt: AT }],
    jobs: [
      {
        id: ids.job,
        objective: `${name} job\n${text} the rest of the objective`,
        cwd: root,
        ...(byFolder ? {} : { projectId: ids.project }),
        createdAt: AT,
        createdBy: { kind: 'controller', clientId: `cli_${SECRET}`, name: `${SECRET} laptop` },
        pausedBy: { reason: 'controller-revoked', clientId: `cli_${SECRET}`, name: `${SECRET} laptop`, at: AT },
        placed: { key: `key_${SECRET}`, from: `${SECRET} computer`, base: 'b0' },
        source: { id: 'src', itemId: '7', label: `${name} label`, title: `${text} source`, url: `https://x/${text}` }
      }
    ],
    runs: [
      {
        id: ids.run,
        jobId: ids.job,
        ordinal: 1,
        createdAt: AT,
        coordinatorSessionId: ids.coordinator,
        worktree: root,
        git: { repo: root, base: 'b0', head: 'h0' },
        report: { version: 1, runId: ids.run, job: `${text} report`, ordinal: 1, outcome: 'completed', startedAt: AT, endedAt: AT, tasks: [], caveats: [] },
        githubState: { reportComment: { url: `https://x/${text}` }, pr: { title: `${text} pull request`, url: `https://x/${text}` }, log: [{ at: AT, event: 'pushed', text: `${text} github` }], seq: 1 }
      }
    ],
    tasks: [
      {
        id: ids.task,
        runId: ids.run,
        title: `${name} task`,
        spec: `${text} spec`,
        deps: [],
        status: 'dispatched',
        result: `${text} result`,
        filesModified: [`${text}.ts`],
        acceptanceCriteria: [`${text} criterion`],
        revisionRequests: [{ revision: 1, instruction: `${text} instruction`, by: `${text} person`, at: AT }],
        checks: [check],
        lastFailure: `${text} failure`,
        reviewIssues: [issue],
        findingStates: { [`${text}:1`]: { kind: 'review', source: `${text} source`, state: 'open', note: `${text} note`, history: [] } },
        completionOverride: { reason: `${text} reason`, at: AT },
        suspiciousFiles: [`${text}.env`],
        consecutiveFailures: 0,
        createdAt: AT,
        updatedAt: AT
      }
    ],
    dispatches: [
      {
        id: ids.dispatch,
        taskId: ids.task,
        provider: 'claude',
        accountId: 'acc_1',
        sessionId: ids.worker,
        cwd: root,
        specPath: `${root}/spec.md`,
        startedAt: AT,
        workerState: 'running',
        retained: false,
        report: `${text} worker report`,
        askedFindings: [{ ref: 'r', text: `${text} finding` }],
        git: { repo: root, base: 'b0', head: 'h0' }
      }
    ],
    messages: [
      { id: `msg_${ids.run}`, runId: ids.run, type: 'question', taskId: ids.task, dispatchId: ids.dispatch, subject: `${text} subject`, body: `${text} body`, options: [`${text} option`], filesModified: [`${text}.ts`], answered: true, answerBody: `${text} answer`, createdAt: AT }
    ],
    deliveries: [{ id: `del_${ids.run}`, runId: ids.run, messageIds: [`msg_${ids.run}`], createdAt: AT }],
    gates: [{ id: ids.question, runId: ids.run, taskId: ids.task, question: `${text} question`, options: [`${text} choice`], status: 'open', resolution: `${text} resolution`, createdAt: AT, chosenReviewer: `${text} reviewer` }]
  }
}

/** The state, over real folders when a test reads files: the first project's root and the second's. */
export function phoneTestState(roots: { mine: string; theirs: string } = { mine: 'D:/a', theirs: `D:/${SECRET}` }): OrchState {
  const sides = [
    side(MINE, roots.mine, 'NAME-A', CONTENT, false),
    side(THEIRS, roots.theirs, SECRET, SECRET, false),
    side(NESTED, `${roots.mine}/${SECRET}-inner`, SECRET, SECRET, true)
  ]
  const of = (k: string): unknown[] => sides.flatMap((s) => s[k])
  return {
    jobs: of('jobs'),
    runs: of('runs'),
    tasks: of('tasks'),
    dispatches: of('dispatches'),
    messages: of('messages'),
    deliveries: of('deliveries'),
    gates: of('gates'),
    projects: of('projects'),
    placements: [{ key: `key_${SECRET}`, jobId: MINE.job, at: AT }],
    owedStops: [{ runtimeId: `rt_${SECRET}`, key: `key_${SECRET}`, at: AT }],
    silentRemotes: [{ runtimeId: `rt_${SECRET}`, at: AT }]
  } as unknown as OrchState
}
