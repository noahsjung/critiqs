import { type ReactNode, useEffect, useRef, useState } from "react";
import { copyText } from "../clipboard.ts";

/** Customizable fallback messages shown when the clipboard API refuses a copy. */
export interface CopyButtonCopy {
  copyFailed: string;
  selectToCopy: string;
  selectBelowToCopy: string;
}

const DEFAULT_COPY_BUTTON_COPY: CopyButtonCopy = {
  copyFailed: "Couldn't copy",
  selectToCopy: "Your browser didn't allow copying. Select the text and copy it.",
  selectBelowToCopy: "Your browser didn't allow copying. Select the text below and copy it.",
};

/**
 * Copies `text`, then says so in its label for a moment. When the browser
 * won't copy, it says so and asks the person to select the text: `shown` text
 * is already on the page, such as a command; otherwise a field below holds it,
 * selected. `name` tells two copy buttons apart for screen readers.
 */
export function CopyButton({
  text,
  label,
  copiedLabel,
  name,
  shown = false,
  className = "btn",
  onCopied,
  copy = DEFAULT_COPY_BUTTON_COPY,
  children,
}: {
  text: string;
  label: string;
  copiedLabel: string;
  name?: string;
  shown?: boolean;
  className?: string;
  onCopied?: () => void;
  copy?: CopyButtonCopy;
  children?: ReactNode;
}) {
  const [result, setResult] = useState<"idle" | "copied" | "failed">("idle");
  const fallback = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (result !== "copied") return;
    const timer = setTimeout(() => setResult("idle"), 2000);
    return () => clearTimeout(timer);
  }, [result]);
  useEffect(() => {
    if (result === "failed") fallback.current?.select();
  }, [result]);
  const shownLabel = result === "copied" ? copiedLabel : result === "failed" ? copy.copyFailed : label;
  return (
    <>
      <button
        type="button"
        className={result === "copied" ? `${className} copied` : className}
        aria-label={result === "idle" ? name : shownLabel}
        onClick={async () => {
          const copied = await copyText(text);
          setResult(copied ? "copied" : "failed");
          if (copied) onCopied?.();
        }}
      >
        {children}
        <span aria-live="polite">{shownLabel}</span>
      </button>
      {result === "failed" && (
        <span className="copy-fallback" role="alert">
          <span className="note">{shown ? copy.selectToCopy : copy.selectBelowToCopy}</span>
          {!shown && <textarea ref={fallback} className="field" readOnly value={text} aria-label={label} rows={4} onFocus={(event) => event.currentTarget.select()} />}
        </span>
      )}
    </>
  );
}
