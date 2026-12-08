// @ts-check
// The open project's Compose files (PE-04's Run Configuration link): Astera's Compose run configurations run the same
// file, and Docker labels the projects they start with it. A file counts only when it is inside the project's root after
// following links, compared without case on Windows, so a link can never point an action outside the project.
import path from 'node:path'

/** The names Compose reads by itself, in its own order of preference. */
export const COMPOSE_FILES = /** @type {const} */ (['compose.yaml', 'compose.yml', 'docker-compose.yaml', 'docker-compose.yml'])

/** @typedef {{ realpath(p: string): Promise<string>, stat(p: string): Promise<{ isFile(): boolean }> }} FsLike */
/** @typedef {{ name: string, status: string, configFiles: string[] }} Project */

/** @param {string} platform */
const pathsOf = (platform) => (platform === 'win32' ? path.win32 : path.posix)

/**
 * Whether `file` is inside `root` (not the root itself), both resolved through links. False when either cannot be
 * resolved, a file that is not there among them.
 * @param {string} root
 * @param {string} file
 * @param {FsLike} fs
 * @param {string} platform
 * @returns {Promise<boolean>}
 */
export async function insideRoot(root, file, fs, platform) {
  const P = pathsOf(platform)
  let r
  let f
  try {
    r = P.resolve(await fs.realpath(root))
    f = P.resolve(await fs.realpath(file))
  } catch {
    return false
  }
  if (platform === 'win32') {
    r = r.toLowerCase()
    f = f.toLowerCase()
  }
  const rel = P.relative(r, f)
  return rel !== '' && !rel.startsWith('..') && !P.isAbsolute(rel)
}

/**
 * The Compose files present in `root` (not below it), as `root` joined with each name, each a file inside the root.
 * @param {string} root
 * @param {FsLike} fs
 * @param {string} [platform]
 * @returns {Promise<string[]>}
 */
export async function composeFilesIn(root, fs, platform = process.platform) {
  const P = pathsOf(platform)
  /** @type {string[]} */
  const found = []
  for (const name of COMPOSE_FILES) {
    const file = P.join(root, name)
    try {
      if (!(await fs.stat(file)).isFile()) continue
    } catch {
      continue
    }
    if (await insideRoot(root, file, fs, platform)) found.push(file)
  }
  return found
}

/**
 * Each project marked `inProject` when one of its Compose files is inside the open project.
 * @param {Project[]} projects
 * @param {string | null} root
 * @param {FsLike} fs
 * @param {string} platform
 * @returns {Promise<Array<Project & { inProject: boolean }>>}
 */
export async function markProjects(projects, root, fs, platform) {
  return Promise.all(
    projects.map(async (p) => {
      let inProject = false
      if (root !== null) for (const f of p.configFiles) if (await insideRoot(root, f, fs, platform)) inProject = true
      return { ...p, inProject }
    })
  )
}
