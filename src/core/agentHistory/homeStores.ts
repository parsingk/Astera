// The conversations of the agents whose whole state is one folder (core/agents/homeAgents.ts), read the same way for all.
import type { HomePreset } from '../agents/homeAgents'
import type { AgentTranscript } from './types'
import { copilotStore } from './copilotStore'
import { dshStore } from './dshStore'
import { grokStore } from './grokStore'
import { hermesStore } from './hermesStore'
import { kimiStore } from './kimiStore'
import { piStore } from './piStore'
import { qwenStore } from './qwenStore'
import type { HomeStore, StoreOptions } from './storeFiles'

export const HOME_STORES: Readonly<Record<HomePreset, HomeStore>> = { copilot: copilotStore, grok: grokStore, kimi: kimiStore, qwen: qwenStore, pi: piStore, 'deepseek-harness': dshStore, hermes: hermesStore }

/** The newest `maxMessages` of what was said in a conversation. */
export async function readHomeTranscript(kind: HomePreset, home: string, id: string, maxMessages: number, o: StoreOptions = {}): Promise<AgentTranscript> {
  const all = await HOME_STORES[kind].messages(home, id, o)
  return { messages: all.slice(Math.max(0, all.length - maxMessages)), truncated: all.length > maxMessages }
}

/** The newest turn's answer, or null when it has none: an earlier turn's is never given for it (agyLastAnswer). */
export async function homeLastAnswer(kind: HomePreset, home: string, id: string, o: StoreOptions = {}): Promise<string | null> {
  const last = (await HOME_STORES[kind].messages(home, id, o)).at(-1)
  return last?.role === 'assistant' ? last.text : null
}
