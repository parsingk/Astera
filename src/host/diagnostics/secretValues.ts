// Every secret value a profile keeps, for taking them out of a log on its way to a person (remote logs and diagnosis
// design §5.2). Held in memory for one answer and never given on.
//
// Read as plain files, not through each store's own checks: those keep a file somebody else could have changed from being
// used, and here a value is only looked for. What a check would refuse is hidden all the same. Nothing is locked and
// nothing is made: a folder that is not there holds nothing.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { appKeyPath, hostKeyPath } from '../../core/host/hostKey'
import { tokenPath } from '../../core/mcp/httpToken'
import { extensionPaths, profilePaths } from '../../core/profile/paths'
import { pluginsRoot } from '../plugins/registry'

const absent = (e: unknown): boolean => (e as NodeJS.ErrnoException).code === 'ENOENT'
/** Told of each file or folder that is there and could not be read. What it stands beside is still read. */
type Miss = () => void
const textOf = async (file: string, miss: Miss): Promise<string | null> => {
  try {
    return await fs.readFile(file, 'utf8')
  } catch (e) {
    if (!absent(e)) miss()
    return null
  }
}
const namesIn = async (dir: string, miss: Miss): Promise<string[]> => {
  try {
    return await fs.readdir(dir)
  } catch (e) {
    if (!absent(e)) miss()
    return []
  }
}
/** The files of a secret store's folder (core/secrets/secretStore.ts) that hold a value: not its lock, nor one being
 *  written. */
const storeValues = async (dir: string, miss: Miss, wanted: (name: string) => boolean = () => true): Promise<Array<string | null>> =>
  Promise.all((await namesIn(dir, miss)).filter((n) => n !== 'lock' && !n.startsWith('.') && wanted(n)).map((n) => textOf(path.join(dir, n), miss)))

/** Each place that keeps secrets, by the name a person is told when it could not be read. */
const PLACES: ReadonlyArray<{ name: string; values(profileDir: string, miss: Miss): Promise<Array<string | null>> }> = [
  { name: 'the shared extensions', values: (p, miss) => storeValues(extensionPaths(p).secrets, miss) },
  {
    name: 'the plugins',
    values: async (p, miss) => {
      const dir = path.join(pluginsRoot(p), 'secrets')
      const entries = await fs.readdir(dir, { withFileTypes: true }).catch((e: unknown) => {
        if (!absent(e)) miss()
        return []
      })
      // A folder for each plugin; a file that lies beside them is no plugin's, and its text is hidden like one
      return (await Promise.all(entries.map(async (e) => (e.isDirectory() ? storeValues(path.join(dir, e.name), miss) : [await textOf(path.join(dir, e.name), miss)])))).flat()
    }
  },
  // `t.<id>` are fingerprints of commands, not secrets
  { name: 'the registered agents', values: (p, miss) => storeValues(profilePaths(p).agentSecrets, miss, (n) => n.startsWith('e.') || n === 'trust-key') },
  { name: "this Runtime's identity", values: async (p, miss) => [await textOf(path.join(p, 'remote', 'identity.key'), miss)] },
  { name: 'the paired Runtimes', values: (p, miss) => storeValues(path.join(p, 'runtimes'), miss, (n) => n.endsWith('.token')) },
  { name: 'the Host', values: (p, miss) => Promise.all([textOf(hostKeyPath(p), miss), textOf(appKeyPath(p), miss)]) },
  {
    name: 'Slack',
    values: async (p, miss) => {
      const text = await textOf(path.join(p, 'slack.json'), miss)
      if (text === null) return []
      const kept = JSON.parse(text) as Record<string, unknown> | null
      return [kept?.botToken, kept?.appToken, kept?.webhookUrl].map((v) => (typeof v === 'string' ? v : null))
    }
  },
  { name: 'the MCP entrance', values: async (p, miss) => [await textOf(tokenPath(p), miss)] }
]

export async function profileSecretValues(profileDir: string): Promise<{ values: string[]; unchecked: string[] }> {
  const missed = new Set<string>()
  const read = await Promise.all(
    PLACES.map((place) => {
      const miss = (): void => void missed.add(place.name)
      return place.values(profileDir, miss).catch(() => (miss(), []))
    })
  )
  return {
    values: read.flat().flatMap((v) => (v !== null && v.trim() !== '' ? [v.trim()] : [])),
    unchecked: PLACES.flatMap((place) => (missed.has(place.name) ? [place.name] : []))
  }
}
