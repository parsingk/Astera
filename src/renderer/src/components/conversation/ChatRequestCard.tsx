// src/renderer/src/components/conversation/ChatRequestCard.tsx
"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Button } from "../ui/button";
import { useI18n } from "../../i18n/I18nProvider";
import { toast } from "../../lib/toast";
import { answerFailedMessage } from "../../lib/remoteSessions";
import type { MessageKey } from "../../../../core/i18n";
import { PROVIDER_META, type Provider } from "../../../../core/providers/meta";
import type { ApprovalDecision, ChatAnswer, ChatRequest } from "../../../../core/chat/types";
import { allAnswered, emptyAnswers, setOther, togglePick, type Answer } from "../../../../core/prompts/askUserQuestion";
import { forgetOtherAskAnswers, recallAskAnswers, rememberAskAnswers } from "./askDrafts";
import { QuestionCard } from "./QuestionCard";

export interface ChatRequestCardProps {
  sessionId: string;
  request: ChatRequest;
  /** Which CLI this session runs, so the card can name it in its title rather than say Codex always. */
  provider: Provider;
  /** Where the answer goes. A local chat's goes to this app's chat manager; a remote session's to its Runtime's
   *  `sessions-answer` (Phase 9b). Rejects with what to tell the person. */
  answer?: (requestId: string, answer: ChatAnswer) => Promise<void>;
  /** An ACP agent session's agent, by the name it was started with (S5 Task 11): the card names it, not a CLI of
   *  `provider`'s. */
  agentName?: string;
  /** An ACP agent session's card words a refused answer as an answer; a Claude or Codex card words it as it did before. */
  agentSession?: boolean;
}

const errorMessageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

type AnswerFn = (requestId: string, answer: ChatAnswer) => Promise<void>;

/** The order the three decisions are offered in when a request lists them, least to most final —
 *  filtered to whatever `request.decisions` actually carries (a shell command offers all three; a
 *  patch may offer only accept/decline). */
const DECISION_ORDER: ApprovalDecision[] = ["accept", "acceptForSession", "decline"];
const DECISION_LABEL: Record<ApprovalDecision, MessageKey> = {
  accept: "chat.approval.accept",
  acceptForSession: "chat.approval.acceptForSession",
  decline: "chat.approval.decline"
};

/**
 * The chat pane's one banner slot while the CLI is waiting on an answer only a person can give: an
 * AskUserQuestion form, drawn through the same QuestionCard the terminal sessions use, or a
 * PendingBanner-styled approval for a tool call. Draws only what `request` says right now — the card
 * disappears the moment the pane's own state drops the request (Task 10 unmounts it), so nothing here
 * has to notice that on its own.
 */
export function ChatRequestCard({ sessionId, request, provider, answer, agentName, agentSession }: ChatRequestCardProps): ReactNode {
  const send: AnswerFn = answer ?? ((requestId, a) => window.api.chat.answer(sessionId, requestId, a).then(() => undefined));
  // The one place this card's CLI name is read off the provider — PROVIDER_META is the single source
  // of truth for it (AccountPanel.tsx reads the same field the same way). An agent session names its agent.
  const who = agentName || PROVIDER_META[provider].displayName;
  if (request.kind === "question")
    return <QuestionRequestCard sessionId={sessionId} request={request} who={who} send={send} agentSession={agentSession} />;
  return <ApprovalRequestCard sessionId={sessionId} request={request} who={who} send={send} agentSession={agentSession} />;
}

function QuestionRequestCard({
  sessionId,
  request,
  who,
  send,
  agentSession
}: {
  sessionId: string;
  request: Extract<ChatRequest, { kind: "question" }>;
  who: string;
  send: AnswerFn;
  agentSession?: boolean | undefined;
}): ReactNode {
  const { t, tm } = useI18n();
  const key = `${sessionId}|${request.id}`;
  const [draft, setDraft] = useState<{ key: string; answers: Answer[] }>(() => ({
    key,
    answers: recallAskAnswers(key) ?? emptyAnswers(request.form)
  }));
  const [submitting, setSubmitting] = useState(false);

  // A fresh key (a new call) starts from whatever was drafted for it before, or blank; the previous
  // call's draft is no longer wanted — the same rule the terminal side's AskUserQuestion card keeps
  // (ConversationPane.tsx, askDrafts.ts).
  useEffect(() => {
    forgetOtherAskAnswers(key);
    setDraft((prev) => (prev.key === key ? prev : { key, answers: recallAskAnswers(key) ?? emptyAnswers(request.form) }));
    setSubmitting(false);
  }, [key, request.form]);

  useEffect(() => {
    rememberAskAnswers(draft.key, draft.answers);
  }, [draft]);

  // The render right after `key` changes (a new question replacing an answered one) can still see the
  // old draft for one pass, since the effect above runs after render — fall back to blank rather than
  // show the previous question's answers against this one's form.
  const answers = draft.key === key ? draft.answers : emptyAnswers(request.form);
  const update = (next: Answer[]): void => setDraft({ key, answers: next });

  const submit = async (): Promise<void> => {
    setSubmitting(true);
    try {
      await send(request.id, { kind: "question", answers });
    } catch (err) {
      setSubmitting(false);
      toast.error(agentSession ? (tm(answerFailedMessage(err)) ?? "") : t("chat.notice.error", { message: errorMessageOf(err) }));
    }
  };

  return (
    <QuestionCard
      form={request.form}
      answers={answers}
      state={submitting ? "answering" : "ready"}
      title={t("chat.ask.title", { who })}
      canSubmit={allAnswered(request.form, answers) && !submitting}
      onToggle={(q, option) => update(togglePick(request.form, answers, q, option))}
      onOther={(q, text) => update(setOther(request.form, answers, q, text))}
      onSubmit={() => void submit()}
      onGoTerminal={null}
    />
  );
}

function ApprovalRequestCard({
  sessionId,
  request,
  who,
  send,
  agentSession
}: {
  sessionId: string;
  request: Extract<ChatRequest, { kind: "approval" }>;
  who: string;
  send: AnswerFn;
  agentSession?: boolean | undefined;
}): ReactNode {
  const { t, tm } = useI18n();
  const [busy, setBusy] = useState(false);

  const decide = async (decision: ApprovalDecision): Promise<void> => {
    setBusy(true);
    try {
      await send(request.id, { kind: "approval", decision });
    } catch (err) {
      setBusy(false);
      toast.error(agentSession ? (tm(answerFailedMessage(err)) ?? "") : t("chat.notice.error", { message: errorMessageOf(err) }));
    }
  };

  return (
    <div
      role="status"
      data-slot="chat-request-approval"
      className="flex flex-col gap-2 rounded-(--composer-radius) border border-[var(--warn-line)] bg-[var(--warn-bg)] px-4 py-2.5 text-sm text-[var(--warn-ink)]"
    >
      <p className="font-medium">{t("chat.approval.title", { who, tool: request.about.tool })}</p>
      <pre
        data-slot="chat-request-approval-lines"
        className="max-h-72 overflow-auto rounded-md bg-black/20 px-3 py-2 font-mono text-xs leading-relaxed whitespace-pre-wrap"
      >
        {request.about.lines.join("\n")}
      </pre>
      <div data-slot="chat-request-approval-choices" className="flex flex-wrap gap-2">
        {DECISION_ORDER.filter((d) => request.decisions.includes(d)).map((decision) => (
          <Button
            key={decision}
            size="sm"
            variant={decision === "accept" ? "default" : "outline"}
            disabled={busy}
            className="max-w-full"
            onClick={() => void decide(decision)}
          >
            {t(DECISION_LABEL[decision])}
          </Button>
        ))}
      </div>
    </div>
  );
}
