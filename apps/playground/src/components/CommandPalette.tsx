import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { useVoice } from "@lyra/voice/react";
import {
  buildRequest,
  groupCommands,
  highlightRanges,
  pushRecent,
  readRecents,
  searchCommands,
  toPaletteCommand,
  writeRecents,
  type PaletteCommand,
  type PaletteMatch,
} from "../lib/commandPalette";

type Row =
  | { kind: "group"; group: string; count: number }
  | { kind: "option"; match: PaletteMatch; index: number };

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

function SearchGlyph() {
  return (
    <svg className="palette__glyph" viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16.2 16.2 4 4" />
    </svg>
  );
}

function Highlighted({ text, query }: { text: string; query: string }) {
  const ranges = highlightRanges(text, query);
  if (!ranges.length) return <>{text}</>;
  const parts = [];
  let cursor = 0;
  ranges.forEach((range, index) => {
    if (range.start > cursor) parts.push(text.slice(cursor, range.start));
    parts.push(<mark key={index}>{text.slice(range.start, range.end)}</mark>);
    cursor = range.end;
  });
  if (cursor < text.length) parts.push(text.slice(cursor));
  return <>{parts}</>;
}

/**
 * One searchable surface for every phrase the voice registry knows. The rows
 * dispatch through the real command router, so what the palette runs is exactly
 * what saying the example would do.
 */
export function CommandPalette({
  open,
  onOpen,
  onClose,
  onBuild,
}: {
  open: boolean;
  onOpen(): void;
  onClose(): void;
  /** Start a build for a typed request, without a spoken command turn. */
  onBuild(request: string): void;
}) {
  const { commands, dispatch, voice } = useVoice();
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState("All");
  const [active, setActive] = useState(0);
  const [recents, setRecents] = useState<string[]>(() => readRecents(storage()));
  // A row can go stale while the palette is open (a kept block gets deleted).
  // Re-checking at click time and marking it keeps the open palette honest.
  const [staleIds, setStaleIds] = useState<string[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const restoreRef = useRef<HTMLElement | null>(null);
  const restoreOnCloseRef = useRef(true);
  const listId = useId();

  const palette = useMemo(() => commands.map(toPaletteCommand), [commands]);
  const groups = useMemo(() => groupCommands(palette), [palette]);
  const results = useMemo(() => searchCommands(palette, query, group), [palette, query, group]);
  // Ask the live router, not a hand-maintained list: a command is runnable only
  // when its own example resolves back to it under the current `when` gate.
  // Otherwise clicking it would fall through to dictation and type the sentence
  // into the file.
  const availability = useMemo(() => {
    const next = new Map<string, boolean>();
    if (!open) return next;
    for (const command of palette) {
      const match = command.runnable ? voice.match(command.example) : null;
      next.set(command.id, Boolean(match && match.id === command.id));
    }
    return next;
  }, [open, palette, voice]);
  const isAvailable = useCallback(
    (command: PaletteCommand) =>
      availability.get(command.id) === true && !staleIds.includes(command.id),
    [availability, staleIds],
  );
  const runnable = useMemo(
    () => palette.filter((command) => isAvailable(command)).length,
    [isAvailable, palette],
  );
  const trimmed = query.trim();
  const exactCommand = useMemo(
    () =>
      palette.some(
        (command) =>
          command.label.toLowerCase() === trimmed.toLowerCase() ||
          command.example.toLowerCase() === trimmed.toLowerCase(),
      ),
    [palette, trimmed],
  );
  const recentCommands = useMemo(
    () =>
      recents
        .map((id) => palette.find((command) => command.id === id))
        .filter((command): command is PaletteCommand => Boolean(command)),
    [palette, recents],
  );

  const rows = useMemo<Row[]>(() => {
    const searching = Boolean(query.trim());
    if (searching) {
      return results.map((match, index) => ({ kind: "option", match, index }));
    }
    const counts = new Map<string, number>();
    for (const match of results) {
      counts.set(match.command.group, (counts.get(match.command.group) ?? 0) + 1);
    }
    const output: Row[] = [];
    let current = "";
    let index = 0;
    for (const match of results) {
      if (match.command.group !== current) {
        current = match.command.group;
        output.push({ kind: "group", group: current, count: counts.get(current) ?? 0 });
      }
      output.push({ kind: "option", match, index });
      index += 1;
    }
    return output;
  }, [query, results]);

  useEffect(() => {
    if (!open) return;
    restoreRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    restoreOnCloseRef.current = true;
    setQuery("");
    setGroup("All");
    setActive(0);
    setStaleIds([]);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => {
      cancelAnimationFrame(frame);
      document.body.style.overflow = previousOverflow;
      // An editor command has already focused the editor; restoring the
      // trigger would steal that focus back. Other closes return the caret
      // to wherever the palette was opened from.
      if (restoreOnCloseRef.current) restoreRef.current?.focus?.();
    };
  }, [open]);

  useEffect(() => {
    setActive(0);
  }, [query, group]);

  useEffect(() => {
    setActive((current) => Math.min(current, Math.max(results.length - 1, 0)));
  }, [results.length]);

  useEffect(() => {
    if (!open) return;
    listRef.current
      ?.querySelector<HTMLElement>('[data-active="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [active, open, results]);

  // Ctrl/⌘K and Escape are captured before the app's global Esc handler, so
  // closing the palette never also cancels a build or a spoken turn.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        event.key.toLowerCase() === "k"
      ) {
        event.preventDefault();
        event.stopPropagation();
        if (open) onClose();
        else onOpen();
        return;
      }
      if (open && event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }
      // The app's run shortcut must not fire behind the modal. Swallowing it at
      // capture also keeps Ctrl+Enter from running the active palette row.
      if (open && (event.metaKey || event.ctrlKey) && event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, onClose, onOpen]);

  const runCommand = useCallback(
    (command: PaletteCommand) => {
      if (!isAvailable(command)) return;
      // Availability was a render-time snapshot. Confirm at the moment of the
      // click, then dispatch command-only so a race can never become dictation.
      const match = voice.match(command.example);
      if (!match || match.id !== command.id) {
        setStaleIds((ids) => (ids.includes(command.id) ? ids : [...ids, command.id]));
        return;
      }
      const next = pushRecent(recents, command.id);
      setRecents(next);
      writeRecents(storage(), next);
      restoreOnCloseRef.current = !command.id.startsWith("editor.");
      onClose();
      void dispatch(command.example, { commandsOnly: true }).catch(() => undefined);
    },
    [dispatch, isAvailable, onClose, recents, voice],
  );

  const buildQuery = useCallback(() => {
    const request = buildRequest(query);
    if (!request) return;
    onClose();
    onBuild(request);
  }, [onBuild, onClose, query]);

  const clearRecents = useCallback(() => {
    setRecents([]);
    writeRecents(storage(), []);
  }, []);

  const onDialogKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Tab") {
      const focusable = dialogRef.current?.querySelectorAll<HTMLElement>(
        'input, button:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      if (!focusable?.length) return;
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
      return;
    }

    // Arrow keys and Enter belong to the search field; a focused row or chip
    // still gets its normal keyboard behaviour.
    if (event.target !== inputRef.current) return;

    // Shift+Enter works even when nothing matches: that is how a plain request
    // becomes a build without leaving the keyboard.
    if (event.key === "Enter" && event.shiftKey) {
      event.preventDefault();
      buildQuery();
      return;
    }
    if (!results.length) return;

    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setActive((current) =>
        event.key === "ArrowDown"
          ? (current + 1) % results.length
          : (current - 1 + results.length) % results.length,
      );
      return;
    }
    if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      setActive(event.key === "Home" ? 0 : results.length - 1);
      return;
    }
    if (event.key === "Enter") {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const match = results[active];
      if (!match) return;
      event.preventDefault();
      runCommand(match.command);
    }
  };

  const dismissFromBackdrop = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget) onClose();
  };

  if (!open) return null;

  return (
    <div className="palette" onMouseDown={dismissFromBackdrop}>
      <div
        ref={dialogRef}
        className="palette__dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        onKeyDown={onDialogKeyDown}
      >
        <header className="palette__head">
          <div className="palette__search">
            <SearchGlyph />
            <input
              ref={inputRef}
              className="palette__input"
              role="combobox"
              aria-expanded="true"
              aria-controls={listId}
              aria-haspopup="listbox"
              aria-autocomplete="list"
              aria-activedescendant={results.length ? `${listId}-${active}` : undefined}
              placeholder="Search commands or describe a build…"
              value={query}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => setQuery(event.target.value)}
            />
            <kbd className="kbd palette__esc">esc</kbd>
          </div>
          <div className="palette__meta">
            <span className="palette__count" aria-live="polite">
              {trimmed
                ? `${results.length} match${results.length === 1 ? "" : "es"}`
                : `${palette.length} commands`}
            </span>
            <span className="palette__ready">{runnable} ready to say</span>
          </div>
        </header>

        {trimmed ? null : recentCommands.length ? (
          <div className="palette__recents">
            <span className="palette__recents-label">Recent</span>
            {recentCommands.map((command) => (
              <button
                key={command.id}
                type="button"
                className="palette__recent"
                disabled={!isAvailable(command)}
                onClick={() => runCommand(command)}
                title={isAvailable(command) ? command.example : "Not available now"}
              >
                {command.label}
              </button>
            ))}
            <button type="button" className="palette__recents-clear" onClick={clearRecents}>
              Clear
            </button>
          </div>
        ) : null}

        <div className="palette__chips" role="group" aria-label="Filter commands by group">
          <button
            type="button"
            className="palette__chip"
            aria-pressed={group === "All"}
            onClick={() => setGroup("All")}
          >
            All <span>{palette.length}</span>
          </button>
          {groups.map((entry) => (
            <button
              key={entry.group}
              type="button"
              className="palette__chip"
              aria-pressed={group === entry.group}
              onClick={() => setGroup(entry.group)}
            >
              {entry.group} <span>{entry.commands.length}</span>
            </button>
          ))}
        </div>

        {trimmed.length >= 3 && !exactCommand ? (
          <div className="palette__ask">
            <button
              type="button"
              className="palette__ask-button"
              onClick={buildQuery}
              title="Send this request to Lyra as a build"
            >
              <span className="palette__ask-glyph" aria-hidden="true">
                ✦
              </span>
              <span className="palette__ask-text">
                Build <strong>“{trimmed}”</strong>
              </span>
              <kbd className="kbd">Shift ↵</kbd>
            </button>
          </div>
        ) : null}

        <div
          ref={listRef}
          id={listId}
          className="palette__list"
          role="listbox"
          aria-label="Commands"
        >
          {rows.length ? (
            rows.map((row) => {
              if (row.kind === "group") {
                return (
                  <p
                    key={`group-${row.group}`}
                    className="palette__group"
                    role="presentation"
                  >
                    <span>{row.group}</span>
                    <span>{row.count}</span>
                  </p>
                );
              }
              const { command } = row.match;
              const selected = row.index === active;
              const lock = command.runnable && !isAvailable(command) ? "not available now" : undefined;
              const rowNote = lock ?? (command.runnable ? undefined : "needs your words");
              return (
                <button
                  key={command.id}
                  id={`${listId}-${row.index}`}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  aria-disabled={command.runnable && !lock ? undefined : true}
                  data-active={selected || undefined}
                  data-needs-words={command.runnable ? undefined : true}
                  data-locked={lock ? true : undefined}
                  className="palette__row"
                  onMouseEnter={() => setActive(row.index)}
                  onClick={() => runCommand(command)}
                  title={lock ? `${lock} — ${command.example}` : command.phrases.join(" · ")}
                >
                  <span className="palette__row-main">
                    <span className="palette__row-title">
                      <Highlighted text={command.label} query={query} />
                      {trimmed ? (
                        <span className="palette__row-group">{command.group}</span>
                      ) : null}
                    </span>
                    {command.description ? (
                      <span className="palette__row-desc">{command.description}</span>
                    ) : null}
                    {rowNote ? <span className="palette__row-lock">{rowNote}</span> : null}
                  </span>
                  <span className="palette__row-side">
                    <span className="palette__row-say" title={command.example}>
                      “{command.example}”
                    </span>
                    {lock ? (
                      <span className="palette__row-needs">{lock}</span>
                    ) : command.runnable ? null : (
                      <span className="palette__row-needs">needs your words</span>
                    )}
                  </span>
                  <span className="palette__row-enter" aria-hidden="true">
                    ↵
                  </span>
                </button>
              );
            })
          ) : (
            <div className="palette__empty">
              <p className="palette__empty-title">No command matches “{trimmed}”.</p>
              <p className="palette__empty-note">
                {trimmed.length >= 3
                  ? "Use the build action above to send it to Lyra, or try different words."
                  : "Keep typing, or search by what you want to do."}
              </p>
            </div>
          )}
        </div>

        <footer className="palette__foot">
          <div className="palette__keys">
            <span>
              <kbd className="kbd">↑</kbd> <kbd className="kbd">↓</kbd> move
            </span>
            <span>
              <kbd className="kbd">↵</kbd> run
            </span>
            <span>
              <kbd className="kbd">tab</kbd> browse
            </span>
            <span>
              <kbd className="kbd">esc</kbd> close
            </span>
          </div>
          <span className="palette__foot-note">Shift+Enter builds what you type.</span>
        </footer>
      </div>
    </div>
  );
}
