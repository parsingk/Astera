// What a person sets up on a server before they use it, and what the scenarios of both jobs ask of it (release checks
// design §5.4 to §5.6): the stand-in agent, an account, a project whose path has a space and Hangul in it, Jobs.
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dataOf, until } from './answers.mjs'
import { PERSON, quoted } from './machine.mjs'

const here = dirname(fileURLToPath(import.meta.url))
export const HOME = `/home/${PERSON}`
export const PROJECT = `${HOME}/작업 공간/proj`
export const GO = `${HOME}/release-check/go`
export const PORT = 47831

/** `astera` on the machine, as its person runs it in a login shell. */
export const cliOn = (m) => (args, o) => m.ssh(['astera', ...args].map(quoted).join(' '), o)

/** `cli` as questions with answers: throws what went wrong. */
export const asking = (cli) => async (args, o) => dataOf(await cli([...args, '--json'], o), `astera ${args.slice(0, 2).join(' ')}`)

/** The stand-in agent and a project, with nothing of Astera asked yet. Its Node is the package's, taken out of the
 *  tarball, so that it runs the same whatever is installed. */
export async function settle(m, { tarball }) {
  await m.copy(tarball, `${HOME}/release-check/package.tar.gz`)
  await m.copy(join(here, 'agent.mjs'), `${HOME}/release-check/agent.mjs`)
  await m.sh(`cd ~/release-check && tar -xzf package.tar.gz --strip-components=3 --wildcards '*/node/bin/node' && rm package.tar.gz
mkdir -p ~/.local/bin ${GO} ~/stand-in-account
printf '#!/bin/sh\\nexec "$HOME/release-check/node" "$HOME/release-check/agent.mjs" "$@"\\n' > ~/.local/bin/claude
chmod +x ~/.local/bin/claude
chmod 700 ~/stand-in-account
echo '{}' > ~/stand-in-account/.credentials.json
git config --global user.name 'Box Person'
git config --global user.email 'box@example.invalid'
git config --global init.defaultBranch main`)
  await newProject(m, PROJECT)
}

export async function newProject(m, folder) {
  await m.sh(`mkdir -p ${quoted(folder)} && cd ${quoted(folder)} && git init -q && printf 'first\\n' > README.md && git add -A && git commit -qm first`)
}

/** The account the stand-in works under, registered as a person registers one. */
export const addAccount = async (ask) => (await ask(['accounts', 'add', '--provider', 'claude', '--label', 'stand-in', '--config-dir', `${HOME}/stand-in-account`])).id

/** A Job of one Task for each of `tasks`, started. A Task's `held: name` keeps it at work until `letGo(name)`. */
export async function startJob(ask, { name, account, project = PROJECT, tasks, concurrency = 1, run = true }) {
  const job = (await ask(['jobs', 'create', '--objective', name, '--cwd', project, '--concurrency', String(concurrency)])).id
  for (const [i, t] of tasks.entries()) {
    const todo = { write: `${name}-${i + 1}.txt`, text: `${name} ${i + 1}`, ...(t.held ? { waitFor: `${GO}/${t.held}` } : {}) }
    await ask(['tasks', 'add', '--job', job, '--title', `${name} ${i + 1}`, '--spec', `release-check: ${JSON.stringify(todo)}`, '--account', account])
  }
  return { job, run: run ? (await ask(['jobs', 'run', '--id', job])).id : null }
}
export const letGo = (m, name) => m.sh(`touch ${GO}/${name}`)
export const holdAgain = (m, name) => m.sh(`rm -f ${GO}/${name}`)

/** A Run's Tasks, by title. */
export const tasksOf = async (ask, run) => {
  const { tasks } = await ask(['tasks', 'list', '--run', run])
  return [...tasks].sort((a, b) => (a.title < b.title ? -1 : 1))
}

/** Waits until the agent of the Run's Task called `title` has started, `times` times in all. */
export const atWork = (m, ask, run, title, times = 1) =>
  until(
    async () => {
      const t = (await tasksOf(ask, run)).find((x) => x.title === title)
      if (!t) return { seen: `no Task ${title}` }
      const starts = Number(await m.sh(`grep -c ' ${t.id} started ' ~/release-check/agent.log || true`))
      return starts >= times ? { value: t } : { seen: `${title} is ${t.status}, its agent started ${starts} times` }
    },
    { what: `start ${times} of the agent of ${title}`, ms: 120_000 }
  )

/** Waits until the Run is done well, every Task with its one commit. */
export async function finished(m, ask, run, name, tasks, project = PROJECT) {
  const d = await ask(['runs', 'wait', '--id', run, '--timeout-ms', '180000'], { ms: 200_000 })
  if (d.state !== 'completed') throw new Error(`${name} ended ${JSON.stringify(d).slice(0, 600)}`)
  const log = await m.sh(`cd ${quoted(project)} && git log --all --format=%s`)
  for (let i = 1; i <= tasks; i++) {
    const commits = log.split('\n').filter((l) => l === `add ${name}-${i}.txt`).length
    if (commits !== 1) throw new Error(`${name}-${i}.txt has ${commits} commits, not one:\n${log}`)
  }
}

/** The logs a failure is read by. Everything in them was made by the check. */
export const logsOf = async (m, profile = '~/.config/astera') => {
  const r = await m.ssh(
    `for f in host/host.log host/host-stderr.log; do echo "== $f"; tail -n 200 ${profile}/$f 2>&1; done
echo '== agent.log'; tail -n 80 ~/release-check/agent.log 2>&1
echo '== the service'; systemctl --user status astera-runtime --no-pager 2>&1 | head -40; journalctl --user -u astera-runtime --no-pager -n 120 2>&1
echo '== status'; astera runtime status --json 2>&1
echo '== processes'; ps -u ${PERSON} -o pid,ppid,etimes,args 2>&1 | cut -c1-200`,
    { ms: 60_000 }
  )
  return r.stdout + r.stderr
}
