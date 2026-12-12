// The `@` file list and the `/` command list over a chat pane's composer, one behaviour for both panes: the Claude/Codex
// chat window (ConversationPane) and an agent chat (RemoteConversationPane over ACP) draw the same menu and answer the
// same keys. The composer is assistant-ui's, so this listens to it from the outside: `input` bubbles up to the pane's
// root, and the keys the menu needs are caught on the way down, before the composer's own Enter can send a half-typed
// command as a message. The pane puts `rootHandlers` on its root (React props, or native listeners as ConversationPane
// does: they take what both kinds of event have in common).
import { createElement, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { CompletionMenu, type CompletionRow } from "./CompletionMenu";
import { fileTokenAt } from "../../../../core/files/fileMatch";
import { filterSlashRows, type SlashRow } from "../../../../core/commands/slashFilter";
import { pollFileIndex } from "../../lib/fileIndexPoll";
import { useI18n } from "../../i18n/I18nProvider";

/** How often an `@` ask is repeated while main's first walk of the project is under way. */
const FILE_INDEX_POLL_MS = 400;

export interface ComposerCompletionOptions {
  /** False: no menu, and the handlers do nothing. */
  enabled: boolean;
  /** The commands `/` offers; the caller caches them. Asked when a `/` list opens. */
  slashRows: () => Promise<readonly SlashRow[]>;
  /** The paths `@` offers for what was typed after it, or null for a pane with no `@` list. */
  fileRows: ((query: string) => Promise<{ paths: string[]; indexing: boolean; unavailable?: boolean }>) | null;
  /** An `@` row was taken: its path, as it went on the line. */
  onPickFile?: (relPath: string) => void;
  /** The composer's textarea, for a pick to write into. Absent: the last one that sent an event. */
  getInput?: () => HTMLTextAreaElement | null;
  /** What the menu belongs to (the session): a change starts it over, as a new pane would. */
  scope?: string;
}

/** What both a DOM event and a React synthetic event are. */
interface KeyLike {
  key: string;
  shiftKey: boolean;
  target: EventTarget | null;
  preventDefault(): void;
  stopPropagation(): void;
}

export interface ComposerCompletion {
  /** The list, to draw above the composer; null while there is nothing to show. */
  menu: ReactNode | null;
  rootHandlers: {
    onInput: (e: { target: EventTarget | null }) => void;
    onKeyDownCapture: (e: KeyLike) => void;
  };
  /** Whether a list with rows is open, which is when Enter, Tab and Escape belong to it. */
  isOpen: () => boolean;
}

export function useComposerCompletion(opts: ComposerCompletionOptions): ComposerCompletion {
  const { enabled, scope } = opts;
  const { t } = useI18n();
  const optsRef = useRef(opts);
  optsRef.current = opts;

  // What the composer holds right now, tracked by listening to it rather than asking the runtime.
  const [composerText, setComposerText] = useState("");
  const [composerCaret, setComposerCaret] = useState(0);
  const [active, setActive] = useState(0);
  // Escape closes the menu without closing anything else; it reopens the moment the text changes, which is what a
  // person means by dismissing a suggestion rather than abandoning the command.
  const [dismissed, setDismissed] = useState(false);
  const [slashList, setSlashList] = useState<readonly SlashRow[]>([]);
  const [fileMatches, setFileMatches] = useState<readonly string[]>([]);
  /** The project's first `@` walk is still under way: the menu says so instead of sitting empty. */
  const [fileIndexing, setFileIndexing] = useState(false);
  const [fileUnavailable, setFileUnavailable] = useState(false);
  // Whether the last keystroke left the composer in a state a menu cares about, so ordinary typing stays silent.
  const triggerArmedRef = useRef(false);
  const lastInputRef = useRef<HTMLTextAreaElement | null>(null);

  // A new session starts the menu over.
  useEffect(() => {
    setComposerText("");
    setComposerCaret(0);
    setFileMatches([]);
    setActive(0);
    setDismissed(false);
    triggerArmedRef.current = false;
  }, [scope]);

  const slashWanted = enabled && !dismissed && composerText.startsWith("/");
  useEffect(() => {
    if (!slashWanted) return;
    let stale = false;
    void optsRef.current.slashRows().then(
      (list) => {
        if (!stale) setSlashList(list);
      },
      () => {
        if (!stale) setSlashList([]);
      }
    );
    return () => {
      stale = true;
    };
  }, [slashWanted, scope]);

  const slashMatches = slashWanted ? filterSlashRows(slashList, composerText) : null;
  const slashMode = slashMatches !== null && slashMatches.length > 0;
  const fileToken = !enabled || dismissed || optsRef.current.fileRows === null ? null : fileTokenAt(composerText, composerCaret);
  const fileQuery = fileToken === null ? null : fileToken.query;

  // What `@` is asking for, fetched per keystroke. Cheap after the first one: main walks the project once and keeps the
  // list (main/fileIndex.ts), so this is an in-memory filter and a round trip. While the first walk is under way the
  // answer is what it has found so far and `indexing`; this asks again shortly, so the menu fills in as the walk goes.
  // It stops asking once the walk failed or ran out of time (`unavailable`), and says so (lib/fileIndexPoll.ts).
  useEffect(() => {
    const ask = optsRef.current.fileRows;
    if (fileQuery === null || ask === null) {
      setFileMatches([]);
      setFileIndexing(false);
      setFileUnavailable(false);
      return;
    }
    const stop = pollFileIndex(
      async () => {
        const answer = await ask(fileQuery);
        return { paths: answer.paths, indexing: answer.indexing, ...(answer.unavailable === true ? { unavailable: true } : {}) };
      },
      ({ paths, indexing, unavailable }) => {
        setFileMatches(paths);
        setFileIndexing(indexing);
        setFileUnavailable(unavailable);
      },
      () => setFileIndexing(false),
      { pollMs: FILE_INDEX_POLL_MS }
    );
    return stop;
  }, [scope, fileQuery]);

  const rows: CompletionRow[] = slashMode
    ? slashMatches.map((r) => ({ key: r.name, label: `/${r.name}`, hint: r.description }))
    : fileToken === null
      ? []
      : fileMatches.map((p) => ({ key: p, label: p }));
  const open = rows.length > 0;
  const fileIndexingShown = !slashMode && fileToken !== null && fileIndexing;
  const fileUnavailableShown = !slashMode && fileToken !== null && fileUnavailable;
  const openRef = useRef(open);
  openRef.current = open;
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const slashModeRef = useRef(slashMode);
  slashModeRef.current = slashMode;
  const activeRef = useRef(active);
  activeRef.current = active;

  /** Puts a chosen row on the line, in place of the token that was being typed. Written through `insertText` rather than
   *  by setting `value`: the input belongs to assistant-ui's own store, and only a real edit event reaches it. */
  const takeRow = useCallback((row: CompletionRow): void => {
    const input = optsRef.current.getInput?.() ?? lastInputRef.current;
    if (!input) return;
    input.focus();
    const token = fileTokenAt(input.value, input.selectionStart ?? input.value.length);
    if (slashModeRef.current) {
      // A command is the whole line, so the whole line is what it replaces.
      input.setSelectionRange(0, input.value.length);
      document.execCommand("insertText", false, `${row.label} `);
    } else if (token !== null) {
      // A file reference is one word inside a sentence: only the `@…` being typed is replaced.
      input.setSelectionRange(token.start, input.selectionStart ?? input.value.length);
      document.execCommand("insertText", false, `@${row.label} `);
      optsRef.current.onPickFile?.(row.key);
    }
    setDismissed(true);
  }, []);

  const onInput = useCallback((e: { target: EventTarget | null }): void => {
    if (!optsRef.current.enabled) return;
    const target = e.target;
    if (!(target instanceof HTMLTextAreaElement)) return;
    lastInputRef.current = target;
    // A key that cannot open, close or narrow a menu changes nothing here, so it sets no state and causes no render. That
    // is most of what anyone types, and every render this pane makes while a character is on its way into the composer
    // is a chance to hand the composer back the value it had a moment ago.
    const value = target.value;
    const caret = target.selectionStart ?? value.length;
    const couldTrigger = value.startsWith("/") || fileTokenAt(value, caret) !== null;
    if (!couldTrigger && !triggerArmedRef.current) return;
    triggerArmedRef.current = couldTrigger;
    // Deferred: the listener sits inside React's own root, so a state update made here lands in the middle of the
    // keystroke's dispatch. A microtask puts it after every handler for that event, which is where a bystander belongs.
    queueMicrotask(() => {
      setDismissed(false);
      setComposerText(value);
      setComposerCaret(caret);
      setActive(0);
    });
  }, []);

  const onKeyDownCapture = useCallback(
    (e: KeyLike): void => {
      if (e.target instanceof HTMLTextAreaElement) lastInputRef.current = e.target;
      if (!optsRef.current.enabled || !openRef.current) return;
      const matches = rowsRef.current;
      if (matches.length === 0) return;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        const step = e.key === "ArrowDown" ? 1 : -1;
        setActive((i) => (i + step + matches.length) % matches.length);
        return;
      }
      if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") {
        e.preventDefault();
        e.stopPropagation();
        takeRow(matches[Math.min(activeRef.current, matches.length - 1)]);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setDismissed(true);
        setActive(0);
      }
    },
    [takeRow]
  );

  const menu: ReactNode | null =
    open || fileIndexingShown || fileUnavailableShown
      ? createElement(CompletionMenu, {
          rows,
          active: Math.min(active, Math.max(rows.length - 1, 0)),
          onPick: takeRow,
          onHover: setActive,
          status: fileIndexingShown ? t("conversation.indexingFiles") : fileUnavailableShown ? t("conversation.filesUnavailable") : undefined,
          statusBusy: fileIndexingShown
        })
      : null;

  return { menu, rootHandlers: { onInput, onKeyDownCapture }, isOpen: () => openRef.current };
}
