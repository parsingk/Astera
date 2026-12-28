"use client";

import { useEffect, useState, type ReactNode } from "react";
import { formatElapsed } from "../../../../core/orchestration/elapsed";
import { useI18n } from "../../i18n/I18nProvider";
import { RequestCardHead } from "./RequestCardHead";

/** The mark that says the CLI is doing something.
 *
 *  Drawn at the end of the output, under the last message, rather than above the composer where it
 *  used to be. It goes where the answer itself is about to appear, which is where the person is
 *  already looking, and it leaves the slot above the input for the things that need an answer.
 *
 *  Three things, so that a long wait cannot be taken for a frozen window: the app's own three dots
 *  (the explorer and the history wait with them), a word for what is going on, and the time since it
 *  began. `tool` is the word's one choice: a tool of the last turn is still running, or the agent is
 *  thinking. The time counts from when this pane first showed the mark, and is left out of what a
 *  screen reader hears, which would otherwise be read a new line every second.
 *
 *  `onStop` is given where it is needed: an agent chat's composer keeps its stop button for the whole
 *  turn, and its head row has another. A Claude or Codex chat's mark carries the way to stop, which is the other half of the same report: the composer's own stop
 *  button belongs to assistant-ui's `isRunning`, and that is deliberately narrow — it also decides
 *  whether a message can be typed at all, and both CLIs take one while they work and queue it. So for
 *  most of a turn the button was simply not there, and Escape, which has always worked, is not
 *  something anyone can see. The control sits with the mark instead, up for exactly as long as it is.
 */
export function RunningNotice({
  tool,
  onStop
}: {
  tool: boolean;
  onStop?: () => void;
}): ReactNode {
  const { t } = useI18n();
  const [since] = useState(() => Date.now());
  const [now, setNow] = useState(since);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);

  return (
    <div
      role="status"
      data-slot="conversation-running"
      className="text-muted-foreground flex items-center gap-2 px-2 py-0.5 text-sm"
    >
      <span className="loading-dots" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
      <span>{t(tool ? "conversation.running.working" : "conversation.running.thinking")}</span>
      <span className="text-xs tabular-nums" aria-hidden="true">
        {formatElapsed(new Date(since).toISOString(), now)}
      </span>
      {onStop && (
        <button
          type="button"
          onClick={onStop}
          className="hover:text-foreground ms-1 cursor-pointer text-xs underline-offset-2 hover:underline"
        >
          {t("conversation.running.interrupt")}
        </button>
      )}
    </div>
  );
}

/** What the pane says once the session has ended. The composer is shut behind it — the pty is gone and
 *  a word typed here would reach nothing — and the way back is the terminal, which is where a session
 *  is restarted.
 *
 *  `onGoTerminal` null (or absent) hides that way back, for the same reason QuestionCard's own prop
 *  takes null: a chat session has no terminal beside it to go to (ConversationPane.tsx, Task 10).
 *
 *  This used to be a bare title. The terminal pane has always said "종료됨 (코드 8)"; this one said
 *  only "이 세션은 종료되었습니다" and, worse, drew instead of the error banner rather than beside it —
 *  so the reason a dying CLI left on stderr never reached the screen (design D2/F2). `exitCode` and
 *  `reason` fold that story back in: the code goes in the title (numberless code says nothing, so
 *  `exitCode === null` keeps the old bare title), the one-line reason sits under it, and the rest of
 *  what the process said waits behind `detail`'s fold rather than spilling into the banner body.
 *
 *  `onRestart` is null unless design F5's own condition holds — a death that looks like a toolchain
 *  refusal *and* a manager main actually found (`ChatState.bypassOffer`). ConversationPane.tsx is the
 *  only caller that ever passes a function, and what it passes does not itself retry anything: it
 *  opens the confirm dialog (BypassRetryDialog.tsx) that has to run first, because skipping a folder's
 *  pinned toolchain is a judgement nobody but the person can make (design §4 F5's five-part copy).
 *  A button that pressed straight through to the retry, with no chance to read what it gives up,
 *  would be the same silent override S7 exists to forbid — just moved one click later. */
export function ExitedNotice({
  onGoTerminal,
  exitCode = null,
  reason = null,
  detail = null,
  onRestart = null
}: {
  onGoTerminal?: (() => void) | null;
  /** The process's exit code, when the session had one. Null keeps the old bare title. */
  exitCode?: number | null;
  /** One line — the first thing the process said on stderr as it went (design S1). */
  reason?: string | null;
  /** The whole stderr tail, folded away: a person needs the line above, and only sometimes the rest. */
  detail?: string | null;
  onRestart?: (() => void) | null;
}): ReactNode {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <div role="status" data-slot="conversation-exited" className="req-card">
      <RequestCardHead
        title={exitCode === null ? t("conversation.exited.title") : t("conversation.exited.withCode", { code: exitCode })}
        dot={exitCode === null || exitCode === 0 ? "ended" : "failed"}
      >
        <div className="req-card-actions">
          {detail !== null && detail.trim() !== "" && (
            <button type="button" className="quiet" onClick={() => setOpen((v) => !v)}>
              {t("conversation.exited.detail")}
            </button>
          )}
          {onRestart !== null && (
            <button type="button" className="primary" onClick={onRestart}>
              {t("conversation.exited.restart")}
            </button>
          )}
          {onGoTerminal !== null && onGoTerminal !== undefined && (
            <button type="button" className="primary" onClick={onGoTerminal}>
              {t("conversation.pending.terminal")}
            </button>
          )}
        </div>
      </RequestCardHead>
      {reason !== null && <p className="req-card-note">{reason}</p>}
      {open && detail !== null && <pre className="req-card-detail">{detail}</pre>}
    </div>
  );
}

/** One line a chat session's pane has to say and nobody has to act on: the last turn's error, a replay
 *  whose head was lost, a process that will not outlive the app (paneTransport.ts's ChatBanner). Built
 *  like QueuedNotice and SlashCommandNotice — the same quiet border, the same padding — minus the way
 *  out they offer, because a chat session has no terminal to send anyone to. */
export function ChatNotice({ text }: { text: string }): ReactNode {
  return (
    <div
      role="status"
      data-slot="chat-notice"
      className="border-border/60 text-muted-foreground rounded-(--composer-radius) border px-4 py-2.5 text-sm"
    >
      {text}
    </div>
  );
}
