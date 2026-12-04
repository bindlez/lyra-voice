import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createTextareaBridge, lineNumberAt, type TextEditorBridge } from "@lyra/voice";
import { tokenize } from "./highlight";

export interface CodeEditorProps {
  value: string;
  onChange: (value: string) => void;
  onReady: (bridge: TextEditorBridge) => void;
  /** Line numbers in the current text that a draft has touched. */
  changedLines?: readonly number[];
}

/**
 * A transparent textarea over a highlighted `<pre>`.
 *
 * Voice edits go through the SDK's textarea bridge, which uses `execCommand` so the
 * native undo stack keeps working. The element is uncontrolled; `value` is only
 * pushed into it when something outside the editor changed it (reset, for example).
 */
export function CodeEditor({ value, onChange, onReady, changedLines }: CodeEditorProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const preRef = useRef<HTMLPreElement>(null);
  const gutterRef = useRef<HTMLDivElement>(null);
  const [activeLine, setActiveLine] = useState(1);

  const tokens = useMemo(() => tokenize(value), [value]);
  const changed = useMemo(() => new Set(changedLines ?? []), [changedLines]);
  const lineNumbers = useMemo(() => {
    const count = Math.max(1, value.split("\n").length);
    return Array.from({ length: count }, (_, index) => index + 1);
  }, [value]);

  const syncScroll = useCallback(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    if (preRef.current) {
      preRef.current.style.transform = `translate(${-textarea.scrollLeft}px, ${-textarea.scrollTop}px)`;
    }
    if (gutterRef.current) {
      gutterRef.current.style.transform = `translateY(${-textarea.scrollTop}px)`;
    }
  }, []);

  const updateActiveLine = useCallback(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    setActiveLine(lineNumberAt(textarea.value, textarea.selectionStart));
  }, []);

  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    const bridge = createTextareaBridge(textarea);
    onReady(bridge);
    syncScroll();
  }, [onReady, syncScroll]);

  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea || textarea.value === value) return;
    textarea.value = value;
    textarea.setSelectionRange(0, 0);
    syncScroll();
    updateActiveLine();
  }, [value, syncScroll, updateActiveLine]);

  const insertIndent = () => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    const { selectionStart, selectionEnd } = textarea;
    textarea.setRangeText("  ", selectionStart, selectionEnd, "end");
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    syncScroll();
    updateActiveLine();
  };

  return (
    <div className="editor">
      <div className="editor__gutter" aria-hidden="true">
        <div className="editor__gutter-inner" ref={gutterRef}>
          {lineNumbers.map((number) => (
            <div
              key={number}
              className={[
                "editor__line",
                number === activeLine ? "is-active" : "",
                changed.has(number) ? "is-changed" : "",
              ]
                .filter(Boolean)
                .join(" ")}
            >
              {number}
            </div>
          ))}
        </div>
      </div>
      <div className="editor__code">
        <pre className="editor__pre" ref={preRef} aria-hidden="true">
          {tokens.map((token, index) =>
            token.kind === "plain" ? (
              token.text
            ) : (
              <span key={index} className={`tok tok--${token.kind}`}>
                {token.text}
              </span>
            ),
          )}
        </pre>
        <textarea
          ref={textareaRef}
          className="editor__textarea"
          defaultValue={value}
          spellCheck={false}
          autoCapitalize="off"
          autoComplete="off"
          autoCorrect="off"
          wrap="off"
          aria-label="Code editor"
          onChange={(event) => onChange(event.currentTarget.value)}
          onScroll={syncScroll}
          onSelect={updateActiveLine}
          onClick={updateActiveLine}
          onKeyUp={updateActiveLine}
          onKeyDown={(event) => {
            if (event.key === "Tab") {
              event.preventDefault();
              insertIndent();
            }
          }}
        />
      </div>
    </div>
  );
}
