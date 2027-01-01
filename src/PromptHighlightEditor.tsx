import {
  useLayoutEffect,
  useMemo,
  useRef,
  type ClipboardEventHandler,
  type CompositionEventHandler,
  type FocusEventHandler,
  type FormEventHandler,
  type KeyboardEventHandler,
} from "react";
import { tokenizePromptHighlight, type PromptToken } from "./prompt-format";

function tokenClass(token: PromptToken): string | undefined {
  if (token.kind === "brace") return `ptok-brace ptok-brace-${token.depth}`;
  if (token.kind === "bracket") return `ptok-bracket ptok-bracket-${token.depth}`;
  if (token.kind === "numeric") return "ptok-numeric";
  return undefined;
}

export function PromptHighlightEditor({
  ariaLabel,
  placeholder,
  value,
  maxLength,
  onChange,
  onKeyDown,
  onBlur,
  onPaste,
  onCompositionEnd,
}: {
  ariaLabel: string;
  placeholder: string;
  value: string;
  maxLength: number;
  onChange: FormEventHandler<HTMLTextAreaElement>;
  onKeyDown: KeyboardEventHandler<HTMLTextAreaElement>;
  onBlur?: FocusEventHandler<HTMLTextAreaElement>;
  onPaste?: ClipboardEventHandler<HTMLTextAreaElement>;
  onCompositionEnd?: CompositionEventHandler<HTMLTextAreaElement>;
}) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const tokens = useMemo(() => tokenizePromptHighlight(value), [value]);

  const syncLayout = () => {
    const ta = textareaRef.current;
    const content = contentRef.current;
    if (!ta || !content) return;
    content.style.width = `${ta.clientWidth}px`;
    content.style.transform = `translate3d(${-ta.scrollLeft}px, ${-ta.scrollTop}px, 0)`;
  };

  useLayoutEffect(() => {
    syncLayout();
    const ta = textareaRef.current;
    if (!ta || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(syncLayout);
    ro.observe(ta);
    return () => ro.disconnect();
  }, [value]);

  return (
    <div className="prompt-highlight-shell">
      <div className="prompt-highlight-backdrop" aria-hidden="true">
        <div ref={contentRef} className="prompt-highlight-content">
          {tokens.map((tok, idx) => {
            const cls = tokenClass(tok);
            return cls ? (
              <span key={idx} className={cls}>
                {tok.text}
              </span>
            ) : (
              tok.text
            );
          })}
          {value.endsWith("\n") ? "\u200b" : ""}
        </div>
      </div>
      <textarea
        ref={textareaRef}
        aria-label={ariaLabel}
        placeholder={placeholder}
        value={value}
        maxLength={maxLength}
        onChange={onChange}
        onKeyDown={onKeyDown}
        onBlur={onBlur}
        onPaste={onPaste}
        onCompositionEnd={onCompositionEnd}
        onScroll={syncLayout}
        spellCheck={false}
      />
    </div>
  );
}
