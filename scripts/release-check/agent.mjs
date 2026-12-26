#!/usr/bin/env node
// Stands in for Claude in the release checks (release checks design §5.2): the Host starts it in a terminal with a Task's
// instructions, as it starts Claude, and it does the one thing the Task's `release-check:` line says, commits when it is
// told to, and reports with the command the instructions give. It signs in to nothing and opens no connection.
//
// The line: release-check: {"write":"one.txt","text":"one","waitFor":"/path","outcome":"succeeded"}
// `waitFor` holds the Task at work until that file is there.
import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'

/** What these arguments ask for. Throws for anything this stand-in does not know, so that a change of what the Host
 *  starts shows as itself. */
export function planOf(args, readFile) {
  if (args.length === 1 && args[0] === '--version') return { version: true }
  const file = /^Read (.+) and follow the instructions in it$/.exec(args.at(-1) ?? '')?.[1]
  if (file === undefined) throw new Error(`the stand-in does not know these arguments: ${JSON.stringify(args)}`)
  const text = readFile(file)
  if (text === null) throw new Error(`${file} cannot be read`)
  const ids = /--task-id (\S+) --dispatch-id (\S+)/.exec(text)
  const line = /^release-check: (\{.*\})$/m.exec(text)?.[1]
  if (!ids || line === undefined) throw new Error(`${file} has no ${ids ? 'release-check line' : 'report command'}`)
  return { taskId: ids[1], dispatchId: ids[2], commit: /^## Commit obligation/m.test(text), todo: JSON.parse(line) }
}

async function main() {
  const log = join(homedir(), 'release-check', 'agent.log')
  mkdirSync(dirname(log), { recursive: true })
  const say = (s) => appendFileSync(log, `${new Date().toISOString()} ${process.pid} ${s}\n`)
  const git = (...args) => {
    const r = spawnSync('git', args, { encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
    return r.stdout
  }
  let plan
  try {
    plan = planOf(process.argv.slice(2), (p) => (existsSync(p) ? readFileSync(p, 'utf8') : null))
  } catch (e) {
    say(e.message)
    console.error(e.message)
    process.exit(64)
  }
  if (plan.version) return void console.log('0.0.0 (stand-in)')
  const { write, text, waitFor, outcome = 'succeeded' } = plan.todo
  say(`${plan.taskId} started in ${process.cwd()} PATH=${process.env.PATH}`)
  console.log(`at work on ${write}`)
  while (waitFor && !existsSync(waitFor)) await new Promise((r) => setTimeout(r, 200))
  writeFileSync(write, `${text}\n`)
  if (plan.commit) {
    git('add', '--', write)
    // Started again after it had committed, it has nothing left to commit
    if (git('status', '--porcelain', '--', write) !== '') git('commit', '-qm', `add ${write}`, '--', write)
  }
  const r = spawnSync(
    process.env.ASTERA_CLI ?? 'astera',
    ['send', '--type', 'worker_done', '--task-id', plan.taskId, '--dispatch-id', plan.dispatchId, '--outcome', outcome, '--subject', `wrote ${write}`, '--body', '-', '--files-modified', write, '--json'],
    { input: `Wrote ${write}.`, encoding: 'utf8' }
  )
  say(`${plan.taskId} reported: exit ${r.status} ${r.stdout}${r.stderr}`)
  // At its prompt, as an agent is, until the Host ends it
  console.log('> ')
  process.stdin.resume()
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) await main()
