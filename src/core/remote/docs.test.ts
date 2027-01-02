// The Remote Runtime docs say what v1 promises and asks of a person (design §6 Phase 11 acceptance, v1 §31 and §32):
// each sentence below is one a person acts on, so losing it in an edit is a regression.
import { describe, it, expect } from 'vitest'
import { DISK_DANGER_BYTES, DISK_WARN_BYTES, GIB, USED_DANGER_PERCENT, USED_WARN_PERCENT } from './overview'
import { LIMIT_DEFAULTS, LIMIT_RANGES } from './limits'
import { REMOTE_ERROR_CODES, exitCodeFor } from '../orchestration/cliOutput'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { COPIED_FILES, COPIES_KEPT } from '../profile/versionCopies'
import { logFileOf } from '../log/logFiles'
import { REVIEW_LOG_KEEP, REVIEW_LOG_MAX_AGE_MS, REVIEW_LOG_MAX_BYTES } from '../orchestration/exec/externalReviewIo'
import { HOST_STDERR_LIVE_MAX, LSP_LOG_KEEP_MS } from '../../host/logBounds'
import { PHONE_IDLE_MS, PHONE_OFFER_MS } from '../../host/phones'
import { PHONE_ACTIONS } from './phoneGrant'

const root = path.join(__dirname, '../../..')
const read = (f: string): string => readFileSync(path.join(root, f), 'utf8')
/** One section, from its heading to the next heading of the same or a higher level (review M2: a pattern over the
 *  whole page would match words of another section). */
const section = (doc: string, heading: string): string => {
  const at = doc.indexOf(`\n${heading}\n`)
  if (at < 0) return ''
  const level = heading.match(/^#+/)![0].length
  const rest = doc.slice(at + heading.length + 2)
  const end = rest.search(new RegExp(`\\n#{1,${level}} `))
  return end < 0 ? rest : rest.slice(0, end)
}

describe('docs/remote-runtime.md', () => {
  const doc = read('docs/remote-runtime.md')
  const says: Array<[string, RegExp]> = [
    ['the reboot promise', /back when its user logs in/],
    ['the crash promise', /crashed Host is back at once[^.]*astera runtime serve/],
    ['the skipped-schedule rule', /schedule time that passes while the Host is down is skipped, not fired late/],
    ['the Slack sentence', /follow the Runtime machine's own Slack settings/],
    // Host package design §5: a server with no desktop installs the Host package, and never needs the app
    ['the Linux support sentence', /Linux from the `\.deb`\. A Linux server with no desktop\s+installs the Host package/],
    ['pairing', /[Pp]air with the string the Runtime prints/],
    ['accounts', /signed in on the Runtime machine, in the Astera app or with `astera accounts add`/],
    ['MCP HTTP lan', /`lan`[^.]*not a secure (?:remote path|way)/],
    ['the MCP authority rule', /allowed only when all three agree/],
    ['stop order', /`astera runtime stop` before `astera host stop`/],
    ['the cost sentence', /Astera does not require a hosted relay or cloud service for Remote Runtime/],
    ['what full control can do', /Full control is the Runtime user's power/],
    ['that Jobs are not held to projects', /Jobs are not held to projects/],
    ['serve exit codes', /exits 0 when it is stopped[\s\S]{0,200}75 when an update begins[\s\S]{0,300}78 when this machine cannot start a Host/],
    ['the desktop app', /## Use it from the Astera app/],
    ['troubleshooting', /## Troubleshooting/],
    // Security audit fixes: what the person does differently because of them.
    ['the pairing string from stdin', /astera runtimes add --pair -/],
    ['replacing a Runtime under its id', /--replace/],
    ['what runtime status says about pairing', /burnedCodes[\s\S]{0,400}unsavedRevocations/],
    ['that agent sessions cannot open Remote', /refused inside an agent session/],
    ['what a change refused for the budget means', /`RUNTIME_OUTCOME_UNKNOWN` for a change, which ran/]
  ]
  for (const [what, re] of says) it(`says ${what}`, () => expect(doc).toMatch(re))
  it('no longer says a server with no desktop waits for v1.1', () => expect(doc).not.toMatch(/v1\.1/))
  it('no longer says a server with no desktop needs a desktop session once', () => expect(doc).not.toMatch(/desktop\s+session\s+once/))

  // Host package design §5: installing the Host package, checking it, and upgrading it, in its own section
  const install = '## Install on a server with no desktop'
  const installSays: Array<[string, RegExp]> = [
    ['the checksum check of the file that is installed', /grep ' astera-host_<version>_amd64\.deb\$' SHA256SUMS \| sha256sum -c -/],
    ['the signature check', /gpg --verify SHA256SUMS\.asc SHA256SUMS/],
    // Release checks design §5.7, §5.9: a person reads these against what their own computer says
    ["the key's fingerprint", /76DC F5D1 1BF5 0EB7 F759 {2}9EFB D8F7 7D17 A38B 2F09/],
    ['which computers it is for', /`uname -m`[^.]*`x86_64`/],
    ['where a file came from', /gh attestation verify astera-host_<version>_amd64\.deb --repo parsingk\/Astera \\\n {2}--signer-workflow parsingk\/Astera\/\.github\/workflows\/release\.yml/],
    ['what is in it', /astera-host-<version>-linux-x64\.spdx\.json/],
    ['the removal, the service first', /systemctl --user disable --now astera-runtime\nastera host stop\nsudo apt remove astera-host/],
    ['the removal of a tarball', /[Tt]he tarball[^.]*delete its folder, its link/],
    ['the deb install', /apt install \.\/astera-host_/],
    ['the tarball and its link', /tar -xzf astera-host-[\s\S]{0,300}~\/\.local\/bin\/astera/],
    ['what to read next', /astera runtime status/],
    // A newer package goes over a running Host, and one command changes to it (remote update design §5.9)
    ['the upgrade order', /[Uu]pgrad[\s\S]{0,300}(?:install|unpack)[\s\S]*astera runtime update/i]
  ]
  for (const [what, re] of installSays) it(`says ${what}, under ${install.slice(3)}`, () => expect(section(doc, install)).toMatch(re))
  it('the Linux recipe names the unit the deb installs', () => expect(section(doc, '### Linux')).toMatch(/\/usr\/lib\/systemd\/user\/astera-runtime\.service/))
  // Release checks design §5.11: `serve` only watches a Host a shell started, so the service comes first
  it('the Linux recipe turns the service on before the Runtime, and says how to hand over a Host that runs already', () => {
    const linux = section(doc, '### Linux')
    const [enable, linger, start] = ['systemctl --user enable --now astera-runtime', 'loginctl enable-linger $USER', '\nastera runtime start'].map((s) => linux.indexOf(s))
    expect(enable).toBeGreaterThan(0)
    expect(linger).toBeGreaterThan(enable)
    expect(start).toBeGreaterThan(linger)
    expect(linux.replace(/\s+/g, ' ')).toMatch(/started before the service keeps the `PATH` it was started with.*`astera host stop`/)
    expect(doc.replace(/\s+/g, ' ')).not.toMatch(/restart astera-runtime`, which gives the Host the unit's PATH/)
  })
  it('the fingerprint on the page is the one a release is checked by', () => {
    const key = /SIGNING_KEY = '([0-9A-F]{40})'/.exec(read('scripts/release-assets.mjs'))![1]
    expect(section(doc, install).replace(/ /g, '')).toContain(key)
  })
  it('troubleshooting points at the status checks', () => expect(section(doc, '## Troubleshooting')).toMatch(/`astera runtime status`[^.]*checks/))

  // Headless runtime design §7: what a person does on a Runtime where the app never runs, in its own section
  const headless = '## Set up a Runtime with no desktop'
  const headlessSays: Array<[string, RegExp]> = [
    ['accounts add and its sign-in line', /astera accounts add --provider claude[\s\S]{0,600}signIn/],
    ['what runtime start writes', /settingsCreated[\s\S]{0,400}ask mode/],
    // Final review Important 4: a profile the app opened once keeps the app's defaults, and the person is told to check
    ['that a file the app wrote keeps the app\'s defaults', /app's\s+own defaults are skip and Job Continuity off[\s\S]{0,200}astera settings\s+get/],
    ['the settings command and the consent', /astera settings set --permission-mode skip[\s\S]{0,600}consent/],
    ['that the app owns the files while it runs', /app is running on this profile/],
    ['the BLOCKED mark and that Astera never answers it', /BLOCKED[\s\S]{0,800}never\s+answers/],
    ['runs wait stops with 8', /`runs wait`[^.]*exits? 8/],
    ['cleaning up Runs', /astera --runtime \S+ runs delete --id/]
  ]
  for (const [what, re] of headlessSays) it(`says ${what}, under ${headless.slice(3)}`, () => expect(section(doc, headless)).toMatch(re))

  // Remote governance design §10.4: what this computer sees of a Runtime, how agents and sandboxed sessions count there,
  // and what a revoke does to scheduled Jobs, each in the section a person looks in.
  const seen = '## What this computer can see of a Runtime'
  const sectionSays: Array<[string, string, RegExp]> = [
    [seen, 'the report holds names only', /names, states and counts[^.]*never a value, a path, a command line or a Rule/],
    ['## Security', 'values stay', /Values stay on that computer\. Astera never copies them\./],
    [seen, 'the comparison', /missing, different, off, secret missing or same/],
    [seen, 'nothing installs from here', /[Nn]othing installs from (?:here|this computer)/],
    [seen, 'agents are agents there', /MCP client or a CLI inside an agent session counts as an agent on the Runtime/],
    [seen, 'sandboxed sessions read', /sandboxed session can (?:only )?read a Runtime/],
    ['## Revoke and remove', 'revoke pauses', /[Rr]evoking[^.]*pauses the scheduled Jobs it made/],
    ['## Revoke and remove', 'only the Runtime resumes', /[Oo]nly (?:a person on )?the Runtime (?:can )?resumes? them/],
    [seen, 'older CLIs', /older Astera CLI[^.]*counts as an agent[^.]*update Astera on the computer that CLI runs on/],
    [
      '### A sandboxed session only reads a Runtime',
      'the MCP no-session refusal',
      /MCP server whose client\s+passed it neither `ASTERA_SESSION` nor `ASTERA_GATEWAY_TOKEN`[^.]*refuses every\s+remote change/
    ],
    ['### A sandboxed session only reads a Runtime', 'that the sandbox rule is not a boundary', /not a hard boundary/]
  ]
  for (const [heading, what, re] of sectionSays) it(`says ${what}, under ${heading.replace(/^#+ /, '')}`, () => expect(section(doc, heading)).toMatch(re))

  // Remote preview design §10: previewing a web address on the Runtime's own loopback, in its own section. Compared
  // with the line breaks folded, so wrapping a paragraph again does not lose a sentence
  const flat = (text: string): string => text.replace(/\s+/g, ' ')
  const preview = '## Preview a web address on the remote'
  const previewSays: Array<[string, RegExp]> = [
    ['who may', /full-control pairing[^.]*over SSH/],
    ['that only a person opens one', /no CLI command, MCP tool, agent or plugin/],
    ['where an address is acted on', /run console.{0,200}terminal.{0,200}chat.{0,200}Markdown preview/],
    ['that it lasts as long as its tab', /lasts as long as its tab/],
    ['that it is a separate ssh connection with one forward added', /separate ssh connection with one forward added/],
    ["that the config's forwards open with it", /forwards your `~\/\.ssh\/config` has for that host open with it/],
    ['the port number rule', /same number.{0,300}another free port/],
    ['who can reach it here', /Any program on this computer can reach it/],
    ["a page's own requests to other ports", /page's own requests to another port.{0,300}this computer's port of that number/],
    ['that a page never opens a port', /A page never opens a port/],
    ["where a page's new window or move to an open port goes", /goes there only when you already opened that port of the same Runtime.{0,200}new window shows that port in a tab.{0,200}move stays in the tab/],
    ['that a tab keeps the ports it has been on until it closes', /tab that moved to another port.{0,200}keeps the connection of the port it came from until it closes/],
    // Final review 1: the app's own rule, whoever starts the load, and where Back then lands
    ["that a remote tab never loads this computer's own port, whoever starts the load", /never loads a port of this computer under the Runtime's name, whoever starts the load.{0,200}unless one of that Runtime's connections listens there/],
    ['where going back to a number the connection no longer has lands', /Going back to an address from before the connection took another number.{0,100}same page on the number it has now/],
    // Final review 4, 8: two settings of the person's config that the preview's connection does not take
    ["that a failed forward of the config does not end the connection", /fails to bind does not count against the preview.{0,100}does not end its connection, whatever `ExitOnForwardFailure` says/],
    ["that the config's log level is not the preview's", /`LogLevel` there is not used either/],
    ['what the tab says when it cannot show the page', /nothing is answering on the remote's port.{0,400}`AllowTcpForwarding` or `PermitOpen`/],
    // Final review 18: ssh does not say whose channel the remote refused
    ['that a blocked tunnel is said only when the page could not load', /said when the page could not load/]
  ]
  for (const [what, re] of previewSays) it(`says ${what}, under ${preview.slice(3)}`, () => expect(flat(section(doc, preview))).toMatch(re))
  it("scopes the ssh options to the Runtime's own connection, and points at the preview's", () =>
    expect(flat(section(doc, '## Connect over SSH'))).toMatch(
      /what the Runtime's own connection does: no terminal.{0,200}no forwards or commands from the config.{0,400}#preview-a-web-address-on-the-remote/
    ))
  // What the app does on a server project since the file operations, the server terminal, Git writes, language servers,
  // runs and tests: the sentence that said it could not is gone, and each has its line
  const inApp = '## Use it from the Astera app'
  it('no longer says the server project view cannot change files or commit', () => expect(doc).not.toMatch(/does not create, rename, move or delete files/))
  const appSays: Array<[string, RegExp]> = [
    ['file operations', /new file or folder, rename and delete/],
    ['the server terminal', /\*\*Terminal\.\*\*.{0,160}shell on the Runtime/],
    ['Git writes', /stage, unstage and discard.{0,200}commit.{0,200}fetch, pull and push/],
    ['that this computer sends no credentials', /this computer's tokens and SSH keys are never sent/],
    ['language servers', /checked by language servers on the Runtime/],
    ['runs and tests', /\*\*Run and Tests\.\*\*.{0,300}stored on the Runtime/],
    ['the preview pointer', /\*\*Preview\.\*\*.{0,300}#preview-a-web-address-on-the-remote/]
  ]
  for (const [what, re] of appSays) it(`says ${what}, under ${inApp.slice(3)}`, () => expect(flat(section(doc, inApp))).toMatch(re))

  const recipes: Array<[string, RegExp[]]> = [
    ['### Windows', [/runtime serve/, /update-hold/, /LASTEXITCODE -eq 78/, /Register-ScheduledTask/, /Unregister-ScheduledTask/, /S4U/]],
    ['### macOS', [/runtime serve/, /SuccessfulExit/, /keychain/, /not been measured/]],
    ['### Linux', [/runtime serve/, /Restart=on-failure/, /enable-linger/, /PATH/, /Measured on Ubuntu/]]
  ]
  for (const [heading, res] of recipes)
    it(`the ${heading.slice(4)} recipe says what it must, in its own section`, () => {
      const body = section(doc, heading)
      expect(body.length).toBeGreaterThan(0)
      for (const re of res) expect(body).toMatch(re)
    })
})

// Final review F9: `ping` exits as `get` does, for the link failures a retry does not mend
describe('docs/cli.md: runtime status checks (Host package design §5)', () => {
  const cli = read('docs/cli.md')
  it('says what install and checks hold, with the fourteen ids in order, and that status still exits 0', () => {
    const at = cli.indexOf('`runtime status` also answers `install`')
    expect(at).toBeGreaterThan(0)
    const para = cli.slice(at, at + 4000)
    expect(para).toMatch(
      /`terminal`[\s\S]*`settings`[\s\S]*`accounts`[\s\S]*`login`[\s\S]*`agents`[\s\S]*`service`[\s\S]*`port`[\s\S]*`sandbox`[\s\S]*`version`[\s\S]*`disk`[\s\S]*`memory`[\s\S]*`worktrees`[\s\S]*`media`[\s\S]*`desk`/
    )
    expect(para).toMatch(/exits 0/)
  })
  // Remote short resources design §5.10: on a computer used as a remote the line is the kept amount, and the case says so
  it('says what the disk and the memory fail by on a computer other computers connect to, and what worktrees warns of', () => {
    const at = cli.indexOf('`runtime status` also answers `install`')
    const para = cli.slice(at, at + 4000)
    expect(para).toMatch(/`disk\.holding`/)
    expect(para).toMatch(/`memory\.holding`/)
    expect(para).toMatch(/`worktrees\.leftover`/)
    expect(para).toMatch(/new Job work waits/)
  })
  // Remote status design §7.4: the two thresholds are the registry's, and a script is told to read the code
  it('gives the disk thresholds the checks judge by, and says a case has a code', () => {
    const at = cli.indexOf('`runtime status` also answers `install`')
    const para = cli.slice(at, at + 3200)
    expect(para).toContain(`\`warn\` below ${DISK_WARN_BYTES / GIB} GiB, \`fail\` below ${DISK_DANGER_BYTES / GIB} GiB`)
    expect(para).toMatch(/`code`[\s\S]{0,80}`disk\.low`/)
    expect(para).toMatch(/no Host running[\s\S]{0,160}profile folder/)
  })
  it('the Install section sends a server with no desktop to the Host package', () =>
    expect(cli.slice(cli.indexOf('## Install'), cli.indexOf('### Uninstall'))).toMatch(/Host package[\s\S]{0,200}install-on-a-server-with-no-desktop/))
})

describe('runtimes ping exit', () => {
  it('docs/cli.md says it, with the three codes', () =>
    expect(read('docs/cli.md')).toMatch(
      /`ping` exits 0 whether the Runtime answers or not[\s\S]{0,300}`ping` is an error with a non-zero exit, as `get` is: `RUNTIME_AUTH_FAILED`,\s+`RUNTIME_IDENTITY_CHANGED` or `RUNTIME_PROTOCOL_MISMATCH`/
    ))
  it('docs/remote-runtime.md says it', () =>
    expect(read('docs/remote-runtime.md')).toMatch(/`ping` exits 0\s+whether the Runtime answers or not, and non-zero when the Runtime no longer accepts this pairing/))
})

/** The README is a short landing page since 2026-12-01: one line promises that no Astera cloud sits between the two
 *  computers, and the guide and docs/remote-runtime.md carry the rest. Whitespace is dropped before comparing, so a
 *  line break inside a phrase (the Japanese README wraps mid-sentence) does not matter. */
const README_REMOTE: [file: string, name: string, noCloud: string][] = [
  ['README.md', 'Remote Runtime', 'with no Astera cloud in between'],
  ['README.ko.md', '원격 Runtime', '중간에 Astera 클라우드를 거치지 않습니다'],
  ['README.ja.md', 'リモート Runtime', '間に Astera のクラウドは入りません'],
  ['README.es.md', 'Runtime remoto', 'sin ninguna nube de Astera de por medio']
]
const squash = (s: string): string => s.replace(/\s+/g, '')

describe('README', () => {
  for (const [f, name, noCloud] of README_REMOTE)
    it(`${f} says the Remote Runtime needs no Astera cloud and links its guide section and docs/remote-runtime.md`, () => {
      const readme = squash(read(f))
      expect(readme).toContain(squash(noCloud))
      expect(readme).toContain(squash(`[${name}](docs/remote-runtime.md)`))
      expect(readme).toContain('#remote-runtime)')
    })
})

// Managed SSH design §8: pairing over SSH comes first, and says what a person needs at each refusal
describe('docs: connect over SSH', () => {
  const doc = read('docs/remote-runtime.md')
  const ssh = section(doc, '## Connect over SSH')
  it('the section comes before the direct pairing', () => {
    expect(ssh).not.toBe('')
    expect(doc.indexOf('\n## Connect over SSH\n')).toBeLessThan(doc.indexOf('\n## Pair a controller\n'))
  })
  for (const word of ['--ssh', '--host-key', '--start', '--remote-command', '--replace', 'ssh-host-key-unknown', 'ssh-host-key-changed', 'ssh-forwarding-refused', 'remote-off', 'sandboxed', 'ProxyJump'])
    it(`names ${word}`, () => expect(ssh).toContain(word))
  it('gives the three steps that hand a started Host to the service, lingering before it', () =>
    expect(ssh).toMatch(/astera host stop\nloginctl enable-linger \$USER\nsystemctl --user enable --now astera-runtime/))
  it('says no port is opened', () => expect(ssh).toMatch(/No port is opened on either computer's\s+network/))
  it("says Astera never writes the person's ~/.ssh files", () => expect(ssh).toMatch(/never writes your `~\/\.ssh`\s+files/))
  it('says an older Astera fails closed and both sides are updated', () => expect(ssh).toMatch(/fails without sending anything\. Update Astera on both\s+computers/))
  it('docs/cli.md sends runtimes add --ssh to the section', () =>
    expect(section(read('docs/cli.md'), '### Remote Runtime')).toMatch(/`astera runtimes add --ssh <destination>`[\s\S]*remote-runtime\.md#connect-over-ssh/))
})

// Remote preview design §10: the usage guide says the same in a few lines, and no longer says what is no longer true
describe('docs/usage-guide.md: a project on a remote computer', () => {
  const guide = read('docs/usage-guide.md')
  const part = section(guide, '### On a remote computer').replace(/\s+/g, ' ')
  it('says where a remote project runs', () => expect(part).toMatch(/stored on that computer and run on that computer/))
  it('says how a web address there is previewed, and by whom', () => {
    expect(part).toMatch(/opens in a preview tab here, over SSH/)
    expect(part).toMatch(/full-control pairing reached over SSH/)
  })
  it('points at the rest', () => expect(part).toMatch(/remote-runtime\.md#preview-a-web-address-on-the-remote/))
  it('no longer lists language servers on a remote runtime as unsupported', () => {
    expect(guide).not.toMatch(/language servers on a remote runtime/)
    expect(section(guide, '### Language server diagnostics').replace(/\s+/g, ' ')).toMatch(/checked by language servers on that computer/)
  })
})

// Remote render and outputs design §10: a remote video or image plays in a tab, a finished run lists what it made, and a
// path printed on the remote opens. The limits a person meets are named where they are told about the thing
describe('docs/remote-runtime.md: phones', () => {
  const s = section(read('docs/remote-runtime.md'), '## Phones (not released yet)')
  it('says the app is not out and how a release is asked to show the commands', () => {
    expect(s).toMatch(/phone app is not released yet/)
    expect(s).toContain('`ASTERA_PHONES=1`')
  })
  it('says that letting phones in lets no computer in', () => expect(s).toMatch(/other computers still cannot connect\s+unless Remote is on too/))
  it('says how long a code and an unused phone last', () => {
    expect(PHONE_OFFER_MS).toBe(2 * 60_000)
    expect(PHONE_IDLE_MS).toBe(30 * 24 * 60 * 60_000)
    expect(s).toMatch(/works once and for two minutes/)
    expect(s).toMatch(/not used for 30 days/)
  })
  it('names each thing a phone may be allowed, with what an answer to a request does', () => {
    for (const action of PHONE_ACTIONS) expect(s).toContain(`| \`${action}\` |`)
    expect(s).toMatch(/runs at once on this computer/)
  })
  it('names every command that manages phones', () => {
    for (const cmd of ['on', 'pair', 'approve', 'status', 'set', 'revoke', 'off']) expect(s).toContain(`astera phones ${cmd}`)
  })
})

describe("docs/remote-runtime.md: videos, images and a run's outputs", () => {
  const doc = read('docs/remote-runtime.md')
  const part = section(doc, '## Play a video or image on the remote').replace(/\s+/g, ' ')
  it('the section follows the preview section', () => {
    expect(part).not.toBe('')
    const at = doc.indexOf('\n## Play a video or image on the remote\n')
    expect(at).toBeGreaterThan(doc.indexOf('\n## Preview a web address on the remote\n'))
    expect(at).toBeLessThan(doc.indexOf('\n## Use it from the command line\n'))
  })
  it('says a remote video plays in a tab without being downloaded first', () => expect(part).toMatch(/plays in a tab[^.]*only the parts the player asks for/))
  it('says every pairing may, a read-only one too', () => expect(part).toMatch(/read-only pairing[^.]*pairing string/))
  it('says a finished run lists what it made', () => expect(part).toMatch(/When a run ends[^.]*videos and images[^.]*written while it ran/))
  it('names the limits of that list', () => {
    expect(part).toMatch(/twenty/)
    expect(part).toMatch(/`node_modules`/)
    expect(part).toMatch(/name starts with a dot/)
    expect(part).toMatch(/started from the Run tab/)
  })
  it('says a run that did not finish may have left them half done', () => expect(part).toMatch(/failed or was stopped[^.]*may be incomplete/))
  it('says what ffprobe adds and that Astera does not install it', () => {
    expect(part).toMatch(/`ffprobe`/)
    expect(part).toMatch(/does not install it/)
  })
  it('says a path in a remote terminal opens, and where it does not', () => {
    expect(part).toMatch(/path printed in a remote terminal/)
    expect(part).toMatch(/registered project/)
    expect(part).toMatch(/stays plain text/)
  })
  it('says what a dropped link does to a playing video', () => expect(part).toMatch(/link drops[^.]*picture stays/))
  it('says what an older Astera on the remote lacks', () => expect(part).toMatch(/older Astera on the remote/))
  it('has no dash inside a sentence', () => expect(part).not.toMatch(/[—–]/))
})
// A read the Runtime does by running a program is said under Security, with what bounds it
describe('docs/remote-runtime.md: Security names the ffprobe read', () => {
  const part = section(read('docs/remote-runtime.md'), '## Security').replace(/\s+/g, ' ')
  it('says a controller may have the Runtime run its own ffprobe on a project media file, and how that is bounded', () => {
    expect(part).toMatch(/`ffprobe`[^.]*video or image[^.]*registered project/)
    expect(part).toMatch(/cannot make it open another file/)
    expect(part).toMatch(/five seconds/)
    expect(part).toMatch(/two at a time/)
  })
  it('says a printed path is answered only with a file of the project', () => expect(part).toMatch(/which file of a registered project a printed path names[^.]*never (?:a file|one) outside it/))
  // Final review Minor 4: who may ask is the gate's own rule (host/runs/serverCommands.ts): a person's controller, a
  // read-only pairing included; an agent or a client that does not say it is a person is refused
  it('says who may ask: a person at a paired computer, a read-only pairing included, and no agent', () => {
    expect(part).toMatch(/Two reads make the Runtime do a little work for a person at a paired computer, a read-only pairing included/)
    expect(part).toMatch(/An agent, or a client that does not say it is a person, is refused both/)
    expect(part).not.toMatch(/work for a controller, a read-only one included/)
  })
})
describe('docs/usage-guide.md: media on a remote computer', () => {
  const part = section(read('docs/usage-guide.md'), '### On a remote computer').replace(/\s+/g, ' ')
  it('says a remote video or image opens in a tab and points at the rest', () => {
    expect(part).toMatch(/video or image there opens in a tab/)
    expect(part).toMatch(/remote-runtime\.md#play-a-video-or-image-on-the-remote/)
  })
  it('says a finished run lists what it made', () => expect(part).toMatch(/finished run lists the videos and images it made/))
})

// The Host does log a screen in one case (security audit SEC-8, src/host/registry.ts): a session that ends with an error
// as it starts. So the page may not promise that no terminal output is ever logged, and it says what never is.
describe('docs/remote-runtime.md: Security says what a log may hold of a terminal', () => {
  const part = section(read('docs/remote-runtime.md'), '## Security')
  it('does not promise that logs never carry terminal output', () => expect(part).not.toMatch(/never carry tokens, pairing codes or terminal output/))
  it('still promises no tokens and no pairing codes', () => expect(part).toMatch(/Logs on both sides never carry tokens or pairing codes\./))
  it('names the one exception: an error as a session starts, cut and with secrets removed', () => {
    expect(part).toMatch(/ends with an error within \d+ seconds of its start, the last \d+ characters of its screen[^.]*Host log with secrets removed/)
  })
  it('says a remote terminal and a remote run are never logged', () => {
    expect(part).toMatch(/remote\s+terminal's screen and a remote run's output are never logged/)
  })
})

// Remote status design §7.8 added a code; nothing held the two tables to the list, so a new code could ship unnamed
describe('the remote error codes in the docs', () => {
  const table = section(read('docs/remote-runtime.md'), '## Error codes')
  const exits = section(read('docs/cli.md'), '## Exit codes')
  it('docs/remote-runtime.md names every remote code, each row with the exit the code has', () => {
    for (const code of REMOTE_ERROR_CODES) {
      expect(table, code).toContain(`\`${code}\``)
      const row = table.match(new RegExp(`^\\| \`${code}\` \\| (\\d+) \\|`, 'm'))
      // The three reserved names have no row: the paragraph under the table names them
      if (row) expect(Number(row[1]), code).toBe(exitCodeFor(code))
    }
    expect(table).toMatch(/^\| `RUNTIME_DISCONNECTED` \| 6 \| this computer disconnected from the Runtime on purpose/m)
  })
  it('docs/cli.md gives every remote code its exit', () => {
    for (const code of REMOTE_ERROR_CODES) expect(exits.replace(/\s+/g, ' '), code).toContain(`\`${code}\` ${exitCodeFor(code)}`)
  })
  it('troubleshooting says how to reconnect', () =>
    expect(section(read('docs/remote-runtime.md'), '## Troubleshooting')).toMatch(/`RUNTIME_DISCONNECTED`[\s\S]{0,300}`astera runtimes reconnect --id <name>`/))
})

// Remote status design §7.5 to §7.11 and §10: what the status screens show and where they stop, the three actions side
// by side, and what happens when the Runtime sleeps, reboots or the link drops
describe("docs/remote-runtime.md: a Runtime's status, the three actions, and sleep", () => {
  const doc = read('docs/remote-runtime.md')
  const app = section(doc, '## Use it from the Astera app')
  const now = section(doc, '### What a Runtime is doing now')
  const three = section(doc, '### Disconnect, stop everything, turn off')
  const sleep = section(doc, '## When the Runtime sleeps, reboots or the link drops')
  /** The rows of a section's first table, each as its cells. */
  const tableRows = (text: string): string[][] =>
    text
      .split('\n')
      .filter((l) => l.startsWith('|') && !/^\|[\s|:-]+\|$/.test(l))
      .slice(1)
      .map((l) => l.split('|').slice(1, -1).map((c) => c.trim()))

  it('the two status sections sit under Use it from the Astera app, and its list points at them', () => {
    expect(app).toContain('\n### What a Runtime is doing now\n')
    expect(app).toContain('\n### Disconnect, stop everything, turn off\n')
    expect(app.indexOf('### What a Runtime is doing now')).toBeLessThan(app.indexOf('### Disconnect, stop everything, turn off'))
    expect(app).toMatch(/- \*\*Status\.\*\*[\s\S]{0,400}\(#what-a-runtime-is-doing-now\)/)
  })

  it('says where the status is seen and what it shows', () => {
    expect(now).toMatch(/Settings › Remote/)
    expect(now).toMatch(/status bar/)
    expect(now).toMatch(/CPU[\s\S]{0,80}memory[\s\S]{0,80}disk/i)
    for (const kind of ['Job', 'session', 'run', 'terminal', 'preview']) expect(now, kind).toMatch(new RegExp(kind, 'i'))
    expect(now).toMatch(/every 5 seconds/)
    expect(now).toMatch(/once a minute/)
  })

  it('says where the figures stop: a process out of its tree, a Windows Runtime, no GPU', () => {
    expect(now).toMatch(/left its parent's tree[\s\S]{0,200}not counted/)
    expect(now).toMatch(/Windows Runtime[\s\S]{0,160}no figures/)
    expect(now).toMatch(/GPU[\s\S]{0,60}not (?:read|shown)/)
    expect(now).toMatch(/100%[\s\S]{0,80}one core/)
  })

  it('gives the thresholds the registry holds, in one table', () => {
    expect(tableRows(now)).toEqual([
      [expect.stringMatching(/disk/i), `below ${DISK_WARN_BYTES / GIB} GiB`, `below ${DISK_DANGER_BYTES / GIB} GiB`],
      [expect.stringMatching(/memory/i), `${USED_WARN_PERCENT}% or more`, `${USED_DANGER_PERCENT}% or more`],
      [expect.stringMatching(/CPU/), `${USED_WARN_PERCENT}% or more`, `${USED_DANGER_PERCENT}% or more`]
    ])
    expect(now).toMatch(/status bar[\s\S]{0,200}danger/)
  })

  // Real check, finding B: what a stopped run takes with it, and what it cannot
  it('says a stopped run ends with everything it started, and what is not found', () => {
    expect(doc).toMatch(/Stopping a run[\s\S]{0,160}everything it started/)
    expect(doc).toMatch(/process group of its own[\s\S]{0,120}left behind/)
    expect(doc).toMatch(/session of its own[\s\S]{0,160}(stays|is not found)/)
  })

  it('names the three actions in one table, each row with what ends, what goes on and its undo', () => {
    const rows = tableRows(three)
    expect(rows.map((r) => r[0])).toEqual(['**Disconnect**', '**Stop all**', '**Turn off Astera**'])
    for (const r of rows) expect(r).toHaveLength(4)
    expect(rows[0]![3]).toMatch(/\*\*Reconnect\*\*/)
    expect(rows[1]![3]).toMatch(/[Nn]othing to undo/)
    expect(rows[2]![3]).toMatch(/`astera runtime start`/)
    // What each ends
    expect(rows[0]![1]).toMatch(/[Nn]othing on the Runtime/)
    expect(rows[1]![1]).toMatch(/Jobs[\s\S]*sessions[\s\S]*runs[\s\S]*terminals/)
    expect(rows[2]![1]).toMatch(/Host/)
  })

  it('says who may use each, and when turning off is refused', () => {
    expect(three).toMatch(/read-only pairing[\s\S]{0,120}Disconnect/)
    expect(three).toMatch(/full control[\s\S]{0,200}SSH/)
    expect(three).toMatch(/Astera app is open (?:there|on that computer)[\s\S]{0,200}(?:refused|cannot)/)
  })

  it('says what the mark is and that only `astera runtime start` clears it', () => {
    expect(three).toContain('`astera runtime shutdown`')
    expect(three).toMatch(/`shutDown`[\s\S]{0,80}`remote-runtime\.json`/)
    expect(three).toMatch(/[Oo]nly `astera runtime start` clears/)
    expect(three).toMatch(/`astera runtime stop`[\s\S]{0,80}(?:leaves|does not clear)/)
    expect(three).toMatch(/`astera runtimes disconnect --id <name>`[\s\S]{0,200}`astera runtimes reconnect --id <name>`/)
    expect(three).toMatch(/survives a restart/)
  })

  it('the sleep section comes before Security and says what the app does by itself', () => {
    expect(sleep).not.toBe('')
    expect(doc.indexOf('\n## When the Runtime sleeps, reboots or the link drops\n')).toBeLessThan(doc.indexOf('\n## Security\n'))
    expect(doc.indexOf('\n## When the Runtime sleeps, reboots or the link drops\n')).toBeGreaterThan(doc.indexOf('\n## Keep it running: OS recipes\n'))
    expect(sleep).toMatch(/asks again every\s+10 seconds/)
    expect(sleep).toMatch(/[Dd]isconnect(?:ed)?[\s\S]{0,160}(?:nothing|never) (?:is )?(?:asked|dialled)/)
  })

  it('says what a reboot needs and what comes back', () => {
    expect(sleep).toMatch(/`astera-runtime`[\s\S]{0,200}`loginctl enable-linger`/)
    expect(sleep).toMatch(/Job Continuity[\s\S]{0,200}resume/)
    expect(sleep).toMatch(/terminals?[\s\S]{0,160}do(?:es)? not (?:survive|come back)/)
    expect(sleep).toMatch(/shut down[\s\S]{0,200}`astera runtime start`/)
  })

  it('every SSH keep-alive option it names is one the app passes', () => {
    const route = read('src/core/remote/sshRoute.ts')
    const named = [...sleep.matchAll(/`((?:ServerAlive|ConnectTimeout|TCPKeepAlive)\w*=\w+)`/g)].map((m) => m[1]!)
    expect(named).toEqual(expect.arrayContaining(['ServerAliveInterval=15', 'ServerAliveCountMax=3']))
    for (const option of named) expect(route, option).toContain(`'${option}'`)
    // 15 s three times over: the 45 seconds the section says a dead link takes to be noticed
    expect(sleep).toMatch(/45 seconds/)
  })
})

describe('docs/cli.md: the three commands of the remote status work', () => {
  const cli = read('docs/cli.md')
  const remote = section(cli, '### Remote Runtime')
  it('the Remote Runtime section walks through each', () => {
    expect(remote).toMatch(/^astera runtime shutdown \[--force\]/m)
    expect(remote).toMatch(/^astera runtimes disconnect --id \S+/m)
    expect(remote).toMatch(/^astera runtimes reconnect\s+--id \S+/m)
    expect(remote).toMatch(/`runtime start` clears the mark[\s\S]{0,80}nothing else\s+does/)
  })
  it('the reference block lists each', () => {
    for (const line of ['astera runtime shutdown [--force]', 'astera runtimes disconnect --id <runtimeId|name>', 'astera runtimes reconnect  --id <runtimeId|name>'])
      expect(cli.split(`\n${line}`).length - 1, line).toBeGreaterThanOrEqual(1)
  })
  it("`runtime status` has its shut-down line beside the ten checks", () => {
    const at = cli.indexOf('`runtime status` also answers `install`')
    expect(cli.slice(at, at + 3200)).toMatch(/`terminal`[\s\S]*`settings`[\s\S]*`accounts`[\s\S]*`login`[\s\S]*`agents`[\s\S]*`service`[\s\S]*`port`[\s\S]*`sandbox`[\s\S]*`version`[\s\S]*`disk`[\s\S]*`media`[\s\S]*`desk`/)
    expect(remote).toMatch(/`runtime status` says `shutDown: true` and one line\s+for it/)
  })
})

describe('the other pages point at the status sections', () => {
  it('docs/cli.md sends the three commands to the table that sets them side by side', () =>
    expect(section(read('docs/cli.md'), '### Remote Runtime')).toMatch(/remote-runtime\.md#disconnect-stop-everything-turn-off/))
  it("docs/usage-guide.md says where a remote's status is seen, and points at the rest", () => {
    const part = section(read('docs/usage-guide.md'), '### On a remote computer').replace(/\s+/g, ' ')
    expect(part).toMatch(/name in the status bar[^.]*CPU, memory and disk/)
    expect(part).toMatch(/remote-runtime\.md#what-a-runtime-is-doing-now/)
  })
})

// Short resources design §5 and §7: what a Runtime holds back when it runs short, the three limits, who changes them and
// where, and what ends instead of being tried for ever. A person sets these numbers by what the page says they do.
describe('docs/remote-runtime.md: when a Runtime runs short', () => {
  const doc = read('docs/remote-runtime.md')
  const app = section(doc, '## Use it from the Astera app')
  const now = section(doc, '### What a Runtime is doing now')
  const short = section(doc, '### When a Runtime runs short')
  const rows = (text: string): string[][] =>
    text
      .split('\n')
      .filter((l) => l.startsWith('|') && !/^\|[\s|:-]+\|$/.test(l))
      .slice(1)
      .map((l) => l.split('|').slice(1, -1).map((c) => c.trim()))

  it('the section sits under Use it from the Astera app, between the status and the three actions', () => {
    expect(app).toContain('\n### When a Runtime runs short\n')
    expect(app.indexOf('### What a Runtime is doing now')).toBeLessThan(app.indexOf('### When a Runtime runs short'))
    expect(app.indexOf('### When a Runtime runs short')).toBeLessThan(app.indexOf('### Disconnect, stop everything, turn off'))
  })

  it('gives each limit its flag, its default and its range as the constants have them, in one table', () => {
    const range = (key: keyof typeof LIMIT_RANGES): string => `${LIMIT_RANGES[key][0]} to ${LIMIT_RANGES[key][1]}`
    expect(rows(short)).toEqual([
      [expect.stringMatching(/work agents[^|]*at once/i), '`--job-workers`', String(LIMIT_DEFAULTS.jobWorkers), range('jobWorkers')],
      [expect.stringMatching(/disk/i), '`--free-disk`', `${LIMIT_DEFAULTS.freeDiskGb} GiB`, range('freeDiskGb')],
      [expect.stringMatching(/memory/i), '`--free-memory`', `${LIMIT_DEFAULTS.freeMemoryPercent}%`, range('freeMemoryPercent')]
    ])
  })

  it('says what waits and what never does', () => {
    expect(short).toMatch(/waits? to start[\s\S]{0,200}starts by itself/)
    expect(short).toMatch(/nothing\s+(?:has\s+)?failed|not\s+a\s+failure/i)
    expect(short).toMatch(/started yourself[\s\S]{0,200}never (?:held|counted)/)
    expect(short).toMatch(/only while Remote is on|only (?:on|to) a computer[^.]*Remote (?:is )?on/i)
    expect(short).toMatch(/fewest/)
    expect(short).toMatch(/`?0`?[^.]*never waits/)
  })

  it('says where the limits are changed and by whom', () => {
    expect(short).toMatch(/`astera runtime limits`/)
    expect(short).toMatch(/\*\*Limits\*\*/)
    expect(short).toMatch(/full-control pairing[\s\S]{0,160}\*\*Change\*\*/)
    expect(short).toMatch(/read-only pairing[\s\S]{0,120}values/)
    expect(short).toMatch(/agent[\s\S]{0,80}(?:refused|cannot)/)
    expect(short).toMatch(/at once|right away/)
  })

  it('says where it shows: the line at the top of Jobs, the count on a Job, the line under the table', () => {
    expect(short).toMatch(/top of[^.]*Jobs/i)
    expect(short).toMatch(/\*\*Waiting\*\*|waiting \d|"Waiting/i)
    expect(short).toMatch(/under the table/)
    expect(short).toMatch(/status bar/)
    expect(short).toMatch(/this computer/)
  })

  it('says the danger colour starts where the Runtime keeps its room, and the status section points here', () => {
    expect(short).toMatch(/danger[\s\S]{0,200}(?:keeps|kept)/)
    expect(now).toMatch(/\(#when-a-runtime-runs-short\)/)
  })

  it('names the two new checks and the code a disk under the kept amount fails with', () => {
    expect(short).toMatch(/`disk\.holding`/)
    expect(short).toMatch(/`memory`/)
    expect(short).toMatch(/`worktrees`/)
  })

  it('says what ends instead of being tried for ever: a work folder after six rounds, a preview after its restarts', () => {
    expect(short).toMatch(/six/)
    expect(short).toMatch(/remove (?:it|them) (?:there )?by hand|by hand/)
    const preview = section(doc, '## Preview a web address on the remote')
    expect(preview).toMatch(/twenty times in a row[\s\S]{0,200}stopped reconnecting/)
    expect(short).toMatch(/\(#preview-a-web-address-on-the-remote\)/)
  })

  it('says what a save or a commit on a full disk shows, and that the file is left as it was', () => {
    expect(short).toMatch(/`DISK_FULL`/)
    expect(short).toMatch(/left as it was|keeps what it had/)
    expect(short).toMatch(/terminal[\s\S]{0,120}still (?:start|open)/)
    expect(short).toMatch(/three tries/)
  })

  it('says what an older app and an older Runtime show', () => {
    expect(short).toMatch(/older app[\s\S]{0,260}(?:do not start|does not start|not start)/i)
    expect(short).toMatch(/older Runtime|Runtime whose Astera is from before/i)
  })

  it('says how memory is read on a Mac', () => {
    expect(short).toMatch(/Mac[\s\S]{0,200}(?:cache|inactive)/i)
  })
})

// Final review: what the fix pass changed in what a person or a script is told
describe('the pages say what the final review changed', () => {
  const remote = (): string => read('docs/remote-runtime.md')
  const cli = (): string => read('docs/cli.md')

  it('a held start is told apart from a conflict by its code, on both pages', () => {
    expect(remote()).toMatch(/`details\.code`\s+`RUNTIME_HOLDS_WORK`/)
    expect(remote()).toMatch(/`details\.hold`/)
    expect(cli()).toMatch(/`RUNTIME_HOLDS_WORK`/)
  })

  it('which disk is measured, and that one that answers no size or does not answer is left out', () => {
    const text = remote()
    expect(text).toMatch(/the\s+one\s+with\s+the\s+least\s+free\s+space/)
    expect(text).toMatch(/Job\s+worktrees\s+are\s+made/)
    expect(text).toMatch(/answers\s+no\s+size/)
    expect(text).toMatch(/never\s+holds\s+work\s+back/)
  })

  it('only a person asking for the checks gives a left-behind work folder one more try', () => {
    expect(remote()).toMatch(/\*\*Check again\*\* and\s+`astera runtime status` give each one more try first/)
    expect(remote()).toMatch(/nothing\s+else\s+that\s+reads\s+the\s+status\s+does/)
  })

  it('a Runtime restarted while work waits finds it as it was: it waits again or starts, and nothing is asked', () => {
    const text = remote()
    expect(text).toMatch(/\*\*A Runtime restarted while work waits\.\*\*/)
    expect(text).toMatch(/waits\s+again\s+or\s+starts/)
    expect(text).toMatch(/A\s+wait\s+is\s+not\s+written\s+down/)
    // Final review (declined: a recovery beside a start): said, since the limit is passed by one there
    expect(text).toMatch(/one\s+more\s+than\s+its\s+limit\s+until\s+one\s+of\s+them\s+ends/)
  })

  it('one more repair a person asks for is not held, and is counted while it runs', () => {
    expect(remote()).toMatch(/One\s+more\s+repair\s+that\s+you\s+ask\s+for[^.]*starts\s+at\s+once\s+too,\s+and\s+is\s+counted\s+as\s+a\s+work\s+agent/)
  })

  it('a change of limits a running Host could not be told about fails and says the limits were saved', () => {
    expect(cli()).toMatch(/could\s+not\s+be\s+told/)
    expect(cli()).toMatch(/says\s+the\s+limits\s+were\s+saved/)
  })
})

describe('the other pages say where the limits are', () => {
  it('docs/cli.md walks through `runtime limits`: its three flags, what no flag prints, and who may run it', () => {
    const cli = read('docs/cli.md')
    const para = cli.split('\n\n').find((p) => p.startsWith('`limits`')) ?? ''
    expect(para).toMatch(/--job-workers/)
    expect(para).toMatch(/--free-disk/)
    expect(para).toMatch(/--free-memory/)
    expect(para).toMatch(/With\s+no\s+flag/)
    expect(para).toMatch(/waiting now/)
    expect(para).toMatch(new RegExp(`${LIMIT_RANGES.jobWorkers[0]} to ${LIMIT_RANGES.jobWorkers[1]}`))
    expect(para).toMatch(/refused\s+in\s+an\s+agent\s+session/)
    expect(para).toMatch(/\(remote-runtime\.md#when-a-runtime-runs-short\)/)
  })

  it('docs/usage-guide.md says a Job can wait on a remote that runs short, and points at the rest', () => {
    const guide = section(read('docs/usage-guide.md'), '### On a remote computer')
    expect(guide).toMatch(/wait/)
    expect(guide).toMatch(/\(remote-runtime\.md#when-a-runtime-runs-short\)/)
  })
})

// Real check (remote short resources): a key that allowed the tunnel as `127.0.0.1:4173` was still refused, because
// the app asks for it by the name `localhost`; the page named the settings and not the value they must hold
describe('the Remote page says what name a blocked preview tunnel is asked for by', () => {
  it('names localhost as what PermitOpen and permitopen must allow', () => {
    const page = read('docs/remote-runtime.md')
    expect(page).toMatch(/asks\s+for\s+the\s+tunnel\s+as\s+`localhost:<port>`/)
    expect(page).toMatch(/`127\.0\.0\.1:<port>`\s+does\s+not\s+match/)
  })
})

// Remote update design §5: changing a Runtime to a new version, and going back.
describe('the Remote page on a new version', () => {
  const page = (): string => read('docs/remote-runtime.md')
  const part = (): string => section(page(), '### Upgrading and going back')

  it('says the package is installed by a person, and the two ways to change to it', () => {
    expect(part()).toMatch(/`astera\s+runtime\s+update`/)
    expect(part()).toMatch(/`astera\s+runtime\s+update\s+--now`/)
    expect(part()).toMatch(/Change\s+when\s+the\s+work\s+is\s+done/)
    expect(part()).toMatch(/never\s+downloads\s+or\s+installs/)
  })

  it('says what is waited for, what ends, and that the first change to a version with this is --now', () => {
    expect(part()).toMatch(/idle\s+sessions\s+and\s+terminals\s+end/)
    expect(part()).toMatch(/new\s+Job\s+work\s+waits/)
    expect(part()).toMatch(/from\s+before\s+this\s+command\s+cannot\s+wait/)
  })

  it('lists what a copy holds and never holds, and how many are kept, as the code has them', () => {
    for (const f of COPIED_FILES) expect(part(), f).toContain(`\`${f}\``)
    for (const never of ['keys', 'pairings', 'logins', '`remote-runtime.json`']) expect(part()).toContain(never)
    expect(COPIES_KEPT).toBe(3)
    expect(part()).toMatch(/three\s+newest/)
    expect(part()).toMatch(/astera\s+runtime\s+restore\s+--copy/)
  })

  it('says after which exits a recipe starts serve again, as the unit in it does', () => {
    expect(page()).toMatch(/after\s+any\s+exit\s+but\s+0\s+and\s+78/)
    expect(section(page(), '### Linux')).toContain('RestartPreventExitStatus=78')
    expect(page()).toMatch(/or\s+when\s+a\s+newer\s+version\s+wrote\s+the\s+records/)
  })

  it('names a change of version among what holds Job work', () => {
    expect(section(page(), '### When a Runtime runs short')).toMatch(/`disk`,\s+`memory`,\s+`limit`\s+or\s+`update`/)
  })
})

describe('the command page on a new version', () => {
  it('walks through `runtime update` and `runtime restore`', () => {
    const paras = read('docs/cli.md').split('\n\n')
    const update = paras.find((p) => p.startsWith('`update`')) ?? ''
    for (const text of [/--now/, /--cancel/, /two\s+minutes/, /agent\s+session/, /\(remote-runtime\.md#upgrading-and-going-back\)/]) expect(update).toMatch(text)
    const restore = paras.find((p) => p.startsWith('`restore`')) ?? ''
    for (const text of [/--copy/, /RECORDS_NEWER/, /while\s+no\s+Host\s+runs/]) expect(restore).toMatch(text)
  })
})

// Remote logs and diagnosis design: what a person is told of the logs, the file, the limits and the addresses tried, held to
// the code that does each
describe('docs/remote-runtime.md: logs and diagnosis', () => {
  const part = (): string => section(read('docs/remote-runtime.md'), '### Logs and diagnosis').replace(/\s+/g, ' ')
  it('says where to read them, that an Astera that is off can be read over SSH, and what full control is for', () => {
    for (const text of [/\*\*View logs\*\*/, /every 5 seconds/, /While Astera there is off/, /over SSH/, /hangs and does not answer in 15 seconds/, /full-control pairing/]) expect(part()).toMatch(text)
  })
  it('names every log there is', async () => {
    for (const name of ['host', 'host-stderr', 'gateway', 'mcp-http', 'rolling', 'slack']) {
      expect(logFileOf('', name), name).not.toBeNull()
      expect(part(), name).toContain(`\`${name}\``)
    }
  })
  it('says what the file holds, leaves out, hides and keeps, and that it is sent nowhere', () => {
    for (const text of [/checks, versions, the computer's specs and Astera's own logs/, /logins, keys, source code, conversations and terminal contents/, /login name, the computer's name and those of the computers paired with it, e-mail addresses and IP addresses/, /Project and folder names stay/, /what other programs wrote/, /sent nowhere/, /short account name/]) expect(part()).toMatch(text)
  })
  it('gives the limits the code has', () => {
    expect(part()).toContain(`${LSP_LOG_KEEP_MS / 86_400_000} days`)
    expect(part()).toContain(`${REVIEW_LOG_MAX_AGE_MS / 86_400_000} days`)
    expect(part()).toContain(`${REVIEW_LOG_KEEP} of them`)
    expect(part()).toContain(`${REVIEW_LOG_MAX_BYTES / 1024 ** 2} MB together`)
    expect(part()).toContain(`${HOST_STDERR_LIVE_MAX / 1024 ** 2} MB`)
  })
  it('names each address that is tried, when, and that nothing is sent', () => {
    for (const host of ['api.anthropic.com', 'api.openai.com', 'chatgpt.com', 'github.com']) expect(part(), host).toContain(`\`${host}\``)
    for (const text of [/when the section opens/, /\*\*Check again\*\*/, /no request/, /`astera runtime status` never/, /HTTPS_PROXY/]) expect(part()).toMatch(text)
  })
  it('gives the two commands', () => {
    for (const text of [/`astera runtime logs --list --human`/, /`astera runtime logs --follow`/, /`astera runtime diagnose`/, /--all-logs/]) expect(part()).toMatch(text)
  })
  it('is pointed at where a person looks when something is wrong', () => {
    expect(section(read('docs/remote-runtime.md'), '## Troubleshooting')).toContain('(#logs-and-diagnosis)')
    expect(section(read('docs/usage-guide.md'), '### On a remote computer')).toContain('(remote-runtime.md#logs-and-diagnosis)')
  })
})

describe('the command page on logs and diagnosis', () => {
  it('walks through `runtime logs` and `runtime diagnose`', () => {
    const paras = read('docs/cli.md').split('\n\n')
    const logs = paras.find((p) => p.startsWith('`logs`')) ?? ''
    for (const text of [/asks\s+no\s+Host/, /--list/, /--follow/, /--page/, /`start`/, /`end`/, /agent\s+session/, /--human/]) expect(logs).toMatch(text)
    const diagnose = paras.find((p) => p.startsWith('`diagnose`')) ?? ''
    for (const text of [/--out/, /--all-logs/, /--stdout/, /40\s+seconds/, /`leftOut`/, /not\s+replaced/, /\(remote-runtime\.md#logs-and-diagnosis\)/]) expect(diagnose).toMatch(text)
  })
  it('says what the login check looks at in a login file', () => {
    expect(read('docs/cli.md')).toMatch(/expiry\s+written\s+in\s+Claude's/)
  })
})

