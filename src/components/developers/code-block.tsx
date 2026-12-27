"use client";

import { useState } from "react";
import { Check, Copy } from "lucide-react";

import { copyText } from "@/lib/clipboard";

/**
 * Copyable code block for the Developer Centre and the Connect page. Static,
 * no execution, no playground: copy plus readable rendering is all it does.
 * `tone="ink"` renders the fixed-dark sheet used on Connect; the default
 * "paper" tone matches the rest of the Developer Centre.
 */
export function CodeBlock({
  code,
  title,
  lang,
  tone = "paper",
}: {
  code: string;
  title?: string;
  lang?: string;
  tone?: "paper" | "ink";
}) {
  const [copied, setCopied] = useState(false);
  const dark = tone === "ink";

  const copy = async () => {
    if (await copyText(code)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    }
  };

  return (
    <figure className={`min-w-0 overflow-hidden rounded-lg border ${dark ? "cn-code" : "border-edge bg-night"}`}>
      <figcaption
        className={`flex items-center justify-between gap-3 ${
          dark ? "cn-code-head" : "border-b border-edge bg-panel px-3.5 py-2"
        }`}
      >
        <span className={dark ? "cn-code-title min-w-0 truncate" : "x-label !mt-0 min-w-0 truncate"}>
          {title ?? (lang ? lang.toUpperCase() : "SHELL")}
        </span>
        <button
          type="button"
          onClick={copy}
          aria-label={copied ? "Copied" : "Copy code"}
          className={
            dark
              ? "cn-code-copy"
              : "inline-flex items-center gap-1.5 rounded-md border border-edge bg-panel-2 px-2 py-1 text-[11px] text-ink-soft transition-colors hover:border-edge-strong hover:text-ink"
          }
        >
          {copied ? (
            <Check size={12} strokeWidth={2.2} className="text-teal" aria-hidden />
          ) : (
            <Copy size={12} strokeWidth={1.8} aria-hidden />
          )}
          {copied ? "Copied" : "Copy"}
        </button>
      </figcaption>
      {/* Phones: code wraps, so no line is hidden behind a horizontal scroll.
          From sm up the original formatting and overflow are preserved. */}
      <pre
        className={`max-h-[26rem] overflow-x-auto whitespace-pre-wrap break-words px-4 py-3.5 text-[12px] leading-relaxed text-ink-soft sm:text-[12.5px] [&_code]:[overflow-wrap:anywhere] sm:[&_code]:[overflow-wrap:normal] ${
          dark ? "cn-code-pre" : ""
        }`}
      >
        <code>{code}</code>
      </pre>
    </figure>
  );
}
