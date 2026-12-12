// A chat session on a paired Runtime (remote runtime design Phase 9b, N13): its conversation and facts are the Host's
// reads there (`sessions-conversation`, `sessions-facts`), a turn is `sessions-send`, a card's answer
// `sessions-answer`. The thread draws with the local pane's pieces, without what reaches this machine's files (D8.2):
// no `@` file search, no `/` commands, no attachments, no drop or paste of files, no opening a sent file. The exception is
// an ACP session on this computer's Host (`completionRoute`): it has the Claude chat's `@` and `/` lists.
//
// An ACP agent session (S5 Task 11) draws with this pane too, on this computer's Host or a Runtime's: AcpConversationPane
// hands it the session's route (`call`), its own header, and whether the session takes a prompt or a stop now. Its
// refusals are then worded by the app from their codes (lib/acpSessions.ts), never with the Host's English sentence.
import { createContext, memo, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AssistantRuntimeProvider, useExternalStoreRuntime, type AppendMessage } from "@assistant-ui/react";
import { Thread, type ThreadComponents } from "../assistant-ui/elements/thread.aui";
import { SentFileOpenContext, ToolRow, ToolRowGroup } from "./ToolRow";
import { ChatRequestCard } from "./ChatRequestCard";
import { asThreadMessage, composerTextOf, toThreadMessages } from "./ConversationPane";
import { useI18n } from "../../i18n/I18nProvider";
import { toast } from "../../lib/toast";
import { confirmModal } from "../../lib/confirm";
import type { ChatRequest } from "../../../../core/chat/types";
import type { ConvTurn } from "../../../../core/history/convTypes";
import { callErrorText, createRemoteAnswer, mergeTurns, pollEvery, remoteCall, remoteChatState, sameOrNext, type RemoteFacts, type RemoteSessionRef, readFacts } from "../../lib/remoteSessions";
import { acpRefusalMessage, createAcpAnswer, type AcpCall, type AcpFactsReply } from "../../lib/acpSessions";
import { useComposerCompletion } from "./useComposerCompletion";
import { linksForSend, relativeToRoot } from "./agentCompletion";
import type { SlashRow } from "../../../../core/commands/slashFilter";

const MemoThread = memo(Thread);
/** How often an open remote chat reads its conversation and facts. */
export const REMOTE_CHAT_POLL_MS = 2_000;

const errorOf = (r: { status: number; body: unknown }): string =>
  String((r.body as { error?: unknown } | null)?.error ?? `status ${r.status}`);

const BannerContext = createContext<ReactNode>(null);
function BannerSlot(): ReactNode {
  return useContext(BannerContext);
}
const RunningContext = createContext<boolean>(false);
/** The working mark, without the local pane's stop: a remote chat's turn is not interrupted from here. */
function RunningSlot(): ReactNode {
  const { t } = useI18n();
  return useContext(RunningContext) ? (
    <div role="status" className="text-muted-foreground py-0.5 text-sm">
      {t("conversation.running.working")}
    </div>
  ) : null;
}

export function RemoteConversationPane({
  session,
  readOnly,
  call,
  header,
  canInterrupt = false,
  canSend,
  agentName,
  notices,
  completionRoute
}: {
  session: RemoteSessionRef;
  readOnly: boolean;
  /** An ACP agent session's route (lib/acpSessions.ts): every read and change goes through it instead of the Runtime's
   *  `remoteCall`, and a refusal is worded from its code. */
  call?: AcpCall;
  /** The head row's own content, in place of a remote chat's status, model, notes and End on the Runtime: an ACP
   *  session's header says its lifecycle and holds its actions. */
  header?: ReactNode;
  /** While a turn works, the composer's send is the stop of that turn (`sessions-cancel`). */
  canInterrupt?: boolean;
  /** Whether the session takes a prompt now (an ACP session only while ready); absent, the remote chat's rule alone. */
  canSend?: boolean;
  /** The agent the card names (an ACP session's). */
  agentName?: string;
  /** Lines under the head row, in place of a remote chat's "ended" note: an ACP session's notices. */
  notices?: ReactNode;
  /** The folder of an ACP session on this computer's Host, which the `@` list searches and the files it picks are named
   *  from. Absent (a paired Runtime's chat): no `@` and no `/` list. */
  completionRoute?: string;
}): ReactNode {
  const { t, tm } = useI18n();
  const { runtimeId, sessionId, key } = session;
  const acp = call !== undefined;
  // Through a ref: a new route each render does not start the polling again.
  const callRef = useRef(call);
  callRef.current = call;
  const run = useCallback(
    (cmd: string, args: Record<string, unknown>) => (callRef.current ? callRef.current(cmd, args) : remoteCall(runtimeId, cmd, args)),
    [runtimeId]
  );
  const [turns, setTurns] = useState<ConvTurn[]>([]);
  const [paging, setPaging] = useState<{ from: number; more: boolean } | null>(null);
  const [available, setAvailable] = useState<boolean | null>(null);
  const [facts, setFacts] = useState<RemoteFacts | null>(null);
  const [offline, setOffline] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const pagingRef = useRef(paging);
  pagingRef.current = paging;

  // One read of each at a time; a slow Runtime is not asked again until it answered.
  useEffect(() => {
    let stopped = false;
    const tick = async (): Promise<void> => {
      const [conv, f] = await Promise.all([
        run("sessions-conversation", { id: sessionId }),
        // Shared with the tab watch (review M5): one read of the facts serves both. An ACP route shares its own.
        callRef.current ? callRef.current("sessions-facts", { id: sessionId }) : readFacts(runtimeId, sessionId)
      ]);
      if (stopped) return;
      setOffline(conv.status >= 500 || f.status >= 500);
      if (conv.status === 200) {
        const b = conv.body as { turns: ConvTurn[]; from: number; more: boolean; available?: boolean };
        setAvailable(b.available !== false);
        setTurns((held) => mergeTurns(held, b.turns, "newer"));
        // The first page says where the earlier ones start; later reads only add at the end.
        if (pagingRef.current === null) setPaging({ from: b.from, more: b.more });
      }
      if (f.status === 200) setFacts((held) => sameOrNext(held, f.body as RemoteFacts));
    };
    // A read that throws does not stop the polling (pollEvery), and nothing is read while the window is hidden: the tab
    // watch is what notifies then (final review M7).
    const stop = pollEvery(tick, REMOTE_CHAT_POLL_MS, { paused: () => document.hidden });
    return () => {
      stopped = true;
      stop();
    };
  }, [runtimeId, sessionId, run]);

  // What a refusal says: an ACP session's in the app's words, from its code and the lifecycle it is in; a remote chat's
  // as the Runtime said it.
  const factsRef = useRef(facts);
  factsRef.current = facts;
  const agentRef = useRef(agentName);
  agentRef.current = agentName;
  const refused = useCallback(
    (r: { status: number; body: unknown }): string =>
      callRef.current
        ? (tm(acpRefusalMessage(r, { agent: agentRef.current, lifecycle: (factsRef.current as AcpFactsReply | null)?.acp?.lifecycle ?? null })) ?? "")
        : t("remote.session.failed", { message: errorOf(r) }),
    [t, tm]
  );

  const loadEarlier = useCallback(async () => {
    const p = pagingRef.current;
    if (!p?.more || loadingMore) return;
    setLoadingMore(true);
    // A call that failed before any Host answered is said in its own words
    const r = await run("sessions-conversation", { id: sessionId, before: p.from }).catch((err: unknown) => {
      toast.error(callErrorText(err));
      return null;
    });
    setLoadingMore(false);
    if (r === null) return;
    if (r.status !== 200) return void toast.error(refused(r));
    const b = r.body as { turns: ConvTurn[]; from: number; more: boolean };
    setTurns((held) => mergeTurns(held, b.turns, "older"));
    setPaging({ from: b.from, more: b.more });
  }, [run, sessionId, loadingMore, refused]);

  // The agent's own commands, read from the Host and kept until the agent sends a new list (`commandsRev` of the facts: it
  // rises with each list and never goes back). A failed read is not kept.
  const commandsHeld = useRef<{ id: string; rev: number; rows: SlashRow[] } | null>(null);
  const slashRows = useCallback(async (): Promise<readonly SlashRow[]> => {
    const rev = (factsRef.current as AcpFactsReply | null)?.acp?.commandsRev ?? 0;
    const held = commandsHeld.current;
    if (held !== null && held.id === sessionId && held.rev === rev) return held.rows;
    const r = await run("sessions-commands", { id: sessionId });
    if (r.status !== 200) return [];
    const list = (r.body as { commands?: { name: string; description: string }[] } | null)?.commands ?? [];
    const rows = list.map(({ name, description }) => ({ name, description }));
    commandsHeld.current = { id: sessionId, rev, rows };
    return rows;
  }, [run, sessionId]);
  // `@` lists the session folder's files (Quick Open's walk, which names them absolute); the row shows the path from the
  // folder, and a pick is remembered as the absolute one, to go with the send as a link.
  const relToAbs = useRef(new Map<string, string>());
  const picked = useRef(new Map<string, string>());
  const fileRows = useCallback(
    async (query: string) => {
      const root = completionRoute ?? "";
      const answer = await window.api.files.quickOpen(root, query);
      const paths = answer.paths.flatMap((abs) => {
        const rel = relativeToRoot(root, abs);
        if (rel === null) return [];
        relToAbs.current.set(rel, abs);
        return [rel];
      });
      return { paths, indexing: answer.indexing, unavailable: answer.unavailable === true };
    },
    [completionRoute]
  );
  const onPickFile = useCallback((rel: string) => {
    const abs = relToAbs.current.get(rel);
    if (abs !== undefined) picked.current.set(rel, abs);
  }, []);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const completion = useComposerCompletion({
    enabled: completionRoute !== undefined,
    slashRows,
    fileRows: completionRoute === undefined ? null : fileRows,
    onPickFile,
    getInput: () => rootRef.current?.querySelector("textarea") ?? null,
    scope: sessionId
  });
  useEffect(() => {
    picked.current = new Map();
  }, [sessionId]);

  const onNew = useCallback(
    async (message: AppendMessage) => {
      const text = composerTextOf(message.content);
      if (text.trim() === "") return;
      // The files picked from `@` whose `@path` is still in the text go as links; a path only typed is text alone.
      const links = linksForSend(text, picked.current);
      picked.current = new Map();
      const r = await run("sessions-send", { id: sessionId, text, ...(links.length > 0 ? { attachments: links } : {}) }).catch((err: unknown) => {
        toast.error(callErrorText(err));
        return null;
      });
      if (r !== null && r.status !== 200) toast.error(refused(r));
    },
    [run, sessionId, refused]
  );

  const answer = useMemo(
    () => (acp ? createAcpAnswer(run, sessionId, (m) => tm(m) ?? "") : createRemoteAnswer(remoteCall, runtimeId, sessionId)),
    [acp, run, runtimeId, sessionId, tm]
  );

  /** The running turn's stop, from the composer (an ACP session's `sessions-cancel`). */
  const interrupt = useCallback(async () => {
    const r = await run("sessions-cancel", { id: sessionId }).catch((err: unknown) => {
      toast.error(callErrorText(err));
      return null;
    });
    if (r !== null && r.status !== 200) toast.error(refused(r));
  }, [run, sessionId, refused]);

  const stop = useCallback(async () => {
    const ok = await confirmModal({ title: t("remote.session.stopTitle"), body: t("remote.session.stopBody"), confirmLabel: t("remote.session.stop") });
    if (!ok) return;
    const r = await remoteCall(runtimeId, "sessions-stop", { id: sessionId });
    if (r.status !== 200) toast.error(t("remote.session.failed", { message: errorOf(r) }));
  }, [runtimeId, sessionId, t]);

  const view = remoteChatState({ facts, sessionAlive: session.alive, readOnly });
  const { alive, status } = view;
  // A turn that works can be stopped from the composer, which stays open for its stop button meanwhile: a send there
  // waits for the turn's end, as the thread does not send while it runs.
  const running = canInterrupt && status === "working";
  const request = view.request as ChatRequest | null;
  const messages = useMemo(() => toThreadMessages(turns), [turns]);
  const banner = request ? (
    view.card === "note" ? (
      <div className="remote-chat-note">{t("remote.session.readOnlyAnswer")}</div>
    ) : (
      <ChatRequestCard sessionId={key} request={request} provider={session.provider ?? "claude"} answer={answer} agentName={agentName} />
    )
  ) : (
    completion.menu
  );

  const Welcome = useCallback(
    (): ReactNode => (
      <div className="text-muted-foreground mb-12 px-4 text-center text-sm">
        {t(available === false ? "remote.session.notReadable" : "conversation.empty")}
      </div>
    ),
    [t, available]
  );
  const components = useMemo<ThreadComponents>(
    () => ({ Welcome, ToolFallback: ToolRow, ToolGroup: ToolRowGroup, Banner: BannerSlot, Running: RunningSlot }),
    [Welcome]
  );
  const runtime = useExternalStoreRuntime({
    messages,
    convertMessage: asThreadMessage,
    // Shut for a read-only pairing, an ended chat, and while a card waits for its answer; an ACP session's also while it
    // takes no prompt, apart from a running turn's stop.
    isDisabled: view.composerDisabled || (canSend === false && !running),
    isRunning: running,
    ...(canInterrupt ? { onCancel: interrupt } : {}),
    onNew
  });

  return (
    // No file opening from a sent file's row: its path is the Runtime's (D8.2).
    <SentFileOpenContext.Provider value={null}>
      <div
        ref={rootRef}
        data-slot="remote-conversation-pane"
        className="relative flex h-full min-h-0 flex-col"
        onInput={completion.rootHandlers.onInput}
        onKeyDownCapture={completion.rootHandlers.onKeyDownCapture}
      >
        <div className="remote-chat-head">
          {header ?? (
            <>
              <span className={`remote-chat-status is-${status}`}>{t(`remote.session.status.${status}` as never)}</span>
              {facts?.model && <span className="remote-chat-model">{facts.model}</span>}
              {offline && <span className="remote-chat-note">{t("remote.session.reconnecting")}</span>}
              {readOnly && <span className="remote-chat-note">{t("remote.session.readOnly")}</span>}
              <span className="remote-chat-spacer" />
            </>
          )}
          {paging?.more && (
            <button type="button" className="remote-chat-button" disabled={loadingMore} onClick={() => void loadEarlier()}>
              {t("remote.session.earlier")}
            </button>
          )}
          {header === undefined && view.canStop && (
            <button type="button" className="remote-chat-button is-danger" onClick={() => void stop()}>
              {t("remote.session.stop")}
            </button>
          )}
        </div>
        {header === undefined && !alive && <div className="remote-chat-note is-block">{t("remote.session.chatEnded")}</div>}
        {notices}
        <div className="min-h-0 flex-1">
          <BannerContext.Provider value={banner}>
            <RunningContext.Provider value={status === "working"}>
              <AssistantRuntimeProvider runtime={runtime}>
                <MemoThread components={components} composerPlaceholder={t(acp ? "conversation.composer.placeholder" : "remote.session.composer")} />
              </AssistantRuntimeProvider>
            </RunningContext.Provider>
          </BannerContext.Provider>
        </div>
      </div>
    </SentFileOpenContext.Provider>
  );
}
