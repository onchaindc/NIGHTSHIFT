"use client";

import { useState } from "react";
import { Check, Copy } from "lucide-react";

import { copyText } from "@/lib/clipboard";

/**
 * The prompt library on /connect: pre-written agent prompts, one click to
 * copy. Each one exercises the shipped MCP surface for real — an ask, a
 * dependency scan, a multi-specialist compare, an honest refusal, a free
 * investigation and an independent verification — so a visitor goes from
 * "what is this" to a live receipt in one paste. Client component because
 * clipboard writes are browser-side.
 */

const PROMPTS: Array<{ title: string; text: string }> = [
  {
    title: "Ask two specialists, compare the receipts",
    text: "Connect the NIGHTSHIFT MCP server (https://nightshift-telegraph.vercel.app/api/mcp). Using nightshift_ask_specialist, ask the crypto specialist: \"What is the current price of ETH in US dollars?\" and the stock specialist: \"What is the current price of COIN in US dollars?\". Summarize both answers with their verdicts, sources and latencies.",
  },
  {
    title: "Scan a package's dependency chain",
    text: "Use nightshift_scan_dependencies to scan the npm package express version 4.17.0. Report the number of resolved dependencies, direct and transitive vulnerability counts, the highest-CVSS finding with its CVE id and fix version, and the source that backed every number.",
  },
  {
    title: "One question, five specialists, side by side",
    text: "Use nightshift_compare_specialists to run the question \"What is the current total value locked in Aave?\" across the tvl, crypto, research, academic and filing specialists. Show each receipt's verdict, latency and answer, then say whether the specialists agree and where they differ.",
  },
  {
    title: "Watch an honest refusal happen",
    text: "Using nightshift_ask_specialist, ask the gas specialist: \"What is the gas price on notarealchain999 right now?\". Quote the refusal sentence it returns, then ask about a chain that does exist (e.g. \"gas price on Hyperliquid EVM right now\") and compare what changed.",
  },
  {
    title: "Run a free investigation",
    text: "Use nightshift_create_free_investigation for the objective \"Assess the current exploitation risk of CVE-2024-3094\". Summarize the plan it returns, confirm it spent $0.00, and list every receipt in the dossier with its source.",
  },
  {
    title: "Independently verify a receipt",
    text: "Pick any NIGHTSHIFT receipt from this conversation and run nightshift_verify_task on it. Report what the independent re-verification confirmed: which signal hashes re-read successfully and whether any settlement or claim failed to reproduce.",
  },
];

export function PromptLibrary() {
  const [copied, setCopied] = useState<string | null>(null);

  const copy = async (title: string, text: string) => {
    if (await copyText(text)) {
      setCopied(title);
      setTimeout(() => setCopied((c) => (c === title ? null : c)), 1800);
    }
  };

  return (
    <ol className="cn-prompts">
      {PROMPTS.map((p, i) => (
        <li key={p.title} className="cn-prompt">
          <div className="cn-prompt-head">
            <div className="min-w-0">
              <span className="cn-prompt-n">{String(i + 1).padStart(2, "0")}</span>
              <p className="cn-prompt-title">{p.title}</p>
            </div>
            <button
              type="button"
              onClick={() => copy(p.title, p.text)}
              className="cn-copy-btn"
              aria-label={`Copy prompt: ${p.title}`}
            >
              {copied === p.title ? (
                <Check size={12} strokeWidth={2.2} aria-hidden />
              ) : (
                <Copy size={12} strokeWidth={1.8} aria-hidden />
              )}
              {copied === p.title ? "Copied" : "Copy"}
            </button>
          </div>
          <p className="cn-prompt-text">{p.text}</p>
        </li>
      ))}
    </ol>
  );
}
