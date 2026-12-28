// src/renderer/src/components/conversation/QuestionCard.tsx
"use client";

import type { ReactNode } from "react";
import { CheckIcon, Loader2Icon } from "lucide-react";
import { useI18n } from "../../i18n/I18nProvider";
import { isAnswered, type AskForm, type Answer } from "../../../../core/prompts/askUserQuestion";
import { RequestCardHead } from "./RequestCardHead";

/** What the card offers right now. `ready` takes an answer; `answering` is one already on its way. */
export type AskCardState = "ready" | "answering";

export interface QuestionCardProps {
  /** The question as the model wrote it — from the PreToolUse hook, never from the screen. */
  form: AskForm;
  answers: Answer[];
  state: AskCardState;
  /** Why the last attempt stopped, if it did. The answers are kept; the terminal button becomes primary. */
  canSubmit: boolean;
  /** Who is asking, at the right of the card's title (RequestCardHead.tsx). */
  asker: ReactNode;
  onToggle: (question: number, option: number) => void;
  onOther: (question: number, text: string) => void;
  onSubmit: () => void;
  /** null hides the "answer in the terminal" link — a chat session's card has no terminal to fall
   *  back to (ChatRequestCard.tsx). */
  onGoTerminal: (() => void) | null;
}

/**
 * Claude Code's AskUserQuestion as a form: every option a row with its label and description, radios
 * for one choice and checkboxes for several, a free-text row per question because the CLI always offers
 * one, one section per question top to bottom, and a single Submit that is enabled only once every
 * question has an answer. Sits in the banner slot above the composer while the question is waiting.
 * A question asked alone is the card's own title; several are counted there, each above its answers.
 *
 * Vertical rather than tabbed on purpose: the complaint this answers was that the content could not be
 * seen, and the CLI's own limits (≤ 4 questions of ≤ 4 options) keep the whole form short. The card
 * scrolls inside itself past half the pane; the composer below never moves.
 */
export function QuestionCard({
  form,
  answers,
  state,
  canSubmit,
  asker,
  onToggle,
  onOther,
  onSubmit,
  onGoTerminal
}: QuestionCardProps): ReactNode {
  const { t } = useI18n();
  const busy = state === "answering";
  const only = form.questions.length === 1 ? form.questions[0]! : null;
  // Drawn whether or not it can be pressed. Hiding it made a blocked answer look like a missing
  // feature: a chat session's card always has this button (it answers over the protocol, with no
  // terminal screen to drive), and beside that one a terminal session's card looked like it simply
  // could not send. The status line to its left already says what the state is; nothing is added here.
  const canPressSubmit = state === "ready" && canSubmit;
  const status: string | null = state === "answering" ? t("conversation.ask.answering") : null;

  return (
    <div role="form" data-slot="conversation-question-card" className="req-card">
      <RequestCardHead title={only !== null ? only.question : t("chat.ask.many", { count: form.questions.length })}>{asker}</RequestCardHead>

      <div data-slot="conversation-question-list" className="req-card-questions">
        {form.questions.map((q, qi) => {
          const a = answers[qi] ?? { picks: [], other: "" };
          const kind = q.multiSelect ? "box" : "dot";
          const typed = a.other.trim() !== "";
          return (
            <section key={`${qi}-${q.question}`} data-slot="conversation-question" className="req-card-question">
              {only === null && (
                <p>
                  {q.question}
                  {isAnswered(form, answers, qi) && <CheckIcon aria-hidden="true" />}
                </p>
              )}
              <div role={q.multiSelect ? "group" : "radiogroup"} aria-label={q.question} className="req-card-opts">
                {q.options.map((opt, oi) => {
                  const on = a.picks.includes(oi);
                  return (
                    <button
                      key={`${oi}-${opt.label}`}
                      type="button"
                      role={q.multiSelect ? "checkbox" : "radio"}
                      aria-checked={on}
                      disabled={busy}
                      onClick={() => onToggle(qi, oi)}
                      className={on ? "req-card-opt on" : "req-card-opt"}
                    >
                      <Indicator kind={kind} on={on} />
                      <span>
                        <b>{opt.label}</b>
                        {opt.description !== null && <i>{opt.description}</i>}
                      </span>
                    </button>
                  );
                })}
                <label className={typed ? "req-card-opt on" : "req-card-opt"}>
                  <Indicator kind={kind} on={typed} />
                  <input
                    type="text"
                    value={a.other}
                    disabled={busy}
                    aria-label={t("conversation.ask.other")}
                    placeholder={t("conversation.ask.other")}
                    onChange={(e) => onOther(qi, e.target.value)}
                  />
                </label>
              </div>
            </section>
          );
        })}
      </div>

      <div className="req-card-actions">
        <p className="req-card-note" role="status">
          {busy && <Loader2Icon className="animate-spin" aria-hidden="true" />}
          {status}
        </p>
        {onGoTerminal !== null && (
          <button type="button" onClick={onGoTerminal}>
            {t("conversation.pending.terminal")}
          </button>
        )}
        <button type="button" className="primary" disabled={!canPressSubmit} onClick={onSubmit}>
          {t("conversation.ask.submit")}
        </button>
      </div>
    </div>
  );
}

/** A radio dot or a checkbox square, drawn rather than a native input so the whole row is the target. */
function Indicator({ kind, on }: { kind: "dot" | "box"; on: boolean }): ReactNode {
  return (
    <span aria-hidden="true" className={`req-card-mark ${kind}`}>
      {on && kind === "box" && <CheckIcon />}
    </span>
  );
}
