// A machine of the release checks with the questions its scenarios ask of it: whose the Host is, what version runs, who
// the Runtime is to the computers paired with it.
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { until } from './answers.mjs'
import { PERSON, retry } from './machine.mjs'
import { HOME, asking, cliOn } from './person.mjs'

export const wait = (ms) => new Promise((r) => setTimeout(r, ms))

export const is = (got, want, what) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${what}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`)
}
export const has = (text, part, what) => {
  if (!String(text).includes(part)) throw new Error(`${what}: "${part}" is not in ${JSON.stringify(text).slice(0, 500)}`)
}

/** The Host package in a folder: its deb, its tarball and their version. */
export const packageIn = (dir) => {
  const deb = readdirSync(dir).find((f) => /^astera-host_.*_amd64\.deb$/.test(f))
  if (!deb) throw new Error(`${dir} has no Host package`)
  const version = deb.slice('astera-host_'.length, -'_amd64.deb'.length)
  const folder = `astera-host-${version}-linux-x64`
  return { version, folder, deb: join(dir, deb), tarball: join(dir, `${folder}.tar.gz`) }
}

export function computer(m) {
  const cli = cliOn(m)
  const ask = asking(cli)
  const status = () => ask(['runtime', 'status'])
  const unit = (property) => m.sh(`systemctl --user show astera-runtime -p ${property} --value`)
  const hostPid = async () => {
    const d = await ask(['host', 'status'])
    if (!d.running) throw new Error('no Host runs')
    return d.pid
  }
  const pathOf = async (pid) => (await m.sh(`tr '\\0' '\\n' < /proc/${pid}/environ | grep ^PATH=`)).slice('PATH='.length)
  return {
    ...m,
    cli,
    ask,
    status,
    unit,
    hostPid,
    pathOf,
    check: async (id) => (await status()).checks.find((c) => c.id === id),
    /** As a person installs a deb: apt, over whatever is there. The lists are a download and tried again; a package that
     *  does not install is not one, whatever apt says of it. */
    async install(file) {
      await m.copy(file, `${HOME}/release-check/install.deb`)
      await retry(3, () => m.root('apt-get update -qq'), 'apt-get update')
      return m.root(`DEBIAN_FRONTEND=noninteractive apt-get install -y -o Acquire::Retries=3 --allow-downgrades ${HOME}/release-check/install.deb`)
    },
    /** The processes that run from the installed package, one a line. */
    async processes() {
      const r = await m.ssh('pgrep -af /opt/astera-host/')
      // 1 is pgrep's "none": anything else is an ask that did not work, and its empty answer says nothing
      if (r.code > 1 || r.code === null) throw new Error(`pgrep: exit ${r.code}: ${r.stderr}`)
      return r.stdout.trim()
    },
    /** Waits for a Host of `version` with its Gateway ready, and gives its pid. `not`: a pid it must not be. */
    running: (version, not) =>
      until(
        async () => {
          const s = await status()
          const pid = s.host === 'running' ? await hostPid() : null
          return s.host === 'running' && s.gateway?.state === 'ready' && s.hostVersion === version && pid !== not
            ? { value: pid }
            : { seen: { host: s.host, hostVersion: s.hostVersion, gateway: s.gateway, pid } }
        },
        { what: `a Host of ${version}${not ? ` other than ${not}` : ''}`, ms: 150_000 }
      ),
    /** The Host is the service's: its child, with the PATH the unit gives, and the only one. Gives its pid. */
    async owned() {
      const pid = await hostPid()
      is(Number((await m.sh(`ps -o ppid= -p ${pid}`)).trim()), Number(await unit('MainPID')), "the Host's parent")
      is(await pathOf(pid), /(?:^|\s)PATH=(\S+)/.exec(await unit('Environment'))?.[1], "the Host's PATH")
      is(await m.sh(`pgrep -u ${PERSON} -fc 'out/main/host\\.js'`), '1', 'the Hosts that run')
      return pid
    },
    /** Waits until nobody is logged in, and then for what logind does about it. */
    async loggedOut() {
      const state = () => m.root(`loginctl show-user ${PERSON} -p State --value 2>/dev/null || echo gone`)
      await until(
        async () => {
          const s = await state()
          return s === 'lingering' || s === 'gone' ? { value: true } : { seen: s }
        },
        { what: 'the last session ending', ms: 40_000 }
      )
      // Ten seconds after a last logout logind ends what the person left running (UserStopDelaySec), unless they linger
      await wait(15_000)
      is(await state(), 'lingering', 'the person with nobody logged in')
    },
    /** What a paired computer knows the Runtime by, and which computers are paired. */
    async identity() {
      const s = await status()
      const c = await ask(['runtime', 'clients'])
      return { listen: s.listen, port: s.port, fingerprint: s.fingerprint, clients: c.clients.map((x) => x.clientId) }
    }
  }
}
