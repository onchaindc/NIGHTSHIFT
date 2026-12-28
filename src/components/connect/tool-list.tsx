"use client";

import { useState } from "react";
import { Check, Copy } from "lucide-react";

import { copyText } from "@/lib/clipboard";

/**
 * The twelve MCP tools. Each row copies its own tool name on click, and the
 * bar copies all twelve names at once, so wiring an agent takes one paste.
 */
export function ToolList({ tools }: { tools: Array<{ name: string; line: string }> }) {
  const [copied, setCopied] = useState<string | null>(null);

  const mark = (key: string) => {
    setCopied(key);
    setTimeout(() => setCopied((c) => (c === key ? null : c)), 1600);
  };

  const copyOne = async (name: string) => {
    if (await copyText(name)) mark(name);
  };

  const copyAll = async () => {
    if (await copyText(tools.map((t) => t.name).join("\n"))) mark("__all__");
  };

  return (
    <div className="cn-tools-wrap">
      <div className="cn-tools-bar">
        <span>Click any tool to copy its name.</span>
        <button type="button" onClick={copyAll} className="cn-copy-btn" aria-label="Copy all twelve tool names">
          {copied === "__all__" ? (
            <Check size={12} strokeWidth={2.2} aria-hidden />
          ) : (
            <Copy size={12} strokeWidth={1.8} aria-hidden />
          )}
          {copied === "__all__" ? "Copied" : "Copy all twelve"}
        </button>
      </div>
      <ul className="cn-tools">
        {tools.map((t) => (
          <li key={t.name}>
            <button
              type="button"
              className="cn-tool"
              onClick={() => copyOne(t.name)}
              aria-label={`Copy tool name: ${t.name}`}
              title="Copy tool name"
            >
              <span className="cn-tool-text">
                <code>{t.name}</code>
                <span>{t.line}</span>
              </span>
              <span className="cn-tool-ic" aria-hidden>
                {copied === t.name ? <Check size={13} strokeWidth={2.2} /> : <Copy size={13} strokeWidth={1.7} />}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
