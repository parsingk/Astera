// src/renderer/src/components/conversation/ChatRequestCard.tsx
"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useI18n } from "../../i18n/I18nProvider";
import { toast } from "../../lib/toast";
import { answerFailedMessage } from "../../lib/remoteSessions";
import type { MessageKey } from "../../../../core/i18n";
import { PROVIDER_META, type Provider } from "../../../../core/providers/meta";
import type { ApprovalDecision, ChatAnswer, ChatRequest } from "../../../../core/chat/types";
import { approvalAskOf, approvalLinesOf } from "../../../../core/prompts/toolRequest";
import { allAnswered, emptyAnswers, setOther, togglePick, type Answer } from "../../../../core/prompts/askUserQuestion";
import { forgetOtherAskAnswers, recallAskAnswers, rememberAskAnswers } from "./askDrafts";
import { QuestionCard } from "./QuestionCard";
import { RequestAsker, RequestCardHead } from "./RequestCardHead";

export interface ChatRequestCardProps {
  sessionId: string;
  request: ChatRequest;
  /** Which CLI this session runs: its logo, and its name where no account is known. */
  provider: Provider;
  /** Where the answer goes. A local chat's goes to this app's chat manager; a remote session's to its Runtime's
   *  `sessions-answer` (Phase 9b). Rejects with what to tell the person. */
  answer?: (requestId: string, answer: ChatAnswer) => Promise<void>;
  /** A local chat's account, which the card names as the one that asks. */
  accountLabel?: string | undefined;
  /** An ACP agent session's agent, by the name it was started with (S5 Task 11): the card names it, not a CLI of
   *  `provider`'s. */
  agentName?: string;
  /** Its catalog id, for its logo. */
  agentId?: string | undefined;
  /** An ACP agent session's card words a refused answer as an answer; a Claude or Codex card words it as it did before. */
  agentSession?: boolean;
}

const errorMessageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

type AnswerFn = (requestId: string, answer: ChatAnswer) => Promise<void>;

/** The order the three decisions are offered in, left to right, so the one drawn as primary is at the
 *  card's right end — filtered to whatever `request.decisions` actually carries (a shell command offers
 *  all three; a patch may offer only accept/decline). */
const DECISION_ORDER: ApprovalDecision[] = ["decline", "acceptForSession", "accept"];
const DECISION_LABEL: Record<ApprovalDecision, MessageKey> = {
  accept: "chat.approval.accept",
  acceptForSession: "chat.approval.acceptForSession",
  decline: "chat.approval.decline"
};
/** Only a single allow is pointed at: allowing for the whole session is the person's own step. These are the app's
 *  button classes (styles.css), since its global `button` rule wins over ui/button's variants. */
const DECISION_CLASS: Record<ApprovalDecision, string | undefined> = {
  accept: "primary",
  acceptForSession: undefined,
  decline: "quiet"
};

/**
 * The chat pane's one banner slot while the CLI is waiting on an answer only a person can give: an
 * AskUserQuestion form (QuestionCard.tsx), or an approval for a tool call. Draws only what `request` says right now — the card
 * disappears the moment the pane's own state drops the request (Task 10 unmounts it), so nothing here
 * has to notice that on its own.
 */
export function ChatRequestCard({ sessionId, request, provider, answer, accountLabel, agentName, agentId, agentSession }: ChatRequestCardProps): ReactNode {
  const send: AnswerFn = answer ?? ((requestId, a) => window.api.chat.answer(sessionId, requestId, a).then(() => undefined));
  // The one place this card's CLI name is read off the provider — PROVIDER_META is the single source
  // of truth for it (AccountPanel.tsx reads the same field the same way). An agent session names its agent.
  const name = agentName || accountLabel || PROVIDER_META[provider].displayName;
  const asker = <RequestAsker name={name} provider={provider} agent={agentSession === true || !!agentName} agentId={agentId} />;
  // Keyed on the request so a new one gets a new card: the old one's `busy`/`submitting` state would otherwise survive into
  // it, and the person would meet a card whose buttons are already disabled by an answer they gave to something else.
  const card = `${sessionId}|${request.id}`;
  if (request.kind === "question")
    return <QuestionRequestCard key={card} sessionId={sessionId} request={request} asker={asker} send={send} agentSession={agentSession} />;
  return <ApprovalRequestCard key={card} sessionId={sessionId} request={request} asker={asker} send={send} agentSession={agentSession} />;
}

function QuestionRequestCard({
  sessionId,
  request,
  asker,
  send,
  agentSession
}: {
  sessionId: string;
  request: Extract<ChatRequest, { kind: "question" }>;
  asker: ReactNode;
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
      asker={asker}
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
  asker,
  send,
  agentSession
}: {
  sessionId: string;
  request: Extract<ChatRequest, { kind: "approval" }>;
  asker: ReactNode;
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
    <div role="status" data-slot="chat-request-approval" className="req-card">
      <RequestCardHead title={t(`chat.approval.ask.${approvalAskOf(request.about.tool)}` as MessageKey, { tool: request.about.tool })}>{asker}</RequestCardHead>
      <pre data-slot="chat-request-approval-lines" className="req-card-detail">
        {approvalLinesOf(request.about).map((line, i) => (
          <span key={i} className={line.tone}>
            {line.text}
          </span>
        ))}
      </pre>
      <div data-slot="chat-request-approval-choices" className="req-card-actions">
        {DECISION_ORDER.filter((d) => request.decisions.includes(d)).map((decision) => (
          <button key={decision} type="button" className={DECISION_CLASS[decision]} disabled={busy} onClick={() => void decide(decision)}>
            {t(DECISION_LABEL[decision])}
          </button>
        ))}
      </div>
    </div>
  );
}
