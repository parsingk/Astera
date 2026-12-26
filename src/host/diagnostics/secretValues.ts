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
const textOf = async (file: string): Promise<string | null> => {
  try {
    return await fs.readFile(file, 'utf8')
  } catch (e) {
    if (absent(e)) return null
    throw e
  }
}
const namesIn = async (dir: string): Promise<string[]> => {
  try {
    return await fs.readdir(dir)
  } catch (e) {
    if (absent(e)) return []
    throw e
  }
}
/** The files of a secret store's folder (core/secrets/secretStore.ts) that hold a value: not its lock, nor one being
 *  written. */
const storeValues = async (dir: string, wanted: (name: string) => boolean = () => true): Promise<Array<string | null>> =>
  Promise.all((await namesIn(dir)).filter((n) => n !== 'lock' && !n.startsWith('.') && wanted(n)).map((n) => textOf(path.join(dir, n))))

/** Each place that keeps secrets, by the name a person is told when it could not be read. */
const PLACES: ReadonlyArray<{ name: string; values(profileDir: string): Promise<Array<string | null>> }> = [
  { name: 'the shared extensions', values: (p) => storeValues(extensionPaths(p).secrets) },
  {
    name: 'the plugins',
    values: async (p) => {
      const dir = path.join(pluginsRoot(p), 'secrets')
      return (await Promise.all((await namesIn(dir)).map((folder) => storeValues(path.join(dir, folder))))).flat()
    }
  },
  // `t.<id>` are fingerprints of commands, not secrets
  { name: 'the registered agents', values: (p) => storeValues(profilePaths(p).agentSecrets, (n) => n.startsWith('e.') || n === 'trust-key') },
  { name: "this Runtime's identity", values: async (p) => [await textOf(path.join(p, 'remote', 'identity.key'))] },
  { name: 'the paired Runtimes', values: (p) => storeValues(path.join(p, 'runtimes'), (n) => n.endsWith('.token')) },
  { name: 'the Host', values: (p) => Promise.all([textOf(hostKeyPath(p)), textOf(appKeyPath(p))]) },
  {
    name: 'Slack',
    values: async (p) => {
      const text = await textOf(path.join(p, 'slack.json'))
      if (text === null) return []
      const kept = JSON.parse(text) as Record<string, unknown> | null
      return [kept?.botToken, kept?.appToken, kept?.webhookUrl].map((v) => (typeof v === 'string' ? v : null))
    }
  },
  { name: 'the MCP entrance', values: async (p) => [await textOf(tokenPath(p))] }
]

export async function profileSecretValues(profileDir: string): Promise<{ values: string[]; unchecked: string[] }> {
  const read = await Promise.all(PLACES.map((place) => place.values(profileDir).catch(() => null)))
  return {
    values: read.flatMap((values) => (values ?? []).flatMap((v) => (v !== null && v.trim() !== '' ? [v.trim()] : []))),
    unchecked: PLACES.filter((_, i) => read[i] === null).map((place) => place.name)
  }
}
