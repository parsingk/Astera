// The last public release's profile, opened by the next version of this commit (release checks design §5.5): what a person
// who upgrades has. The records are the last release's own work, made by its Host with its command line. v1.5.11 is the
// app, whose command line makes no account and changes no setting, so for it those two files are written here, in the
// shape its app writes them (§5.1). The same is played with this build as the last release, since the first release that
// carries the Host package becomes the last one the moment it is out, and what is checked of it then must have run before.
import { differences, errorOf, until } from './answers.mjs'
import { has, is, wait } from './computer.mjs'
import { download, latestRelease, versionsProblem } from './last.mjs'
import { quoted, retry } from './machine.mjs'
import { HOME, PROJECT, addAccount, atWork, finished, letGo, newProject, settle, startJob, tasksOf } from './person.mjs'

const SECOND = `${HOME}/second project`
const PROFILE = `${HOME}/.config/astera`
/** None of them the default a new profile gets (src/core/settings/headlessSettings.ts) but the two that make its Host work
 *  with no app: Job Continuity, and the mark that says dispatch was migrated. */
const SETTINGS = { agentPermissionMode: 'yolo', jobContinuityEnabled: true, resumeStrategy: 'smart', orchAlwaysOnMigrated: true, firstRunAsked: true, firstSessionMade: true }

/** An older package put over a newer one's records: it refuses to start, and the service stays down. */
export async function refused(c, { older, newer }) {
  await c.install(older.deb)
  is((await c.status()).hostVersion, newer.version, 'the Host after an older package was put over it')
  const e = errorOf(await c.cli(['runtime', 'update', '--json']), 'an update to an older version')
  for (const v of [older.version, newer.version]) has(e.message, v, 'why it does not change')
  await c.sh('systemctl --user restart astera-runtime')
  await until(
    async () => {
      const state = await c.unit('ActiveState')
      return state === 'failed' ? { value: true } : { seen: state }
    },
    { what: 'the service giving up', ms: 60_000 }
  )
  is([await c.unit('Result'), await c.unit('ExecMainStatus')], ['exit-code', '78'], 'how the service ended')
  const restarts = await c.unit('NRestarts')
  // RestartSec is 5, so a loop shows within this; there is no event that says "it did not start again"
  await wait(12_000)
  is([await c.unit('ActiveState'), await c.unit('NRestarts')], ['failed', restarts], 'the service twelve seconds later')
  const said = await c.sh('journalctl --user -u astera-runtime --no-pager -n 40; tail -n 20 ~/.config/astera/host/host.log')
  for (const part of [newer.version, 'astera runtime restore']) has(said, part, 'what the older version says')
}

/** The page's own lines (docs/remote-runtime.md, Linux). */
export const SERVICE_ON = 'systemctl --user daemon-reload && systemctl --user enable --now astera-runtime'

/** Where the records come from: the last public release, as an install has them. */
export const fromTheLastRelease = ({ now, next, work }) => ({
  id: 'M',
  name: 'the last release’s records',
  async last() {
    const l = await retry(3, latestRelease, 'asking for the last release')
    const problem = versionsProblem({ now: now.version, next: next.version, last: l.version })
    if (problem) throw new Error(problem)
    return { ...l, file: await retry(3, () => download(l.asset, work), `the download of ${l.asset.name}`) }
  }
})
/** This build, as it will be the last release once it is out. */
export const fromThisBuild = ({ now }) => ({
  id: 'N',
  name: 'this build’s records, as the last release’s will be',
  last: async () => ({ tag: 'this build', version: now.version, kind: 'host-package', file: now.deb })
})

export function records({ now, next, box, dump }, from) {
  const s = { last: null, runs: {}, jobs: {}, atRest: '' }
  const isApp = () => s.last.kind === 'app'

  /** Everything the command line says of the records, by question. */
  const said = async (ask) => {
    const out = { projects: await ask(['projects', 'list']), accounts: await ask(['accounts', 'list']), jobs: await ask(['jobs', 'list']) }
    for (const [name, job] of Object.entries(s.jobs)) out[`job ${name}`] = await ask(['jobs', 'get', '--id', job])
    for (const [name, run] of Object.entries(s.runs)) {
      out[`run of ${name}`] = await ask(['runs', 'get', '--id', run])
      out[`tasks of ${name}`] = await tasksOf(ask, run)
    }
    return out
  }

  return {
    name: from.name,
    open: async () => {
      s.last = await from.last()
      const c = await box(`records-${from.id.toLowerCase()}`)
      console.log(`the last release is ${s.last.tag}, by its ${isApp() ? 'app' : 'Host package'}`)
      await c.install(s.last.file)
      await settle(c, now)
      await newProject(c, SECOND)
      if (isApp()) {
        // The app's command line, as Settings › CLI starts it
        await c.sh(`printf '#!/bin/sh\\nELECTRON_RUN_AS_NODE=1 exec /opt/Astera/astera /opt/Astera/resources/app.asar/out/main/cli.js "$@"\\n' > ~/.local/bin/astera && chmod +x ~/.local/bin/astera`)
        const put = (name, json) => c.sh(`mkdir -p ${PROFILE} && printf %s ${quoted(JSON.stringify(json, null, 2))} > ${PROFILE}/${name}`)
        await put('accounts.json', { accounts: [{ id: 'acct_last', label: 'stand-in', configDir: `${HOME}/stand-in-account`, color: '#c15f3c', createdAt: '2026-12-01T00:00:00.000Z', provider: 'claude' }], dismissedDirs: [] })
        await put('app-settings.json', SETTINGS)
      }
      return c
    },
    close: (c) => c?.close(),
    dump: dump(`records-${from.id.toLowerCase()}`),
    scenarios: [
      {
        id: `${from.id}1`,
        name: 'they read as they did',
        run: async (c) => {
          await c.ask(['host', 'start'])
          let account = 'acct_last'
          if (!isApp()) {
            account = await addAccount(c.ask)
            await c.ask(['settings', 'set', '--permission-mode', 'skip', '--job-continuity', 'on'])
          }
          for (const p of [PROJECT, SECOND]) await c.ask(['projects', 'add', '--path', p])
          const make = async (name, o) => {
            const j = await startJob(c.ask, { name, account, ...o })
            s.jobs[name] = j.job
            if (j.run) s.runs[name] = j.run
            return j.run
          }
          await finished(c, c.ask, await make('done', { tasks: [{}] }), 'done', 1)
          const paused = await make('paused', { project: SECOND, tasks: [{ held: 'never' }] })
          await atWork(c, c.ask, paused, 'paused 1')
          await c.ask(['runs', 'stop', '--id', paused])
          await make('planned', { tasks: [{}], run: false })
          await atWork(c, c.ask, await make('half', { tasks: [{}, { held: 'half' }] }), 'half 2')
          const before = await said(c.ask)
          // An answer that said nothing would be the same after, too
          is([before.projects.projects.length, before.accounts.accounts.length, before.jobs.jobs.length, before['tasks of half'].length], [2, 1, 4, 2], 'the projects, accounts, Jobs and Tasks of the last release')
          s.atRest = await c.sh(`cd ${PROFILE} && sha256sum accounts.json app-settings.json`)

          // As a person changes over: the newer package over it, then `runtime update --now`, as the last release cannot wait
          if (isApp()) await c.sh('rm ~/.local/bin/astera')
          await c.install(next.deb)
          is((await c.ask(['runtime', 'update', '--now'], { ms: 180_000 })).state, 'changed', 'the change')
          is((await c.ask(['host', 'status'])).version, next.version, 'the Host')
          // Times and versions are not the records'. The Job at work moves on by itself: M2 looks at that one
          const moved = differences(before, await said(c.ask), { ignore: /At$|[vV]ersion$/ }).filter((d) => !/^(run of|tasks of|job) half\b/.test(d))
          is(moved, [], 'what the records say differently')
          const g = await c.ask(['settings', 'get'])
          is([g.permissionMode, g.jobContinuity], ['skip', true], 'the settings')
          if (isApp()) is(JSON.parse(await c.sh(`cat ${PROFILE}/app-settings.json`)), SETTINGS, 'the settings file')
        }
      },
      {
        id: `${from.id}2`,
        name: 'the Job that was at work goes on and ends',
        run: async (c) => {
          await atWork(c, c.ask, s.runs.half, 'half 2', 2)
          is((await tasksOf(c.ask, s.runs.half))[0].status, 'completed', 'the Task that had ended')
          await letGo(c, 'half')
          await finished(c, c.ask, s.runs.half, 'half', 2)
        }
      },
      {
        id: `${from.id}3`,
        name: 'what the last release wrote is kept, and can be gone back to',
        run: async (c) => {
          const { copies } = await c.ask(['runtime', 'restore'])
          is(copies.length, 1, 'the number of copies')
          is(await c.sh(`cd ${PROFILE}/version-copies/${copies[0].name} && sha256sum accounts.json app-settings.json`), s.atRest, 'the copy')
          // The app from before the rule starts on anything: there is no refusal to see until a release has the rule
          if (isApp()) return
          // Under the service, which is what has to stay down. The Host that runs is not its own yet: turned off with the
          // ended Jobs' idle agents, and on again, it is
          await c.sh(`loginctl enable-linger $USER && ${SERVICE_ON}`)
          await c.ask(['runtime', 'shutdown', '--force'], { ms: 60_000 })
          is((await c.ask(['runtime', 'start'], { ms: 60_000 })).startedByService, true, 'whether the service started the Host')
          await c.running(next.version)
          await refused(c, { older: { version: s.last.version, deb: s.last.file }, newer: next })
          await c.ask(['runtime', 'restore', '--copy', copies[0].name])
          await c.sh('systemctl --user start astera-runtime')
          await c.running(s.last.version)
          is((await tasksOf(c.ask, s.runs.done)).map((t) => t.status), ['completed'], 'the finished Job after the restore')
        }
      }
    ]
  }
}
