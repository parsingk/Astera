// A chat session on a paired Runtime (remote runtime design Phase 9b, N13): its conversation and facts are the Host's
// reads there (`sessions-conversation`, `sessions-facts`), a turn is `sessions-send`, a card's answer
// `sessions-answer`. The thread draws with the local pane's pieces, without what reaches this machine's files (D8.2):
// no `@` file search, no `/` commands, no attachments, no drop or paste of files, no opening a sent file. The exception is
// an ACP session on this computer's Host (`completionRoute`): it has the Claude chat's `@` and `/` lists.
//
// An ACP agent session (S5 Task 11) draws with this pane too, on this computer's Host or a Runtime's: AcpConversationPane
// hands it the session's route (`call`), its own header, and whether the session takes a prompt or a stop now. Its
// refusals are then worded by the app from their codes (lib/acpSessions.ts), never with the Host's English sentence.
import { createContext, memo, useCallback, useContext, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { AssistantRuntimeProvider, useExternalStoreRuntime, type AppendMessage } from "@assistant-ui/react";
import { Thread, type ThreadComponents } from "../assistant-ui/elements/thread.aui";
import { SentFileOpenContext, ToolRow, ToolRowGroup } from "./ToolRow";
import { ChatRequestCard } from "./ChatRequestCard";
import { asThreadMessage, composerTextOf, toThreadMessages } from "./ConversationPane";
import { RunningNotice } from "./PendingBanner";
import type { Message } from "../../../../core/i18n";
import { useI18n } from "../../i18n/I18nProvider";
import { reconnectingKey, serverLinkOf, useServerLink } from "../../lib/serverLinks";
import { toast } from "../../lib/toast";
import { confirmModal } from "../../lib/confirm";
import type { ChatAnswer, ChatRequest } from "../../../../core/chat/types";
import type { ConvTurn } from "../../../../core/history/convTypes";
import { dropPending, echoSend, isToolRunning, leavesNoUserTurn, openEchoes, type SentEcho } from "../../../../core/history/pendingSends";
import { callErrorText, createRemoteAnswer, mergeTurns, pollEvery, remoteCall, remoteChatState, sameOrNext, type PollStop, type RemoteFacts, type RemoteSessionRef, readFacts } from "../../lib/remoteSessions";
import { acpRefusalMessage, createAcpAnswer, type AcpCall, type AcpFactsReply } from "../../lib/acpSessions";
import { ModelControl, type ModelControlProps } from "./ModelControl";
import { acpModelControlOf, acpPickOutcome, hasModelButton, headShowsModel, holdAcpOption, nextAcpPick, settledAcpPicks, type AcpConfigOptionFact } from "../../lib/acpModelControl";
import { useComposerCompletion } from "./useComposerCompletion";
import { linksForSend, relativeToRoot } from "./agentCompletion";
import { agentAttachmentOf, attachmentsForSend, composerPathText, type AgentAttachment } from "@/lib/agentAttach";
import type { SlashRow } from "../../../../core/commands/slashFilter";
import { remoteHrefOf } from "@/lib/remotePreview";

const MemoThread = memo(Thread);
/** How often an open remote chat reads its conversation and facts. */
export const REMOTE_CHAT_POLL_MS = 2_000;
/** How often one on this computer's Host is read while it is being answered: its words come in as they are written, and not
 *  in lumps of two seconds. A paired Runtime's keeps the pace above, over its link. */
export const LIVE_CHAT_POLL_MS = 500;
/** How long the copy of a send whose turn the Host never wrote stays, and how often that is looked at (ConversationPane
 *  PENDING_MAX_MS). */
const ECHO_MAX_MS = 60_000;
const ECHO_SWEEP_MS = 5_000;

const errorOf = (r: { status: number; body: unknown }): string =>
  String((r.body as { error?: unknown } | null)?.error ?? `status ${r.status}`);

const BannerContext = createContext<ReactNode>(null);
function BannerSlot(): ReactNode {
  return useContext(BannerContext);
}
const ModelSlotContext = createContext<ModelControlProps | null>(null);
/** An agent chat's model button, in the composer's own slot as the Claude chat draws its (ConversationPane ComposerModelSlot). */
function ModelSlot(): ReactNode {
  const props = useContext(ModelSlotContext);
  return props === null ? null : <ModelControl {...props} />;
}
const RunningContext = createContext<{ show: boolean; tool: boolean }>({ show: false, tool: false });
/** The working mark, without the local pane's stop: a remote chat's turn is not interrupted from here, and an agent chat's
 *  composer keeps its own stop for the whole turn. */
function RunningSlot(): ReactNode {
  const { show, tool } = useContext(RunningContext);
  return show ? <RunningNotice tool={tool} /> : null;
}

export function RemoteConversationPane({
  session,
  readOnly,
  call,
  header,
  canInterrupt = false,
  canSend,
  agentName,
  agentId,
  notices,
  completionRoute,
  live = false,
  onFacts,
  onOpenRemoteUrl,
  onOpenSentFile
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
  /** Its catalog id, for its logo on the card. */
  agentId?: string | undefined;
  /** Lines under the head row, in place of a remote chat's "ended" note: an ACP session's notices. */
  notices?: ReactNode;
  /** The folder of an ACP session on this computer's Host, which the `@` list searches and the files it picks are named
   *  from. Absent (a paired Runtime's chat): no `@` and no `/` list. */
  completionRoute?: string;
  /** The chat is on this computer's Host: read every LIVE_CHAT_POLL_MS while it is being answered. */
  live?: boolean;
  /** Each read's answer about the facts, for a header that shows them: it never says another state than the thread. */
  onFacts?: (reply: { status: number; body: unknown }) => void;
  /** Where a link to the Runtime's own address goes (remote preview design §7.2): its remote preview. Given only for a
   *  session on a paired Runtime; a session of this computer keeps the ordinary path, where the address is its own. */
  onOpenRemoteUrl?: (url: string) => void;
  /** Opens a file the agent sent, by the path its row shows (remote render and outputs design §7.8): the path is the
   *  Runtime's, so the opener asks the Runtime which file of the session's project it names. Given only for a chat a
   *  registered project holds; without it a sent file's row cannot be pressed. */
  onOpenSentFile?: (file: string) => void;
}): ReactNode {
  const { t, tm } = useI18n();
  const { runtimeId, sessionId, key } = session;
  // Whether the server's Astera is off, for the reconnecting note (R3 re-check)
  const serverLink = useServerLink(runtimeId);
  const provider = session.provider ?? null;
  const acp = call !== undefined;
  // Through a ref: a new route each render does not start the polling again.
  const callRef = useRef(call);
  callRef.current = call;
  const run = useCallback(
    (cmd: string, args: Record<string, unknown>) => (callRef.current ? callRef.current(cmd, args) : remoteCall(runtimeId, cmd, args)),
    [runtimeId]
  );
  const [turns, setTurns] = useState<ConvTurn[]>([]);
  const turnsRef = useRef(turns);
  turnsRef.current = turns;
  const [paging, setPaging] = useState<{ from: number; more: boolean } | null>(null);
  const [available, setAvailable] = useState<boolean | null>(null);
  const [facts, setFacts] = useState<RemoteFacts | null>(null);
  const [offline, setOffline] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const pagingRef = useRef(paging);
  pagingRef.current = paging;
  const onFactsRef = useRef(onFacts);
  onFactsRef.current = onFacts;
  // What the person sent shows at once, and so does the mark that it is being answered. The copy of the words goes when
  // their turn is in the conversation. The mark stays by this pane's own word until a read that began after the Host took
  // the send says what the session does: a read already on its way would still say ready, and the mark would blink.
  const [echoes, setEchoes] = useState<readonly SentEcho[]>([]);
  const [sending, setSending] = useState(false);
  const sendsRef = useRef({ asked: 0, taken: 0 });
  const pollRef = useRef<PollStop | null>(null);
  const paceRef = useRef(REMOTE_CHAT_POLL_MS);
  paceRef.current = live && (sending || facts?.status === "working") ? LIVE_CHAT_POLL_MS : REMOTE_CHAT_POLL_MS;
  useEffect(() => {
    if (echoes.length === 0) return;
    const settle = (): void =>
      setEchoes((held) => {
        const open = openEchoes(held, turns, Date.now(), ECHO_MAX_MS);
        return open.length === held.length ? held : open;
      });
    settle();
    const timer = setInterval(settle, ECHO_SWEEP_MS);
    return () => clearInterval(timer);
  }, [echoes, turns]);

  // One read of each at a time; a slow Runtime is not asked again until it answered.
  useEffect(() => {
    let stopped = false;
    const tick = async (): Promise<void> => {
      const taken = sendsRef.current.taken;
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
      if (taken === sendsRef.current.asked) setSending(false);
      onFactsRef.current?.(f);
    };
    // A read that throws does not stop the polling (pollEvery), and nothing is read while the window is hidden: the tab
    // watch is what notifies then (final review M7). Nor while this computer is disconnected from the Runtime (remote
    // status design §7.8): it is asked nothing until the person reconnects.
    const stop = pollEvery(tick, () => paceRef.current, { paused: () => document.hidden || serverLinkOf(runtimeId).disconnected });
    pollRef.current = stop;
    return () => {
      stopped = true;
      stop();
    };
  }, [runtimeId, sessionId, run]);
  // Reconnected: read now rather than at the poll's next turn
  const wasDisconnected = useRef(serverLink.disconnected);
  useEffect(() => {
    if (wasDisconnected.current && !serverLink.disconnected) pollRef.current?.now();
    wasDisconnected.current = serverLink.disconnected;
  }, [serverLink.disconnected]);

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

  // The agent's model, thought level and mode: its own options, from the facts. A pick is held until the session is ready
  // (the Host refuses one while a turn runs or a card is open) and goes out then, one at a time; the control shows it
  // meanwhile. A read-only pairing changes nothing, so it has no button.
  const acpFacts = (facts as AcpFactsReply | null)?.acp;
  const options = acpFacts?.configOptions;
  const lifecycle = acpFacts?.lifecycle ?? null;
  const [held, setHeld] = useState<Map<string, string>>(() => new Map());
  const optionsRef = useRef<readonly AcpConfigOptionFact[]>([]);
  optionsRef.current = options ?? [];
  const lifecycleRef = useRef(lifecycle);
  lifecycleRef.current = lifecycle;
  const sentRef = useRef(new Map<string, string>());
  const sendingRef = useRef(false);
  const [sendRev, setSendRev] = useState(0);
  const retryRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (retryRef.current !== null) clearTimeout(retryRef.current);
    },
    []
  );
  useEffect(() => {
    setHeld(new Map());
    sentRef.current = new Map();
  }, [sessionId]);
  useEffect(() => {
    if (!acp) return;
    setHeld((h) => settledAcpPicks(h, options ?? [], lifecycle));
  }, [acp, options, lifecycle]);
  useEffect(() => {
    for (const [config, value] of sentRef.current) if (held.get(config) !== value) sentRef.current.delete(config);
  }, [held]);
  useEffect(() => {
    if (!acp || sendingRef.current) return;
    const pick = nextAcpPick(held, sentRef.current, lifecycle, options ?? []);
    if (pick === null) return;
    sendingRef.current = true;
    void (async () => {
      const r = await run("sessions-option", { id: sessionId, config: pick.config, value: pick.value }).catch((err: unknown) => {
        toast.error(callErrorText(err));
        return null;
      });
      sendingRef.current = false;
      const outcome = r === null ? "refused" : acpPickOutcome(r, pick);
      if (outcome === "sent") {
        sentRef.current.set(pick.config, pick.value);
        setSendRev((n) => n + 1);
        return;
      }
      // The agent confirmed another value than the pick: the pick is let go, and what the facts show is right
      // BUSY: still held, tried again when the facts next say ready
      // It is tried again at the pane's poll interval: the facts may come back unchanged (a turn shorter than the poll), and
      // then nothing else would wake this effect. Nothing was recorded as sent, and one send runs at a time, so a retry
      // that finds the pick settled or sent sends nothing.
      if (outcome === "keep") {
        retryRef.current = setTimeout(() => setSendRev((n) => n + 1), REMOTE_CHAT_POLL_MS);
        return;
      }
      if (outcome === "refused" && r !== null) toast.error(refused(r));
      setHeld((h) => (h.get(pick.config) === pick.value ? new Map([...h].filter(([c]) => c !== pick.config)) : h));
    })();
  }, [acp, held, lifecycle, options, run, sessionId, refused, sendRev]);
  const modelControl = useMemo(
    () => (acp && !readOnly ? acpModelControlOf(options ?? [], held, (model, effort) => t("conversation.model.line", { model, effort })) : null),
    [acp, readOnly, options, held, t]
  );
  const modelSlot = useMemo<ModelControlProps | null>(() => {
    if (modelControl === null) return null;
    const pick = (id: string | null) => (value: string) => {
      // A pick of the value already current is no pick: it is dropped at once, with any earlier one of that option
      if (id !== null) setHeld((h) => settledAcpPicks(holdAcpOption(h, id, value), optionsRef.current, lifecycleRef.current));
    };
    return {
      line: modelControl.line,
      cli: "acp",
      choices: modelControl.models,
      onPickModel: pick(modelControl.modelId),
      effortChoices: modelControl.efforts,
      onPickEffort: pick(modelControl.effortId),
      ...(hasModelButton(modelControl) ? {} : { hideModel: true }),
      permissionMode: modelControl.currentMode ?? "",
      permissionModes: modelControl.modes,
      // Drawn only for an agent that offers a mode
      ...(modelControl.modeId !== null ? { onPickPermissionMode: pick(modelControl.modeId), modeLit: modelControl.modeLit } : {})
    };
  }, [modelControl]);
  const headModel = headShowsModel(options, readOnly);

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
      // A refused index gives the list no rows, not the previous query's
      const answer = await window.api.files.quickOpen(root, query).catch(() => ({ paths: [], indexing: false, unavailable: true }));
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
  // The files dropped, pasted or picked with "+": remembered by the path text that went into the composer, and sent with
  // the `@` picks only while that text is still there.
  const attached = useRef(new Map<string, AgentAttachment>());
  useEffect(() => {
    picked.current = new Map();
    attached.current = new Map();
  }, [sessionId]);
  const addFile = useCallback(
    async (file: File): Promise<void> => {
      const input = rootRef.current?.querySelector("textarea");
      if (!input || input.disabled) return;
      const onDisk = window.api.files.pathForFile(file);
      let saved: string | null = null;
      if (onDisk === "") {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(file);
        });
        saved = await window.api.conversation.attach(sessionId, file.name, file.type, dataUrl.slice(dataUrl.indexOf(",") + 1));
      }
      const canImage = (factsRef.current as AcpFactsReply | null)?.acp?.prompt?.image === true;
      const a = agentAttachmentOf({ path: onDisk === "" ? null : onDisk, size: file.size, type: file.type }, saved, canImage);
      const text = composerPathText(a.path);
      input.focus();
      if (document.activeElement === input && document.execCommand("insertText", false, text)) attached.current.set(text.trimEnd(), a);
    },
    [sessionId]
  );
  /** Files out of a drop, a paste or the "+": a path in the composer, as the Claude chat does. One that cannot be saved is skipped. */
  const onFiles = useCallback(
    (files: readonly File[]): void => {
      if (files.length === 0) return;
      void (async () => {
        for (const file of files) {
          try {
            await addFile(file);
          } catch {
            // skipped; the rest still go in
          }
        }
      })();
    },
    [addFile]
  );

  const onNew = useCallback(
    async (message: AppendMessage) => {
      const text = composerTextOf(message.content);
      if (text.trim() === "") return;
      // The files picked from `@` whose `@path` is still in the text go as links; a path only typed is text alone.
      const links = attachmentsForSend(text, attached.current, linksForSend(text, picked.current));
      const echoId = crypto.randomUUID();
      const nth = ++sendsRef.current.asked;
      setEchoes((held) => echoSend(held, turnsRef.current, text, echoId, Date.now()));
      setSending(true);
      const r = await run("sessions-send", { id: sessionId, text, ...(links.length > 0 ? { attachments: links } : {}) }).catch((err: unknown) => {
        toast.error(callErrorText(err));
        return null;
      });
      // The read that follows says where the session stands, and takes the mark down if it is not working
      sendsRef.current.taken = Math.max(sendsRef.current.taken, nth);
      pollRef.current?.now();
      // Not sent, or run without a turn of its own (a Codex built-in): nothing would settle its copy
      if (r?.status !== 200 || leavesNoUserTurn(provider, text)) setEchoes((held) => dropPending(held, echoId));
      if (r?.status !== 200 && nth === sendsRef.current.asked) setSending(false);
      // A send that threw or was refused keeps the picks
      if (r === null) return;
      if (r.status !== 200) return void toast.error(refused(r));
      // Kept until the Host took the send, so a refused one keeps them
      picked.current = new Map();
      attached.current = new Map();
    },
    [run, sessionId, provider, refused]
  );

  const answer = useMemo(() => {
    const word = (m: Message): string => tm(m) ?? "";
    const send = acp ? createAcpAnswer(run, sessionId, word) : createRemoteAnswer(remoteCall, runtimeId, sessionId, word);
    // The card goes, and the mark comes back, with the read that follows the answer
    return async (requestId: string, a: ChatAnswer): Promise<void> => {
      await send(requestId, a);
      pollRef.current?.now();
    };
  }, [acp, run, runtimeId, sessionId, tm]);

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
  const running = acp && (sending || (canInterrupt && status === "working"));
  const request = view.request as ChatRequest | null;
  const messages = useMemo(
    () => [
      ...toThreadMessages(turns),
      ...openEchoes(echoes, turns, Date.now(), ECHO_MAX_MS).map((e) => ({ id: e.id, role: "user" as const, content: [{ type: "text" as const, text: e.text }] }))
    ],
    [turns, echoes]
  );
  const toolRunning = isToolRunning(turns);
  const mark = useMemo(() => ({ show: sending || status === "working", tool: toolRunning }), [sending, status, toolRunning]);
  const banner = request ? (
    view.card === "note" ? (
      <div className="remote-chat-note">{t("remote.session.readOnlyAnswer")}</div>
    ) : (
      <ChatRequestCard sessionId={key} request={request} provider={session.provider ?? "claude"} answer={answer} agentName={agentName} agentId={agentId} agentSession={acp} />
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
    () => ({ Welcome, ToolFallback: ToolRow, ToolGroup: ToolRowGroup, Banner: BannerSlot, Running: RunningSlot, ComposerExtras: ModelSlot }),
    [Welcome]
  );
  const runtime = useExternalStoreRuntime({
    messages,
    convertMessage: asThreadMessage,
    // Shut for a read-only pairing, an ended chat, and while a card waits for its answer; an ACP session's also while it
    // takes no prompt, apart from a running turn's stop.
    isDisabled: view.composerDisabled || (canSend === false && !running),
    isRunning: running,
    ...(canInterrupt || running ? { onCancel: interrupt } : {}),
    onNew
  });

  // A link to the Runtime's own address, by a click or a middle click: taken here, in the capture phase, before the
  // anchor or the window can open this computer's port of that number. Every other link is left alone.
  const onRemoteAnchor = (e: ReactMouseEvent): void => {
    if (!onOpenRemoteUrl) return;
    if (e.type === "auxclick" && e.button !== 1) return;
    const anchor = (e.target as Element | null)?.closest?.("a[href]");
    const url = remoteHrefOf(anchor?.getAttribute("href"));
    if (url === null) return;
    e.preventDefault();
    e.stopPropagation();
    onOpenRemoteUrl(url);
  };

  return (
    // A sent file's row opens only through an opener that resolves its path on the Runtime: the path is the Runtime's
    // (D8.2), and with no opener the row cannot be pressed.
    <SentFileOpenContext.Provider value={onOpenSentFile ?? null}>
      <div
        ref={rootRef}
        data-slot="remote-conversation-pane"
        onClickCapture={onRemoteAnchor}
        onAuxClickCapture={onRemoteAnchor}
        className="relative flex h-full min-h-0 flex-col"
        onDragOver={
          completionRoute === undefined
            ? undefined
            : (e) => {
                if (e.dataTransfer.types.includes("Files")) e.preventDefault();
              }
        }
        onDrop={
          completionRoute === undefined
            ? undefined
            : (e) => {
                const files = Array.from(e.dataTransfer.files);
                if (files.length === 0) return;
                e.preventDefault();
                onFiles(files);
              }
        }
        onPaste={
          completionRoute === undefined
            ? undefined
            : (e) => {
                const files = Array.from(e.clipboardData.files);
                if (files.length === 0) return; // ordinary text goes through untouched
                e.preventDefault();
                onFiles(files);
              }
        }
        onInput={completion.rootHandlers.onInput}
        onKeyDownCapture={completion.rootHandlers.onKeyDownCapture}
      >
        <div className={acp ? "remote-chat-head acp-chat-head" : "remote-chat-head"}>
          {header ?? (
            <>
              <span className={`remote-chat-status is-${status}`}>{t(`remote.session.status.${status}` as never)}</span>
              {headModel && facts?.model && <span className="remote-chat-model">{facts.model}</span>}
              {(offline || serverLink.disconnected) && <span className="remote-chat-note">{t(reconnectingKey(serverLink))}</span>}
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
            <RunningContext.Provider value={mark}>
              <ModelSlotContext.Provider value={modelSlot}>
                <AssistantRuntimeProvider runtime={runtime}>
                  <MemoThread components={components} composerPlaceholder={t(acp ? "conversation.composer.placeholder" : "remote.session.composer")} onAttachFiles={completionRoute === undefined ? undefined : onFiles} attachDisabled={view.composerDisabled || (canSend === false && !running)} />
                </AssistantRuntimeProvider>
              </ModelSlotContext.Provider>
            </RunningContext.Provider>
          </BannerContext.Provider>
        </div>
      </div>
    </SentFileOpenContext.Provider>
  );
}
