// An ACP agent session's tab (S5 Task 11): the Host's session, on this computer's Host (`localAcpCall`) or a paired
// Runtime's (`remoteAcpCall`). Its conversation draws with the remote chat's pane on that route; the header says which
// agent it is and where its lifecycle stands, and offers only what that lifecycle and the agent allow (lib/acpSessions.ts
// `headerActionsOf`): stop the turn, resume the same conversation, restart from its record, end the session. Its notices
// say what the record holds: a turn whose outcome is unknown, earlier turns trimmed, a part not saved, the session it
// restarted from. Every refusal is the app's own words, from its code (never the Host's English sentence).
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { SessionStateBanners, stateBannerHeight } from "../SessionStateBanners";
import type { SchedStateEvent } from "../../../../core/types";
import { RemoteConversationPane } from "./RemoteConversationPane";
import { useI18n } from "../../i18n/I18nProvider";
import { toast } from "../../lib/toast";
import * as sessionBus from "../../lib/sessionBus";
import { takeHeldText } from "../../lib/agentSendHold";
import { draftOf, forgetDraft } from "./drafts";
import { confirmModal } from "../../lib/confirm";
import { confirmModelChange, sendAcceptingModelChange } from "../../lib/modelProfileChange";
import type { Message } from "../../../../core/i18n";
import { chatSignInOf } from "../../lib/agentAccounts";
import { callErrorText, sameOrNext, type RemoteSessionRef } from "../../lib/remoteSessions";
import { headShowsModel } from "../../lib/acpModelControl";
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

/** How long, and how often, the pane looks for its composer to take a held text as it opens: the composer is a child of
 *  the thread, which mounts a moment after this pane (as ConversationPane puts a draft back). */
const HELD_DRAFT_MS = 80;
const HELD_DRAFT_TRIES = 25;

export function AcpConversationPane({
  sessionId,
  call,
  readOnly = false,
  remote = false,
  sessionKey,
  agentName,
  agentId,
  onOpen,
  onRow,
  schedState = null,
  route,
  onSignIn,
  onOpenRemoteUrl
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
  /** The agent's catalog id as the tab knows it, for its logo on a request card. Absent until it is read. */
  agentId?: string | undefined;
  /** A session restarted from this one's record, to open beside it. */
  onOpen?: (row: AcpSessionRow) => void;
  /** This session's row, as its native resume answered it: the tab takes it at once (the profile the resume put on). */
  onRow?: (row: AcpSessionRow) => void;
  /** The session's schedule, when it has a live one (release step 5): the banner a Claude chat wears, in a strip of its own. */
  schedState?: SchedStateEvent | null;
  /** The folder this computer's Host's session was opened through (`call`'s route): its `@` list searches it. A paired
   *  Runtime's chat has none, and no `@` or `/` list. */
  route?: string;
  /** A DeepSeek or Hermes account's sign-in tab, or a plugin's agent's that signs in from one, offered when the chat failed
   *  for a sign-in (the Host's `signInNeeded`). */
  onSignIn?: () => void;
  /** Where a link to the Runtime's own address goes; used only for a session on a paired Runtime (`remote`). */
  onOpenRemoteUrl?: (url: string) => void;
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
  /** A held send that went in later, when the person's view was elsewhere (fix round 1), waits as this chat's draft
   *  (./drafts): it goes into the composer once, at the end of what is written there, and only into a composer that has
   *  the focus already (lib/agentSendHold.ts `takeHeldText`). True once there is nothing left to take. */
  const takeHeldDraft = useCallback((): boolean => {
    const input = paneRef.current?.querySelector("textarea") ?? null;
    return takeHeldText({
      held: draftOf(sessionId),
      input,
      focused: input !== null && document.activeElement === input,
      insert: (text) => document.execCommand("insertText", false, text),
      forget: () => forgetDraft(sessionId)
    });
  }, [sessionId]);
  // The held text waits for the composer: looked for as the pane opens (the composer appears a moment after it, and takes
  // the focus by the thread's own autoFocus), and taken whenever the person next goes into it. A local, writable chat only.
  useEffect(() => {
    if (remote || readOnly) return;
    const pane = paneRef.current;
    if (!pane) return;
    const onFocus = (e: FocusEvent): void => {
      if (e.target instanceof HTMLTextAreaElement) takeHeldDraft();
    };
    pane.addEventListener("focusin", onFocus);
    let tries = 0;
    const timer = setInterval(() => {
      if (takeHeldDraft() || ++tries >= HELD_DRAFT_TRIES) clearInterval(timer);
    }, HELD_DRAFT_MS);
    return () => {
      pane.removeEventListener("focusin", onFocus);
      clearInterval(timer);
    };
  }, [remote, readOnly, takeHeldDraft]);

  // The header shows what the pane below read: one read serves both, so the two never say different states.
  const onFacts = useCallback((r: { status: number; body: unknown }): void => {
    if (r.status === 200) {
      setFacts((held) => sameOrNext(held, r.body as AcpFactsReply));
      setUnreachable(null);
    } else setUnreachable(acpFactsProblem(r, remoteRef.current));
  }, []);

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

  // `askModelChange`: a resume whose model profile changed since the session started puts it to the person first (model
  // profiles design 3.5), and goes again accepting it when they agree. "canceled" when they did not: nothing more is said
  const act = useCallback(
    async (cmd: string, args: Record<string, unknown>, o: { askModelChange?: boolean } = {}): Promise<{ status: number; body: unknown } | "canceled" | null> => {
      setBusy(true);
      try {
        const send = (extra: { acceptModelChange?: true }) => callRef.current(cmd, { id: sessionId, ...args, ...extra });
        const r = o.askModelChange === true ? await sendAcceptingModelChange(send, (d) => confirmModelChange(d, t)) : await send({});
        if (r === "canceled") return "canceled";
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
    [sessionId, word, t]
  );

  const cancel = (): void => void act("sessions-cancel", {});
  const resume = async (): Promise<void> => {
    const r = await act("sessions-resume", {}, { askModelChange: true });
    // A canceled resume failed at nothing: no restart is offered for it
    if (r === null) setResumeFailed(true);
    // What it answered is the session's row: its tab takes it now, not at the next look at the list (Task 12 real run: the
    // status bar named the old profile until then)
    const resumed = r === null || r === "canceled" ? undefined : acpRowsOf([r.body])[0];
    if (resumed?.id === sessionId) onRow?.(resumed);
  };
  const checkpoint = async (): Promise<void> => {
    const ok = await confirmModal({ title: t("acp.session.checkpoint"), body: t("acp.session.checkpointBody"), confirmLabel: t("acp.session.checkpoint") });
    if (!ok) return;
    const r = await act("sessions-resume", { checkpoint: true }, { askModelChange: true });
    if (r === null || r === "canceled") return;
    // The new session, briefed from this one's record: it opens beside this one, which stays as it is
    const [row] = acpRowsOf([r.body]);
    if (row && row.id !== sessionId) onOpen?.(row);
  };
  const end = async (): Promise<void> => {
    const ok = await confirmModal({ title: t("acp.session.end"), body: t("acp.session.endBody"), confirmLabel: t("acp.session.end") });
    if (!ok) return;
    await act("sessions-stop", {});
  };

  // The model button in the composer says it: the head row does not say it twice.
  const headModel = headShowsModel(acp?.configOptions, readOnly);
  const statusClass = lifecycle === "running" || lifecycle === "canceling" ? "is-working" : lifecycle === "awaitingApproval" ? "is-waiting" : "";
  const header = (
    <>
      {name && <span className="remote-session-name">{name}</span>}
      {lifecycle && <span className={`remote-chat-status ${statusClass}`}>{t(lifecycleLabelKey(lifecycle))}</span>}
      {headModel && facts?.model && <span className="remote-chat-model">{facts.model}</span>}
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
  // The agent whose account signs in from a tab of its own, which the sign-in note below names (a plugin's agent's too)
  const signInTab = chatSignInOf(agentId);
  const notices = acp && (
    <>
      {acp.uncertain && <div className="remote-chat-note is-block">{t("acp.session.uncertain")}</div>}
      {acp.trimmed && <div className="remote-chat-note is-block">{t("acp.session.trimmed")}</div>}
      {acp.incomplete && <div className="remote-chat-note is-block">{t("acp.session.incomplete")}</div>}
      {acp.restartOf && <div className="remote-chat-note is-block">{t("acp.session.restartOf", { id: acp.restartOf })}</div>}
      {acp.signInNeeded === true && signInTab !== null && onSignIn !== undefined && (
        <div className="remote-chat-note is-block">
          {tm(signInTab.chat)}{" "}
          <button type="button" className="remote-chat-button" onClick={onSignIn}>
            {tm(signInTab.button)}
          </button>
        </div>
      )}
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
          agentId={agentId}
          completionRoute={remote || readOnly ? undefined : route}
          live={!remote}
          onFacts={onFacts}
          onOpenRemoteUrl={remote ? onOpenRemoteUrl : undefined}
        />
      </div>
    </div>
  );
}
