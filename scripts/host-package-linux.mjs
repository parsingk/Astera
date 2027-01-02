#!/usr/bin/env node
// Assembles the Linux Host package: Astera's CLI and Host with their own Node, for a server with no desktop, as
// dist-installer/astera-host-<version>-linux-x64.tar.gz, dist-installer/astera-host_<version>_amd64.deb and
// dist-installer/SHA256SUMS (docs/superpowers/specs/2026-12-21-headless-host-package-design.md §1–§3).
//
// Runs after `electron-vite build`, in the same ubuntu:22.04 job that builds the app's own Linux packages
// (.github/workflows/linux-package.yml): node-pty has no Linux prebuild and `npm ci` compiles it there, against that
// image's glibc, which is the floor this package declares. node-pty is an N-API module, so the pty.node built for the
// app loads under this package's plain Node too.
//
//   node scripts/host-package-linux.mjs            # skips unless on Linux
//   node scripts/host-package-linux.mjs --force    # assemble anyway
//   node scripts/host-package-linux.mjs --out dir  # write to dir, not dist-installer
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'
import { isMain } from './build-packages.mjs'
import { fetchPinned } from './fetch-pinned.mjs'
import { packageFiles } from './host-package-files.mjs'
import { bundlePackages, dependencyClosure, reachableFiles } from './host-runtime-scan.mjs'
import { sbomOf, sbomProblems, shippedPackages } from './host-package-sbom.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const CACHE = join(ROOT, 'build', '.cache')
const STAGE = join(ROOT, 'build', 'host-package')

/** The Windows Host runtime's Node (scripts/host-runtime.mjs `NODE`), for Linux: both Hosts run one Node. The hash is
 *  nodejs.org's SHASUMS256.txt line for this file, pinned here, whose win-x64/node.exe line is the Windows pin. */
export const NODE_LINUX = {
  version: '24.15.0',
  url: 'https://nodejs.org/dist/v24.15.0/node-v24.15.0-linux-x64.tar.xz',
  sha256: '472655581fb851559730c48763e0c9d3bc25975c59d518003fc0849d3e4ba0f6',
  cache: 'node-v24.15.0-linux-x64.tar.xz'
}

/** The glibc of the ubuntu:22.04 build image: the floor of node-pty's pty.node and of Node's own binary. */
const GLIBC = '2.35'

/** What the package runs from out/main: the CLI, the Host it starts, and what the Host starts from beside host.js. */
const ENTRIES = ['cli.js', 'host.js', 'plugin-host.js', 'sandbox-check.js', 'pi-acp.js']
/** Loaded by a variable name (src/core/sandbox/srtCheck.ts `loadSrt`), so the scan cannot see it: named here, and shipped
 *  as the app's deb ships it (electron-builder.yml), whole but the Windows helper. */
const SANDBOX = '@anthropic-ai/sandbox-runtime'
/** Names the scan reads that nothing loads: node-pty is copied apart below, and the plugin SDK is only named inside the
 *  CLI's plugin templates (src/cli/pluginTemplates.ts), text it writes for a plugin author. */
const NOT_LOADED = new Set(['node-pty', '@astera-app/plugin-sdk'])

export function shimScript() {
  return [
    '#!/bin/sh',
    "# Astera's CLI from the Host package: its own Node on its own cli.js, found from where this file really is,",
    '# through any symlink (/usr/bin/astera, ~/.local/bin/astera).',
    'set -e',
    '# Its Node is an x64 program: on another computer the exec below would only say "Exec format error". 78 is what the',
    '# service does not start again.',
    'ARCH=$(uname -m)',
    'case $ARCH in',
    '  x86_64 | amd64) ;;',
    '  *)',
    '    echo "astera: this package is for x64 computers, and this one is $ARCH" >&2',
    '    exit 78',
    '    ;;',
    'esac',
    '# How it was called, before any link is followed: where a newer version is looked for once one is installed.',
    'case $0 in',
    '  /*) ASTERA_LAUNCHED_AS=$0 ;;',
    '  *) ASTERA_LAUNCHED_AS=$PWD/$0 ;;',
    'esac',
    'export ASTERA_LAUNCHED_AS',
    'SELF=$(readlink -f "$0")',
    'ROOT=$(dirname "$(dirname "$SELF")")',
    'exec "$ROOT/node/bin/node" "$ROOT/app/out/main/cli.js" "$@"',
    ''
  ].join('\n')
}

export function unitFile(execStart) {
  return [
    '[Unit]',
    'Description=Astera Runtime',
    '',
    '[Service]',
    `ExecStart=${execStart}`,
    'Restart=on-failure',
    'RestartSec=5',
    '# 78: no Host can start here until a person changes something (`astera runtime status` says what).',
    'RestartPreventExitStatus=78',
    "# The agents this Runtime starts are looked up on this PATH, not your shell's. To add the folders that hold claude and",
    '# codex (`command -v claude`, `command -v codex`), run systemctl --user edit astera-runtime and set Environment=PATH=',
    '# there, not in this file: an upgrade replaces this file. Then systemctl --user restart astera-runtime.',
    '# `astera runtime status` says when one is missing here.',
    'Environment=PATH=%h/.local/bin:/usr/local/bin:/usr/bin:/bin',
    '',
    '[Install]',
    'WantedBy=default.target',
    ''
  ].join('\n')
}

/** The app deb's maintainer (electron-builder.yml `linux.maintainer`): one name for both packages. */
export function maintainerOf(builderYml) {
  const m = parse(builderYml)?.linux?.maintainer
  if (typeof m !== 'string' || m === '') throw new Error('electron-builder.yml has no linux.maintainer')
  return m
}

export function debControl({ version, installedSizeKb, maintainer }) {
  return [
    'Package: astera-host',
    `Version: ${version}`,
    'Architecture: amd64',
    `Maintainer: ${maintainer}`,
    `Installed-Size: ${installedSizeKb}`,
    // libstdc++6: pty.node links it (the app deb's ELF check found it); every Ubuntu has it, the package says so anyway.
    `Depends: libc6 (>= ${GLIBC}), libstdc++6`,
    // What a sandboxed Claude Task's checks run on (src/core/i18n/messages/en.ts session.spawn.sandbox.runtimeMissing).
    'Recommends: git, bubblewrap, socat, ripgrep',
    // The app's deb (Package: astera) makes /usr/bin/astera its own in its postinst, and removing it deletes the link:
    // with both, each would take the command (and this unit's ExecStart) from the other. dpkg holds a conflict both ways.
    'Conflicts: astera',
    'Section: devel',
    'Priority: optional',
    'Homepage: https://github.com/parsingk/Astera',
    'Description: Astera Runtime for a server with no desktop',
    ' The Astera CLI and Host with their own Node: run Astera agent Jobs on this',
    ' machine for an Astera app elsewhere, through the Remote Runtime.',
    ''
  ].join('\n')
}

/** hostProtocol: what a Host of this install speaks to its CLIs and the app; cliProtocol: what `astera version` reports. */
export function hostManifest({ version, node, glibc, hostProtocol, cliProtocol }) {
  return { kind: 'host-package', version, node, arch: 'x64', glibc, hostProtocol, cliProtocol }
}

/** Where the packages go: dist-installer, or the folder `--out` names (the checks' second build, release checks design
 *  §5.1), under `root`. */
export function outFolder(argv, root) {
  const at = argv.indexOf('--out')
  if (at < 0) return join(root, 'dist-installer')
  const dir = argv[at + 1]
  if (!dir || dir.startsWith('--')) throw new Error('--out needs a folder')
  return join(root, dir)
}

export function sha256sums(entries) {
  return [...entries]
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map((e) => `${e.sha256}  ${e.name}\n`)
    .join('')
}

/** `export const CLI_PROTOCOL = N` in src/core/orchestration/cliOutput.ts: what `astera version` reports. */
export function cliProtocol(cliOutputSource) {
  const m = /export const CLI_PROTOCOL = (\d+)/.exec(cliOutputSource)
  if (!m) throw new Error('CLI_PROTOCOL not found in cliOutput.ts')
  return Number(m[1])
}

/** `export const HOST_PROTOCOL = N` in packages/client/src/protocol.ts: the Host protocol the design's manifest names. */
export function hostProtocol(protocolSource) {
  const m = /export const HOST_PROTOCOL = (\d+)/.exec(protocolSource)
  if (!m) throw new Error('HOST_PROTOCOL not found in packages/client/src/protocol.ts')
  return Number(m[1])
}

const sha256Of = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')

/** Bytes under `dir`, symlinks not followed. */
const sizeOf = (dir) => {
  let n = 0
  const walk = (p) => {
    const s = statSync(p, { throwIfNoEntry: false })
    if (!s) return
    if (!s.isDirectory()) return void (n += s.size)
    for (const e of readdirSync(p)) walk(join(p, e))
  }
  walk(dir)
  return n
}

async function main() {
  const OUT = outFolder(process.argv.slice(2), ROOT)
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  const version = pkg.version
  const files = packageFiles(version)
  const built = join(ROOT, 'out', 'main')
  // Failing here rather than shipping a package whose Host cannot start (host-runtime.mjs's rule).
  for (const f of ENTRIES) {
    if (!existsSync(join(built, f))) throw new Error(`out/main/${f} is missing — run \`electron-vite build\` before this script`)
  }
  const pty = join(ROOT, 'node_modules', 'node-pty')
  const ptyNode = join(pty, 'build', 'Release', 'pty.node')
  if (!existsSync(ptyNode)) throw new Error(`node-pty was not compiled here (${ptyNode} is missing) — run npm ci on Linux`)

  return fetchPinned(NODE_LINUX, CACHE, 'host-package').then(() => {
    rmSync(STAGE, { recursive: true, force: true })
    const name = `astera-host-${version}-linux-x64`
    const tree = join(STAGE, name)
    mkdirSync(tree, { recursive: true })

    // Node: the binary and its licence, from the pinned archive.
    const unpacked = join(STAGE, 'node')
    mkdirSync(unpacked, { recursive: true })
    const top = `node-v${NODE_LINUX.version}-linux-x64`
    execFileSync('tar', ['-xJf', join(CACHE, NODE_LINUX.cache), '-C', unpacked, `${top}/bin/node`, `${top}/LICENSE`], { stdio: 'inherit' })
    mkdirSync(join(tree, 'node', 'bin'), { recursive: true })
    cpSync(join(unpacked, top, 'bin', 'node'), join(tree, 'node', 'bin', 'node'))
    chmodSync(join(tree, 'node', 'bin', 'node'), 0o755)
    cpSync(join(unpacked, top, 'LICENSE'), join(tree, 'LICENSE.node.txt'))
    rmSync(unpacked, { recursive: true, force: true })

    // The bundles, and the chunks they share (their names carry build hashes; host-runtime.mjs copies the folder too).
    const main = join(tree, 'app', 'out', 'main')
    mkdirSync(main, { recursive: true })
    for (const f of ENTRIES) cpSync(join(built, f), join(main, f))
    if (existsSync(join(built, 'chunks'))) cpSync(join(built, 'chunks'), join(main, 'chunks'), { recursive: true })

    // node-pty: its entry, its JavaScript, and the pty.node compiled in this job.
    const modules = join(tree, 'app', 'node_modules')
    const ptyOut = join(modules, 'node-pty')
    mkdirSync(join(ptyOut, 'build', 'Release'), { recursive: true })
    cpSync(join(pty, 'package.json'), join(ptyOut, 'package.json'))
    cpSync(join(pty, 'lib'), join(ptyOut, 'lib'), { recursive: true })
    cpSync(ptyNode, join(ptyOut, 'build', 'Release', 'pty.node'))

    // Every package the bundles load, with its resolved closure, each at the path npm put it (host-runtime.mjs's rule).
    const scanned = new Set(ENTRIES.flatMap((f) => bundlePackages(join(built, f))))
    const packages = [...scanned].filter((n) => !NOT_LOADED.has(n))
    for (const rel of dependencyClosure(ROOT, [...packages, SANDBOX])) {
      const from = join(ROOT, ...rel.split('/'))
      const srtWin = rel === `node_modules/${SANDBOX}` ? join(from, 'vendor', 'srt-win') : null
      cpSync(from, join(tree, 'app', ...rel.split('/')), {
        recursive: true,
        filter: (src) =>
          (src === from || !src.slice(from.length + 1).split(/[\\/]/).includes('node_modules')) && (srtWin === null || !src.startsWith(srtWin))
      })
      console.log(`host-package: shipped ${rel.slice('node_modules/'.length)}`)
    }

    // The skills `astera help` reads (resolveSkillsDir: <cli.js>/../../resources/skills), with the plugin SDK reference
    // the app's package puts beside them (electron-builder.yml extraResources).
    cpSync(join(ROOT, 'resources', 'skills'), join(tree, 'app', 'resources', 'skills'), { recursive: true })
    cpSync(join(ROOT, 'docs', 'plugin-api.md'), join(tree, 'app', 'resources', 'skills', 'plugin-api.md'))

    // Licences: Astera's, Node's (above), and what pi-acp.js, cli.js and host.js bundle (electron-builder.yml ships the same).
    cpSync(join(ROOT, 'LICENSE'), join(tree, 'LICENSE'))
    mkdirSync(join(tree, 'licenses'), { recursive: true })
    cpSync(join(ROOT, 'node_modules', 'pi-acp', 'LICENSE'), join(tree, 'licenses', 'pi-acp.txt'))
    cpSync(join(ROOT, 'node_modules', '@modelcontextprotocol', 'client', 'LICENSE'), join(tree, 'licenses', 'modelcontextprotocol-sdk.txt'))
    cpSync(join(ROOT, 'node_modules', '@opentelemetry', 'api', 'LICENSE'), join(tree, 'licenses', 'opentelemetry-api.txt'))

    mkdirSync(join(tree, 'bin'), { recursive: true })
    writeFileSync(join(tree, 'bin', 'astera'), shimScript())
    chmodSync(join(tree, 'bin', 'astera'), 0o755)
    mkdirSync(join(tree, 'share', 'systemd'), { recursive: true })
    writeFileSync(join(tree, 'share', 'systemd', 'astera-runtime.service'), unitFile('%h/.local/bin/astera runtime serve'))
    const manifest = hostManifest({
      version,
      node: NODE_LINUX.version,
      glibc: GLIBC,
      hostProtocol: hostProtocol(readFileSync(join(ROOT, 'packages', 'client', 'src', 'protocol.ts'), 'utf8')),
      cliProtocol: cliProtocol(readFileSync(join(ROOT, 'src', 'core', 'orchestration', 'cliOutput.ts'), 'utf8'))
    })
    writeFileSync(join(tree, 'host-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)

    // The SBOM, from the tree as it stands and from what each shipped bundle holds (host-package-sbom.mjs)
    const compiled = JSON.parse(readFileSync(join(built, 'bundled-packages.json'), 'utf8'))
    const bundled = new Set()
    for (const f of new Set(ENTRIES.flatMap((e) => reachableFiles(join(built, e))))) {
      const rel = relative(built, f).split('\\').join('/')
      if (!compiled[rel]) throw new Error(`${rel} is in the package and out/main/bundled-packages.json does not know it`)
      for (const p of compiled[rel]) bundled.add(p)
    }
    const shipped = shippedPackages(modules)
    const sbom = sbomOf({
      version,
      node: NODE_LINUX,
      shipped,
      bundled: [...bundled],
      lock: JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8')),
      created: `${new Date().toISOString().slice(0, 19)}Z`,
      patches: readdirSync(join(ROOT, 'patches'))
    })
    const problems = sbomProblems(sbom, shipped)
    if (problems.length > 0) throw new Error(`the SBOM is not whole: ${problems.join('; ')}`)

    mkdirSync(OUT, { recursive: true })
    writeFileSync(join(OUT, files.sbom), `${JSON.stringify(sbom, null, 2)}\n`)
    const tarName = files.tar
    execFileSync('tar', ['--owner=0', '--group=0', '--numeric-owner', '-czf', join(OUT, tarName), '-C', STAGE, name], { stdio: 'inherit' })

    // The deb: the same tree at /opt/astera-host, the CLI on PATH, and the unit with the /usr/bin path.
    const debRoot = join(STAGE, 'deb')
    cpSync(tree, join(debRoot, 'opt', 'astera-host'), { recursive: true })
    mkdirSync(join(debRoot, 'usr', 'bin'), { recursive: true })
    symlinkSync('/opt/astera-host/bin/astera', join(debRoot, 'usr', 'bin', 'astera'))
    mkdirSync(join(debRoot, 'usr', 'lib', 'systemd', 'user'), { recursive: true })
    writeFileSync(join(debRoot, 'usr', 'lib', 'systemd', 'user', 'astera-runtime.service'), unitFile('/usr/bin/astera runtime serve'))
    const installedSizeKb = Math.ceil(sizeOf(join(debRoot, 'opt')) / 1024) + Math.ceil(sizeOf(join(debRoot, 'usr')) / 1024)
    mkdirSync(join(debRoot, 'DEBIAN'), { recursive: true })
    writeFileSync(
      join(debRoot, 'DEBIAN', 'control'),
      debControl({ version, installedSizeKb, maintainer: maintainerOf(readFileSync(join(ROOT, 'electron-builder.yml'), 'utf8')) })
    )
    const debName = files.deb
    execFileSync('dpkg-deb', ['--root-owner-group', '--build', debRoot, join(OUT, debName)], { stdio: 'inherit' })

    writeFileSync(
      join(OUT, 'SHA256SUMS'),
      sha256sums([tarName, debName, files.sbom].map((n) => ({ name: n, sha256: sha256Of(join(OUT, n)) })))
    )
    console.log(`host-package: an SBOM of ${sbom.packages.length} packages, ${shipped.length} of them folders of the tree`)
    console.log(`host-package: ${tarName}, ${debName} and SHA256SUMS in ${relative(ROOT, OUT)}/ (${(sizeOf(tree) / 1048576).toFixed(1)} MB unpacked)`)
  })
}

if (isMain(process.argv[1], import.meta.url)) {
  if (process.platform !== 'linux' && !process.argv.includes('--force')) {
    // node-pty's pty.node is compiled for the machine that runs npm ci: only a Linux build has one to ship.
    console.log('host-package: not building on Linux — skipped (--force to assemble anyway)')
  } else {
    main().catch((err) => {
      console.error(`host-package: ${err.message}`)
      process.exit(1)
    })
  }
}
