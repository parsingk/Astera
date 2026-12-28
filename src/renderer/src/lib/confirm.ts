/** Confirmation modal store. Replaces window.confirm — the native modal halts the renderer synchronously
 *  and its OS chrome styling clashes with the app theme. It returns a promise, so existing flows keep
 *  working as `if (!(await confirmModal(...))) return`. Displaying it is ConfirmHost's job. */

/** 확인 창 안의 곁가지 선택 하나. 되돌릴 수 없는 동작에 딸린 결정을 그 자리에서 받는다 —
 *  "지울까?" 를 물으면서 "합칠까? 폴더도 지울까?" 를 따로 묻지 않게 한다. */
import type { ReactNode } from 'react'

export type ConfirmChoice = {
  id: string
  label: string
  /** 라벨 아래 작게. 그 선택이 무엇을 잃게 하는지 적는 자리다 */
  hint?: string
  /** 이 선택이 속한 영역의 이름. 이어지는 같은 이름의 선택들이 그 이름 아래 한 영역으로 묶이고, 영역 사이에 선이
   *  그어진다(등록 창의 MCP 서버·스킬·플러그인). 없으면 줄마다 종류를 적지 않는 보통의 목록이다 */
  group?: string
  defaultChecked?: boolean
}
export type ConfirmRequest = {
  title: string
  body: string
  /** Drawn after the body in a code block, as it is: a command the person must see before it runs, as a Claude Code
   *  marketplace's (Claude plugin sharing §5.4). With it, Cancel has focus, so a stray Enter does not run the command. */
  code?: string
  /** Drawn after the choices, before the buttons: what to read last, as a git question's line of the agent sessions in its
   *  folder. */
  footer?: string
  /** Drawn after the body in a box: what stands in the way, item by item with its icon and a quieter word beside it, then a
   *  closing note, as the sessions of a plugin's agents its removal would end (provider plugin SDK §8); a warning box unless
   *  `tone` is plain. An item's `rows` are label and value pairs under it, a value in code or words with a quieter note,
   *  struck through when `gone`: what an agent an install adds runs, and the line an update replaces (§6). `hint` is under
   *  the title. */
  notice?: {
    tone?: 'warn' | 'plain'
    title: string
    hint?: string
    items: { label: string; meta?: string; icon?: ReactNode; rows?: { label: string; value: string; code?: boolean; note?: string; gone?: boolean }[] }[]
    note?: string
  }
  /** A plugin's install or update consent, drawn as the approved mockup (12-20): a head of the plugin's tile, the title
   *  and `meta` (its version and where it comes from); the body, the notice's items as cards under its title, and the
   *  choices in one card under `choicesTitle` (`empty` in their place when there are none); then the trust sentence
   *  beside the buttons, `short` with `full` on hover (spec §31). */
  consent?: { meta: string; choicesTitle: string; empty?: string; trust: { short: string; full: string } }
  confirmLabel?: string
  cancelLabel?: string
  choices?: ConfirmChoice[]
  /** A line of text the person must type before confirming, drawn after the body: a dismissal's note (Phase 3 Part 1b).
   *  The confirm button is off while it is blank. `secret`: a password field, as a panel's secret prompt (PE-B part 1).
   *  `initial`: the text it opens with (a rename opens on the old name). `check`: what is wrong with the text, shown under
   *  the field with the confirm off, or null (a branch name git would refuse). */
  input?: { label: string; maxLength: number; secret?: boolean; initial?: string; check?: (text: string) => string | null }
  /** No button holds the focus, so a stray Enter answers nothing: a plugin panel's prompt, which a key press in the panel
   *  can open (PE-B part 1). The modal itself has it, so Escape still closes it. */
  focusNone?: boolean
  /** Cancel holds the focus, as in a confirm that shows a command: one whose confirm loses work (a hunk discard), so a
   *  stray Enter keeps it. */
  cancelFocus?: boolean
}
/** 확인 결과. checked 는 켜진 choice 의 id 들 — 취소면 언제나 빈 배열이다. text 는 input 에 친 글, 확인했을 때만 */
/** `dismissed`: closed with Escape or a click outside it rather than its Cancel button, which a plugin panel's prompt
 *  reads as no answer (PE-B part 1). */
export type ConfirmAnswer = { ok: boolean; checked: string[]; text?: string; dismissed?: true }
export type PendingConfirm = ConfirmRequest & { resolve: (answer: ConfirmAnswer) => void }

const listeners = new Set<(pending: PendingConfirm | null) => void>()
let pending: PendingConfirm | null = null

function emit(): void {
  for (const listener of listeners) listener(pending)
}

export function subscribe(listener: (pending: PendingConfirm | null) => void): () => void {
  listeners.add(listener)
  listener(pending)
  return () => {
    listeners.delete(listener)
  }
}

/** For suppressing the global shortcuts — App's key handler checks this alongside modalOpenRef. */
export function isConfirmOpen(): boolean {
  return pending !== null
}

/** Takes the confirm/cancel answer as a promise. If one is already open it resolves as a cancel — so hammering a tab's ✕ does not stack modals. */
export function confirmModal(request: ConfirmRequest): Promise<boolean> {
  return confirmModalWithChoices(request).then((a) => a.ok)
}

/** choices 를 함께 묻는 확인 창. **confirmModal 을 그대로 둔 이유**: 호출부가 열 곳이고 대부분은
 *  boolean 하나로 끝나는 자리다(`if (!(await confirmModal(...))) return`) — 반환 타입을 바꾸면 이
 *  기능과 무관한 파일이 함께 고쳐진다. 저장소와 화면은 하나를 공유한다. */
export function confirmModalWithChoices(request: ConfirmRequest): Promise<ConfirmAnswer> {
  if (pending) return Promise.resolve({ ok: false, checked: [] })
  return new Promise<ConfirmAnswer>((resolve) => {
    pending = { ...request, resolve }
    emit()
  })
}

/** A confirmation that asks for a line of text: the text typed, or null when the person cancelled. */
export function confirmModalWithInput(request: ConfirmRequest & { input: { label: string; maxLength: number } }): Promise<string | null> {
  return confirmModalWithChoices(request).then((a) => (a.ok ? (a.text ?? '') : null))
}

export function settle(ok: boolean, checked: string[] = [], text?: string, dismissed = false): void {
  const current = pending
  if (!current) return
  pending = null
  emit()
  // 취소는 언제나 빈 배열이다 — 켜 둔 체크박스가 취소를 타고 흘러나가면 부르는 쪽이 그것을 선택으로
  // 읽을 수 있다. 친 글도 같다
  current.resolve({ ok, checked: ok ? checked : [], ...(ok && text !== undefined ? { text } : {}), ...(!ok && dismissed ? { dismissed: true as const } : {}) })
}
