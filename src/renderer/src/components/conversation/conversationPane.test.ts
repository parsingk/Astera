import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import type { ModelDescriptor } from '../../../../core/models/types'
import type { AppendMessage } from '@assistant-ui/react'
import {
  toThreadMessages,
  mergeTurns,
  nextTurnsFor,
  shouldResetPaging,
  composerTextOf,
  shouldCloseStaleOpen,
  shouldLoadEarlier,
  LOAD_EARLIER_MARGIN_PX,
  modelLineOf,
  pendingModelLabelOf
} from './ConversationPane'
import type { ConvTurn } from '../../../../core/history/convTypes'

// Shared by mergeTurns's and nextTurnsFor's describe blocks below — both need "some existing turns",
// and nextTurnsFor's own tests need mergeTurns's actual behavior underneath them, not a lookalike.
const turnA: ConvTurn = { id: 'a', role: 'user', parts: [{ kind: 'text', text: 'a' }] }
const turnB: ConvTurn = { id: 'b', role: 'assistant', parts: [{ kind: 'text', text: 'b' }] }
const turnC: ConvTurn = { id: 'c', role: 'user', parts: [{ kind: 'text', text: 'c' }] }

describe('toThreadMessages — a failed turn', () => {
  // A turn the CLI could not run (convTypes' failure part) reads the way the live error notice does.
  it('draws a failure as text through the given wording', () => {
    const [message] = toThreadMessages(
      [{ id: 't', role: 'assistant', parts: [{ kind: 'failure', message: 'model not enabled' }] }],
      (m) => `failed: ${m}`
    )
    expect(message.content).toEqual([{ type: 'text', text: 'failed: model not enabled' }])
  })
})

describe('toThreadMessages', () => {
  it('maps a text part, a tool part with an outcome, and a tool part without one', () => {
    const turn: ConvTurn = {
      id: 'turn-1',
      role: 'assistant',
      parts: [
        { kind: 'text', text: 'reading the file' },
        {
          kind: 'tool',
          id: 'tool-1',
          name: 'Read',
          target: 'src/a.ts',
          outcome: { ok: true, detail: '10 lines' }
        },
        { kind: 'tool', id: 'tool-2', name: 'Bash', target: 'npm test', outcome: null }
      ]
    }

    const [message] = toThreadMessages([turn])

    expect(message.content).toEqual([
      { type: 'text', text: 'reading the file' },
      {
        type: 'tool-call',
        toolCallId: 'tool-1',
        toolName: 'Read',
        args: { target: 'src/a.ts' },
        result: { ok: true, detail: '10 lines' }
      },
      {
        type: 'tool-call',
        toolCallId: 'tool-2',
        toolName: 'Bash',
        args: { target: 'npm test' },
        result: undefined
      }
    ])
    // Named directly: ToolRow (./ToolRow.tsx) reads `result === undefined` as "still running". A
    // mapping that let `null` pass through unchanged would fail this line while still passing a
    // looser "is falsy" check.
    const runningPart = message.content[2] as { result: unknown }
    expect(runningPart.result).toBe(undefined)
    expect(runningPart.result).not.toBeNull()
  })

  // ToolRow draws a SendUserFile row's files as buttons; they reach it only through args
  it("hands a SendUserFile part's files to the row in its args", () => {
    const [message] = toThreadMessages([
      {
        id: 't1',
        role: 'assistant',
        parts: [{ kind: 'tool', id: 'tool-1', name: 'SendUserFile', target: 'G1 v3', outcome: null, files: ['/out/g1.mp4'] }]
      }
    ])
    expect((message.content[0] as { args: unknown }).args).toEqual({ target: 'G1 v3', files: ['/out/g1.mp4'] })
  })

  it('keeps a text part and a tool part in the order the turn held them', () => {
    const turn: ConvTurn = {
      id: 'turn-2',
      role: 'assistant',
      parts: [
        { kind: 'tool', id: 'tool-1', name: 'Grep', target: 'TODO', outcome: { ok: true, detail: '3 files' } },
        { kind: 'text', text: 'found three matches' }
      ]
    }

    const [message] = toThreadMessages([turn])

    // `ThreadMessageLike.content` is typed as `string | readonly (...)[]` (the string form is a
    // shortcut this mapping never produces) — cast to the array form to read `.type` off each part.
    const content = message.content as readonly { type: string }[]
    expect(content.map((part) => part.type)).toEqual(['tool-call', 'text'])
  })
})

describe('mergeTurns', () => {
  it('appends a genuinely new turn', () => {
    const result = mergeTurns([turnA, turnB], [turnC], false)
    expect(result).toEqual([turnA, turnB, turnC])
  })

  it('replaces a re-emitted turn in place, not at the end', () => {
    // Three turns, then the first comes back with its tool call resolved — main's own scenario
    // (core/types.ts's doc on conversation:append): a result landing in a later read re-emits the
    // whole turn that owns it, with the same id.
    const resolvedA: ConvTurn = {
      id: 'a',
      role: 'user',
      parts: [
        { kind: 'tool', id: 'tool-1', name: 'Bash', target: 'npm test', outcome: { ok: true, detail: '' } }
      ]
    }

    const result = mergeTurns([turnA, turnB, turnC], [resolvedA], false)

    // Identity and order both — a bug that appends the replacement instead of replacing in place
    // would still produce a three-element array (turnB, turnC, resolvedA), so length alone proves
    // nothing here. The first element has to be resolvedA, and the array has to be the same length
    // it started at.
    expect(result).toHaveLength(3)
    expect(result[0]).toEqual(resolvedA)
    expect(result[1]).toEqual(turnB)
    expect(result[2]).toEqual(turnC)
  })

  it('discards everything held when restarted is true', () => {
    const result = mergeTurns([turnA, turnB], [turnC], true)
    // Not [turnA, turnB, turnC] — restarted means incoming is the whole conversation from here, not
    // an addition to what was drawn before.
    expect(result).toEqual([turnC])
  })
})

describe('nextTurnsFor', () => {
  // Two panes can be open on two different sessions at once (conversation:append fires app-wide,
  // per session, regardless of which pane is showing it) — this is the check that stands between
  // them and drawing each other's turns.
  it('merges when the event belongs to this pane\'s own session', () => {
    const result = nextTurnsFor('s1', [turnA], { sessionId: 's1', turns: [turnB], restarted: false })
    expect(result).toEqual([turnA, turnB])
  })

  // Reference identity, not just content — a filter that let a foreign event through would still
  // produce an array that *looks* like [turnA] if the event's own turns happened to be empty or
  // duplicate it, so this pins that `prev` itself comes back untouched, not a copy of it.
  // The replace-by-id guarantee lives in mergeTurns, and this is the only test that reaches it
  // through nextTurnsFor's own interface. Without it, an edit that stops delegating and appends
  // instead passes every other test here: the neighbouring merge test adds a NEW id, which looks
  // identical whether it was appended or merged. A resolved tool call would then draw a second
  // copy of its turn below the pending one instead of filling it in.
  it('replaces a turn of the same id in place, not at the end', () => {
    const resolved = { ...turnA, parts: [{ kind: 'text' as const, text: 'resolved' }] }
    const result = nextTurnsFor('s1', [turnA, turnB], {
      sessionId: 's1',
      turns: [resolved],
      restarted: false
    })
    expect(result).toHaveLength(2)
    expect(result[0]).toEqual(resolved)
    expect(result[1]).toBe(turnB)
  })

  it('leaves turns exactly as they were — same reference — for a foreign session', () => {
    const prev = [turnA]
    const result = nextTurnsFor('s1', prev, { sessionId: 's2', turns: [turnB], restarted: false })
    expect(result).toBe(prev)
  })
})

describe('shouldResetPaging', () => {
  it('true for this pane\'s own restart', () => {
    expect(shouldResetPaging('s1', { sessionId: 's1', restarted: true })).toBe(true)
  })

  it('false for this pane\'s own append that is not a restart', () => {
    expect(shouldResetPaging('s1', { sessionId: 's1', restarted: false })).toBe(false)
  })

  // The same blind spot nextTurnsFor's foreign-session test guards: a restart on a session this
  // pane is not showing must not reset a paging window that is still perfectly valid.
  it('false for a restart reported on a foreign session', () => {
    expect(shouldResetPaging('s1', { sessionId: 's2', restarted: true })).toBe(false)
  })
})


describe('composerTextOf', () => {
  it('joins only the text parts and ignores the rest', () => {
    const parts = [
      { type: 'text', text: 'hello ' },
      // A non-text part that happens to carry a `.text` field of its own — no real part type does
      // (ImageMessagePart has no `.text`), but `Array.prototype.join` renders a genuinely *missing*
      // `.text` as `''` regardless of whether the filter ran, so a fixture without one cannot tell
      // "filtered before mapping" apart from "not filtered, relying on undefined-to-empty-string
      // coercion". This sentinel value would leak into the result if the filter were ever removed.
      { type: 'image', image: 'data:image/png;base64,abc', text: 'SHOULD NOT APPEAR' },
      { type: 'text', text: 'world' }
    ] as unknown as AppendMessage['content']

    expect(composerTextOf(parts)).toBe('hello world')
  })
})

// The rule this guards is the one the hand check caught: an `open` that resolves after its own run
// ended must not close a session a newer run has since opened. Unconditional closing looks harmless
// in the code and leaves every other test here green, while the pane it breaks still draws its turns
// and simply stops updating.
describe('shouldCloseStaleOpen', () => {
  it('does not close a session the pane is still mounted for', () => {
    expect(shouldCloseStaleOpen('s1', 's1')).toBe(false)
  })

  it('closes when the pane has unmounted', () => {
    expect(shouldCloseStaleOpen(null, 's1')).toBe(true)
  })

  it('closes the old session when the pane has moved to another one', () => {
    expect(shouldCloseStaleOpen('s2', 's1')).toBe(true)
  })
})



describe('pendingModelLabelOf', () => {
  const m = (over: Partial<ModelDescriptor>): ModelDescriptor =>
    ({ provider: 'claude', id: 'x', name: 'X', description: null, isDefault: false, ...over }) as ModelDescriptor
  const claudeList = [
    m({ id: 'default', name: 'Default (recommended)', isDefault: true, resolvedModel: 'claude-opus-5[1m]' }),
    m({ id: 'opus[1m]', name: 'Opus (1M context)', resolvedModel: 'claude-opus-5[1m]' }),
    m({ id: 'claude-fable-5-1[1m]', name: 'Fable', resolvedModel: 'claude-fable-5-1' })
  ]

  // The settings' model is the one the session will run, so it is the one to name. Resolved through
  // the list rather than shown raw, because the settings say `claude-fable-5-1[1m]` and `system/init`
  // says `claude-fable-5-1` -- both measured on this machine. Going through the list means the label
  // does not change at all when the first turn finally reports it.
  it('names the model the settings choose, as the CLI will report it', () => {
    expect(pendingModelLabelOf(claudeList, 'claude-fable-5-1[1m]')).toBe('claude-fable-5-1')
  })

  // The earlier label named the list's `default` entry whenever it had one, which is a description of
  // what the default option means and not a statement about this session. On an account whose settings
  // chose Fable it read "Default (recommended) · claude-opus-5[1m]" and the first turn came back Fable.
  it('does not fall back to the default entry when the settings have chosen', () => {
    expect(pendingModelLabelOf(claudeList, 'opus[1m]')).toBe('claude-opus-5[1m]')
  })

  // Nothing chosen means the CLI really does use its default, so naming that entry is correct here --
  // and its resolution is what `system/init` will report, measured on an account with no model set.
  it('names the default entry when the settings choose nothing', () => {
    expect(pendingModelLabelOf(claudeList, null)).toBe('claude-opus-5[1m]')
  })

  // codex's list carries no resolvedModel at all and its default entry is a model rather than an alias
  // for one, so the entry's own name is both the shortest and the truest thing to show.
  it('falls back to the entry name where there is nothing to resolve', () => {
    expect(pendingModelLabelOf([m({ id: 'gpt-6-astra', name: 'GPT-6-Astra', isDefault: true })], null))
      .toBe('GPT-6-Astra')
  })

  // A model the list does not carry is still what the settings say, so it is still better than naming
  // a different one. It is shown as written.
  it('shows a chosen model the list does not carry, as written', () => {
    expect(pendingModelLabelOf(claudeList, 'some-model-the-list-never-heard-of'))
      .toBe('some-model-the-list-never-heard-of')
  })

  it('is null when there is nothing to go on', () => {
    expect(pendingModelLabelOf([], null)).toBeNull()
    expect(pendingModelLabelOf([m({ id: 'sonnet', name: 'Sonnet' })], null)).toBeNull()
  })
})

describe('modelLineOf', () => {
  const format = (model: string, effort: string): string => `${model} @ ${effort}`

  // Every Claude model id carries the vendor's own name in front of it, and the composer sits inside
  // this app where that is never in question -- a session is Claude's or codex's and the pane already
  // says which. The prefix cost a third of a narrow button for nothing. Only at the front, and only
  // that exact word: a model with it in the middle keeps it.
  it("drops the vendor prefix a Claude model id carries", () => {
    expect(modelLineOf({ model: 'claude-fable-5-1', effort: null }, format)).toBe('fable-5-1')
    expect(modelLineOf({ model: 'claude-opus-5[1m]', effort: null }, format)).toBe('opus-5[1m]')
    expect(modelLineOf({ model: 'claude-opus-5', effort: 'xhigh' }, format)).toBe('opus-5 @ xhigh')
  })

  it('drops it from the fallback too, which is the same name by another route', () => {
    expect(modelLineOf({ model: null, effort: null }, format, 'claude-opus-5[1m]')).toBe('opus-5[1m]')
  })

  // codex's names have no such prefix, and nothing else may be trimmed off a name the CLI chose.
  it('leaves every other name exactly as the CLI gave it', () => {
    expect(modelLineOf({ model: 'gpt-6-astra', effort: null }, format)).toBe('gpt-6-astra')
    expect(modelLineOf({ model: 'my-claude-fork', effort: null }, format)).toBe('my-claude-fork')
    expect(modelLineOf({ model: 'claude', effort: null }, format)).toBe('claude')
  })

  it('joins the model and the effort', () => {
    expect(modelLineOf({ model: 'Opus 5', effort: 'xhigh' }, format)).toBe('Opus 5 @ xhigh')
  })

  it('draws the model alone rather than an effort with nothing to belong to', () => {
    expect(modelLineOf({ model: 'Opus 5', effort: null }, format)).toBe('Opus 5')
  })

  it('draws nothing at all when the CLI has not said what it is running', () => {
    expect(modelLineOf({ model: null, effort: 'xhigh' }, format)).toBeNull()
    expect(modelLineOf({ model: null, effort: null }, format)).toBeNull()
  })

  // Before the first turn the CLI has said nothing (system/init arrives with the turn), but the model
  // list it answered at the handshake names the account's default. That is worth drawing, alone —
  // an effort with no reported model still belongs to nothing.
  it('falls back to the given default model while the CLI has said nothing', () => {
    expect(modelLineOf({ model: null, effort: null }, format, 'claude-opus-5[1m]')).toBe('opus-5[1m]')
    expect(modelLineOf({ model: null, effort: 'xhigh' }, format, 'claude-opus-5[1m]')).toBe('opus-5[1m]')
  })

  it('the reported model wins over the fallback', () => {
    expect(modelLineOf({ model: 'Opus 5', effort: null }, format, 'claude-opus-5[1m]')).toBe('Opus 5')
  })

  it('a null fallback changes nothing', () => {
    expect(modelLineOf({ model: null, effort: null }, format, null)).toBeNull()
  })
})








// Infinite-scroll paging for earlier turns. The 'nothing to scroll' branch is not a nicety: the
// load-earlier button is gone, so a window shorter than the viewport leaves the reader with no way
// to reach what came before.
describe('shouldLoadEarlier', () => {
  /** A viewport with a scrollbar, parked wherever the reader left it. */
  const scrolled = (scrollTop: number): { scrollTop: number; scrollHeight: number; clientHeight: number } => ({
    scrollTop,
    scrollHeight: 4000,
    clientHeight: 800
  })

  it('loads when the reader comes within the margin of the top', () => {
    expect(shouldLoadEarlier({ ...scrolled(LOAD_EARLIER_MARGIN_PX), more: true, loadingMore: false })).toBe(true)
  })

  it('loads at the very top', () => {
    expect(shouldLoadEarlier({ ...scrolled(0), more: true, loadingMore: false })).toBe(true)
  })

  it('leaves a reader further down alone', () => {
    expect(
      shouldLoadEarlier({ ...scrolled(LOAD_EARLIER_MARGIN_PX + 1), more: true, loadingMore: false })
    ).toBe(false)
  })

  it('does not stack a second request on the one in flight', () => {
    expect(shouldLoadEarlier({ ...scrolled(0), more: true, loadingMore: true })).toBe(false)
  })

  it('does nothing once the start of the file has been reached', () => {
    expect(shouldLoadEarlier({ ...scrolled(0), more: false, loadingMore: false })).toBe(false)
  })

  it('loads when there is nothing to scroll, wherever the viewport claims to be', () => {
    // No scrollbar: no scroll event will ever arrive, so this is the only thing that keeps paging.
    const unscrollable = { scrollTop: 0, scrollHeight: 500, clientHeight: 800 }
    expect(shouldLoadEarlier({ ...unscrollable, more: true, loadingMore: false })).toBe(true)
  })

  it('still respects a request in flight when there is nothing to scroll', () => {
    const unscrollable = { scrollTop: 0, scrollHeight: 500, clientHeight: 800 }
    expect(shouldLoadEarlier({ ...unscrollable, more: true, loadingMore: true })).toBe(false)
  })
})

// Performance audit R1: every change to a conversation re-made every turn's message, and assistant-ui re-converted and
// re-drew all of them. An unchanged turn (the same object) gives the same message object.
describe('toThreadMessages — unchanged turns keep their message', () => {
  it('answers the same message object for the same turn', () => {
    const a = { id: 'a', role: 'user' as const, parts: [{ kind: 'text' as const, text: 'hi' }] }
    const b = { id: 'b', role: 'assistant' as const, parts: [{ kind: 'text' as const, text: 'yo' }] }
    const first = toThreadMessages([a])
    const second = toThreadMessages([a, b])
    expect(second[0]).toBe(first[0])
    expect(second[1]).toEqual({ id: 'b', role: 'assistant', content: [{ type: 'text', text: 'yo' }] })
  })

  it('words a failure the way it is asked each time', () => {
    const f = { id: 'f', role: 'assistant' as const, parts: [{ kind: 'failure' as const, message: 'boom' }] }
    expect(toThreadMessages([f], (m) => `one ${m}`)[0].content).toEqual([{ type: 'text', text: 'one boom' }])
    expect(toThreadMessages([f], (m) => `two ${m}`)[0].content).toEqual([{ type: 'text', text: 'two boom' }])
  })
})

// W4: context reaches a chat session the way it reaches a terminal one, through the session bus, into the composer and
// unsent (the person sends it). A terminal session's TerminalView registers its paste; a chat session has none.
describe('a chat session takes a paste from the session bus', () => {
  const paneSrc = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'ConversationPane.tsx'), 'utf8')
  it('registers its composer insert for its session, and lets go on unmount', () => {
    // Final review I1: registered as a paste that never submits, so Design Mode's paste-and-Enter refuses a chat session
    expect(paneSrc).toMatch(/useEffect\(\(\) => sessionBus\.registerPaste\(sessionId, insertIntoComposer, \{ submits: false \}\), \[sessionId, insertIntoComposer\]\)/)
    // Final review M5: the insert says whether it landed (a hidden or locked composer takes nothing)
    expect(paneSrc).toMatch(/if \(!input \|\| input\.disabled\) return false;/)
    expect(paneSrc).toMatch(/if \(document\.activeElement !== input\) return false;\s*return document\.execCommand\("insertText", false, text\);/)
  })
})

// The `@` list moved into useComposerCompletion; what it asks and what it puts on the line did not change.
describe('the @ list of a Claude chat is unchanged', () => {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const pane = readFileSync(path.join(here, 'ConversationPane.tsx'), 'utf8')
  const hook = readFileSync(path.join(here, 'useComposerCompletion.ts'), 'utf8')

  it('asks conversation.files for this session with the typed query', () => {
    expect(pane).toContain('window.api.conversation.files(sessionId, query)')
  })

  it('puts @relPath and a space in place of the token, and a command over the whole line', () => {
    expect(hook).toContain('`@${row.label} `')
    expect(hook).toContain('fileTokenAt(')
    expect(hook).toContain('input.setSelectionRange(token.start')
  })

  it('keeps Up, Down, Enter, Tab and Escape for the open menu', () => {
    for (const key of ['"ArrowDown"', '"ArrowUp"', '"Enter"', '"Tab"', '"Escape"']) expect(hook).toContain(key)
  })

  it('a chat asks main for its own `/` rows, once per open list', () => {
    expect(pane).toContain('slashRows: () => window.api.chat.listCommands(sessionId)')
    expect(pane).not.toContain('slashRows: async () => []')
  })
})

describe('the + button', () => {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const attach = readFileSync(path.join(here, '../assistant-ui/elements/attachment.aui.tsx'), 'utf8')
  const thread = readFileSync(path.join(here, '../assistant-ui/elements/thread.aui.tsx'), 'utf8')
  const pane = readFileSync(path.join(here, 'ConversationPane.tsx'), 'utf8')

  it('the + button hands its files to the same handler as a drop', () => {
    expect(attach).toContain('type="file"')
    expect(attach).toContain('multiple')
    expect(attach).toContain('aui-composer-add-attachment')
    expect(attach).toContain('ComposerAttachContext')
    expect(thread).toContain('ComposerAttachContext.Provider')
    expect(pane).toMatch(/onComposerFiles\(files\)[\s\S]*onAttachFiles=\{onComposerFiles\}/)
  })

  it('the Claude pane shuts nothing; the optional attachDisabled is an agent chat\'s', () => {
    expect(pane).not.toContain('attachDisabled')
    expect(thread).toContain('attachDisabled?: boolean | undefined')
    expect(attach).toContain('disabled={disabled}')
  })

  it('with no handler the button is not drawn', () => {
    expect(attach).toMatch(/onPick === null\) return null/)
  })
})

describe('a Codex built-in sent from the pane', () => {
  it('drops its pending echo once the send succeeds, since Codex writes no user record for it', () => {
    const src = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'ConversationPane.tsx'), 'utf8')
    expect(src).toMatch(/await window\.api\.chat\.send\(sessionId, text\);\s*[\s\S]{0,400}leavesNoUserTurn\(chat === null \? null : chat\.provider, text\)\) \{\s*setPending\(\(prev\) => dropPending\(prev, echoId\)\)/)
  })
})
