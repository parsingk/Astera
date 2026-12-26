// The Host package's software bill of materials, SPDX 2.3 as JSON (release checks design §5.8): what the assembled tree
// holds, read from the tree, and what is compiled into its bundles, which no folder shows. Written by
// scripts/host-package-linux.mjs beside the packages; its name is a line of SHA256SUMS, so the signature covers it.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

/** Every package folder under a `node_modules`, nested ones too: `path` is relative to it, with forward slashes. A folder
 *  with no name or version keeps `undefined` there, for `sbomProblems` to say. */
export function shippedPackages(modules) {
  const found = []
  const one = (dir, path) => {
    const file = join(dir, 'package.json')
    const json = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
    found.push({ path, name: json.name, version: json.version, license: json.license })
    if (existsSync(join(dir, 'node_modules'))) walk(join(dir, 'node_modules'), `${path}/node_modules/`)
  }
  const walk = (dir, prefix) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (!e.isDirectory() || e.name.startsWith('.')) continue
      if (e.name.startsWith('@')) {
        for (const s of readdirSync(join(dir, e.name), { withFileTypes: true })) if (s.isDirectory()) one(join(dir, e.name, s.name), `${prefix}${e.name}/${s.name}`)
      } else one(join(dir, e.name), `${prefix}${e.name}`)
    }
  }
  walk(modules, '')
  return found
}

const UNKNOWN = 'NOASSERTION'
/** An SPDX licence expression: identifiers joined by AND, OR and WITH. npm also allows a sentence ("SEE LICENSE IN …"),
 *  an object and UNLICENSED, which are none. */
const licenceOf = (v) => (typeof v === 'string' && v !== 'UNLICENSED' && /^\(*[A-Za-z0-9.+-]+\)*( (AND|OR|WITH) \(*[A-Za-z0-9.+-]+\)*)*$/.test(v) ? v : UNKNOWN)
const splitId = (id) => {
  const at = id.lastIndexOf('@')
  return { name: id.slice(0, at), version: id.slice(at + 1) }
}
const purl = (name, version) => `pkg:npm/${name.replace('@', '%40')}@${version}`

/** `sha512-<base64>` as SPDX writes it; the strongest of the algorithms npm names. */
const checksumOf = (integrity) => {
  const m = /(?:^| )sha512-([A-Za-z0-9+/=]+)/.exec(integrity ?? '')
  return m ? [{ algorithm: 'SHA512', checksumValue: Buffer.from(m[1], 'base64').toString('hex') }] : null
}

/** The document. `shipped` is what `shippedPackages` read, `bundled` the `name@version`s compiled into the shipped
 *  bundles, `lock` the parsed package-lock.json, `patches` the file names of patches/ (patch-package's: `name+version`, a
 *  scope's slash and a nesting written as `+` and `++`). */
export function sbomOf({ version, node, shipped, bundled, lock, created, patches = [] }) {
  const patched = new Map(
    patches.flatMap((file) => {
      const m = /^(?:.*\+\+)?(.+)\+([^+]+)\.patch$/.exec(file)
      return m ? [[`${m[1].replace('+', '/')}@${m[2]}`, file]] : []
    })
  )
  const locked = new Map()
  for (const [path, p] of Object.entries(lock.packages ?? {})) {
    const name = p.name ?? path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length)
    if (path.includes('node_modules/') && !p.link) locked.set(`${name}@${p.version}`, p)
  }
  const seen = new Map()
  for (const p of shipped) if (p.name && p.version) seen.set(`${p.name}@${p.version}`, { name: p.name, version: p.version, license: p.license })
  for (const id of bundled) if (!seen.has(id)) seen.set(id, splitId(id))
  const root = 'SPDXRef-astera-host'
  const packages = [...seen.keys()].sort().map((id) => {
    const { name, version: v, license } = seen.get(id)
    const l = locked.get(id)
    const checksums = checksumOf(l?.integrity)
    return {
      SPDXID: `SPDXRef-npm-${id.replace(/^@/, 'at-').replace(/[^A-Za-z0-9.-]/g, '-')}`,
      name,
      versionInfo: v,
      downloadLocation: l?.resolved ?? UNKNOWN,
      filesAnalyzed: false,
      ...(checksums ? { checksums } : {}),
      licenseConcluded: UNKNOWN,
      licenseDeclared: licenceOf(license ?? l?.license),
      copyrightText: UNKNOWN,
      ...(patched.has(id) ? { comment: `Changed by patches/${patched.get(id)} of the Astera repository; the address and checksum are of the package before that` } : {}),
      externalRefs: [{ referenceCategory: 'PACKAGE-MANAGER', referenceType: 'purl', referenceLocator: purl(name, v) }]
    }
  })
  const title = `astera-host-${version}-linux-x64`
  const all = [
    {
      SPDXID: root,
      name: 'astera-host',
      versionInfo: version,
      supplier: 'Organization: Astera',
      downloadLocation: `https://github.com/parsingk/Astera/releases/tag/v${version}`,
      filesAnalyzed: false,
      licenseConcluded: UNKNOWN,
      licenseDeclared: 'Apache-2.0',
      copyrightText: UNKNOWN,
      primaryPackagePurpose: 'APPLICATION'
    },
    {
      SPDXID: 'SPDXRef-node',
      name: 'node',
      versionInfo: node.version,
      downloadLocation: node.url,
      filesAnalyzed: false,
      checksums: [{ algorithm: 'SHA256', checksumValue: node.sha256 }],
      licenseConcluded: UNKNOWN,
      licenseDeclared: 'MIT',
      copyrightText: UNKNOWN
    },
    ...packages
  ]
  return {
    spdxVersion: 'SPDX-2.3',
    dataLicense: 'CC0-1.0',
    SPDXID: 'SPDXRef-DOCUMENT',
    name: title,
    documentNamespace: `https://github.com/parsingk/Astera/releases/download/v${version}/${title}.spdx.json`,
    creationInfo: { created, creators: ['Organization: Astera', 'Tool: host-package-sbom.mjs'] },
    packages: all,
    relationships: [
      { spdxElementId: 'SPDXRef-DOCUMENT', relationshipType: 'DESCRIBES', relatedSpdxElement: root },
      ...all.slice(1).map((p) => ({ spdxElementId: root, relationshipType: 'CONTAINS', relatedSpdxElement: p.SPDXID }))
    ]
  }
}

/** Why the document does not say all the tree holds, one line each. */
export function sbomProblems(doc, shipped) {
  const listed = new Set(doc.packages.map((p) => `${p.name}@${p.versionInfo}`))
  return shipped.flatMap((p) => {
    if (!p.name || !p.version) return [`${p.path} has no name or no version in its package.json`]
    return listed.has(`${p.name}@${p.version}`) ? [] : [`${p.name}@${p.version} (${p.path}) is in the package and not in the SBOM`]
  })
}
