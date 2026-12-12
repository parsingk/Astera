// An ACP agent session's tab (S5 Task 11): the Host's session, on this computer's Host (`localAcpCall`) or a paired
// Runtime's (`remoteAcpCall`). Its conversation draws with the remote chat's pane on that route; the header says which
// agent it is and where its lifecycle stands, and offers only what that lifecycle and the agent allow (lib/acpSessions.ts
// `headerActionsOf`): stop the turn, resume the same conversation, restart from its record, end the session. Its notices
// say what the record holds: a turn whose outcome is unknown, earlier turns trimmed, a part not saved, the session it
// restarted from. Every refusal is the app's own words, from its code (never the Host's English sentence).
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { SessionStateBanners, stateBannerHeight } from "../SessionStateBanners";
import type { SchedStateEvent } from "../../../../core/types";
import { RemoteConversationPane, REMOTE_CHAT_POLL_MS } from "./RemoteConversationPane";
import { useI18n } from "../../i18n/I18nProvider";
import { toast } from "../../lib/toast";
import * as sessionBus from "../../lib/sessionBus";
import { confirmModal } from "../../lib/confirm";
import type { Message } from "../../../../core/i18n";
import { callErrorText, pollEvery, sameOrNext, type RemoteSessionRef } from "../../lib/remoteSessions";
import {
  acpFactsProblem,
  acpRefusalMessage,
  acpRowsOf,
  headerActionsOf,
  lifecycleLabelKey,
  type AcpCall,
  type AcpFactsReply,
  type AcpSessionRow
} from "../../lib/acpSessions";

export function AcpConversationPane({
  sessionId,
  call,
  readOnly = false,
  remote = false,
  sessionKey,
  agentName,
  onOpen,
  schedState = null
}: {
  sessionId: string;
  call: AcpCall;
  /** A read-only pairing with the Runtime it runs on: it is read, and nothing is changed. */
  readOnly?: boolean;
  /** On a paired Runtime: a read that fails is its link's, which comes back on its own. */
  remote?: boolean;
  /** The tab's key, where it is not the id (a Runtime's session: `<runtimeId>:<id>`). */
  sessionKey?: string;
  /** The agent's name as the tab knows it, until the facts say. */
  agentName?: string | null;
  /** A session restarted from this one's record, to open beside it. */
  onOpen?: (row: AcpSessionRow) => void;
  /** The session's schedule, when it has a live one (release step 5): the banner a Claude chat wears, in a strip of its own. */
  schedState?: SchedStateEvent | null;
}): ReactNode {
  const { t, tm } = useI18n();
  const callRef = useRef(call);
  callRef.current = call;
  const remoteRef = useRef(remote);
  remoteRef.current = remote;
  const [facts, setFacts] = useState<AcpFactsReply | null>(null);
  const [unreachable, setUnreachable] = useState<Message | null>(null);
  // A resume the Host refused or that failed: Restart from record is then the way on, and offered
  const [resumeFailed, setResumeFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const paneRef = useRef<HTMLDivElement>(null);

  /** Puts text into the composer as though it had been typed, as a Claude chat's ConversationPane does: `insertText`, since
   *  the composer is a controlled input and only a real edit reaches the store behind it. */
  const insertIntoComposer = useCallback((text: string): boolean => {
    const input = paneRef.current?.querySelector("textarea");
    if (!input || input.disabled) return false;
    input.focus();
    // A hidden pane's composer cannot take focus, and then nothing is inserted: say so rather than claim it landed
    if (document.activeElement !== input) return false;
    return document.execCommand("insertText", false, text);
  }, []);
  // Text the editor or the problems list sends to this session (release step 7, lib/agentSendHold.ts) lands in the
  // composer, unsent, as a Claude chat's does: only for a session on this computer's Host that this window may change, and
  // never submitting (the browser's send goes through the Host's agent-send instead).
  useEffect(
    () => (remote || readOnly ? undefined : sessionBus.registerPaste(sessionId, insertIntoComposer, { submits: false })),
    [sessionId, remote, readOnly, insertIntoComposer]
  );

  // The header's own read of the facts: the pane reads them too, through the same shared reader (one read serves both).
  useEffect(() => {
    let stopped = false;
    const tick = async (): Promise<void> => {
      const r = await callRef.current("sessions-facts", { id: sessionId });
      if (stopped) return;
      if (r.status === 200) {
        setFacts((held) => sameOrNext(held, r.body as AcpFactsReply));
        setUnreachable(null);
      } else setUnreachable(acpFactsProblem(r, remoteRef.current));
    };
    const stop = pollEvery(tick, REMOTE_CHAT_POLL_MS, { paused: () => document.hidden });
    return () => {
      stopped = true;
      stop();
    };
  }, [sessionId]);

  const acp = facts?.acp ?? null;
  const name = acp?.agentName || agentName || "";
  const actions = acp
    ? headerActionsOf(acp, { readOnly, resumeFailed })
    : { send: false, cancel: false, resume: false, checkpoint: false, close: false };
  // A resume that worked starts over: a later failure offers the restart again
  const lifecycle = acp?.lifecycle ?? null;
  useEffect(() => {
    if (lifecycle === "ready" || lifecycle === "running") setResumeFailed(false);
  }, [lifecycle]);

  const word = useCallback(
    (r: { status: number; body: unknown }): string => tm(acpRefusalMessage(r, { agent: name, lifecycle })) ?? "",
    [tm, name, lifecycle]
  );

  const act = useCallback(
    async (cmd: string, args: Record<string, unknown>): Promise<{ status: number; body: unknown } | null> => {
      setBusy(true);
      try {
        const r = await callRef.current(cmd, { id: sessionId, ...args });
        if (r.status === 200) return r;
        toast.error(word(r));
        return null;
      } catch (err) {
        // A call that failed before any Host answered: its own words
        toast.error(callErrorText(err));
        return null;
      } finally {
        setBusy(false);
      }
    },
    [sessionId, word]
  );

  const cancel = (): void => void act("sessions-cancel", {});
  const resume = async (): Promise<void> => {
    const r = await act("sessions-resume", {});
    if (!r) setResumeFailed(true);
  };
  const checkpoint = async (): Promise<void> => {
    const ok = await confirmModal({ title: t("acp.session.checkpoint"), body: t("acp.session.checkpointBody"), confirmLabel: t("acp.session.checkpoint") });
    if (!ok) return;
    const r = await act("sessions-resume", { checkpoint: true });
    if (!r) return;
    // The new session, briefed from this one's record: it opens beside this one, which stays as it is
    const [row] = acpRowsOf([r.body]);
    if (row && row.id !== sessionId) onOpen?.(row);
  };
  const end = async (): Promise<void> => {
    const ok = await confirmModal({ title: t("acp.session.end"), body: t("acp.session.endBody"), confirmLabel: t("acp.session.end") });
    if (!ok) return;
    await act("sessions-stop", {});
  };

  const statusClass = lifecycle === "running" || lifecycle === "canceling" ? "is-working" : lifecycle === "awaitingApproval" ? "is-waiting" : "";
  const header = (
    <>
      {name && <span className="remote-session-name">{name}</span>}
      {lifecycle && <span className={`remote-chat-status ${statusClass}`}>{t(lifecycleLabelKey(lifecycle))}</span>}
      {facts?.model && <span className="remote-chat-model">{facts.model}</span>}
      {unreachable && <span className="remote-chat-note">{tm(unreachable)}</span>}
      {readOnly && <span className="remote-chat-note">{t("remote.session.readOnly")}</span>}
      <span className="remote-chat-spacer" />
      {actions.cancel && (
        <button type="button" className="remote-chat-button" disabled={busy} onClick={cancel}>
          {t("acp.session.cancel")}
        </button>
      )}
      {actions.resume && (
        <button type="button" className="remote-chat-button" disabled={busy} onClick={() => void resume()}>
          {t("acp.session.resume")}
        </button>
      )}
      {actions.checkpoint && (
        <button type="button" className="remote-chat-button" disabled={busy} onClick={() => void checkpoint()}>
          {t("acp.session.checkpoint")}
        </button>
      )}
      {actions.close && (
        <button type="button" className="remote-chat-button is-danger" disabled={busy} onClick={() => void end()}>
          {t("acp.session.end")}
        </button>
      )}
    </>
  );
  const notices = acp && (
    <>
      {acp.uncertain && <div className="remote-chat-note is-block">{t("acp.session.uncertain")}</div>}
      {acp.trimmed && <div className="remote-chat-note is-block">{t("acp.session.trimmed")}</div>}
      {acp.incomplete && <div className="remote-chat-note is-block">{t("acp.session.incomplete")}</div>}
      {acp.restartOf && <div className="remote-chat-note is-block">{t("acp.session.restartOf", { id: acp.restartOf })}</div>}
    </>
  );

  // The pane's own reference of the session: the route carries every command, so no Runtime is named here
  const session = useMemo<RemoteSessionRef>(
    () => ({ runtimeId: "", sessionId, key: sessionKey ?? sessionId, kind: "chat", title: null, accountId: null, cwd: null, alive: true }),
    [sessionId, sessionKey]
  );
  // The banner is absolutely positioned: the strip gives it a box of its own above the thread, as ConversationPane does.
  // The wrapper is always there, so the pane below it is not mounted again when a schedule starts or ends.
  const bannerHeight = stateBannerHeight(null, schedState);
  return (
    <div ref={paneRef} className="relative flex h-full min-h-0 flex-col">
      {bannerHeight > 0 && (
        <div className="relative shrink-0" style={{ height: bannerHeight }}>
          <SessionStateBanners sessionId={sessionId} rollState={null} schedState={schedState} />
        </div>
      )}
      <div className="min-h-0 flex-1">
        <RemoteConversationPane
          session={session}
          readOnly={readOnly}
          call={call}
          header={header}
          notices={notices}
          canInterrupt={actions.cancel}
          canSend={actions.send}
          agentName={name || undefined}
        />
      </div>
    </div>
  );
}
