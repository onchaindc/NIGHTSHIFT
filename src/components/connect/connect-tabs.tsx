"use client";

import { useState } from "react";
import { Braces, Plug } from "lucide-react";

import type { ReactNode } from "react";

/**
 * The two connect surfaces, side by side as tabs: MCP (endpoint, client
 * config, tools) and API (curl, receipt envelope, endpoint surface). One
 * active tab keeps the page short; both remain reachable without reload.
 */
export function ConnectTabs({ mcp, api }: { mcp: ReactNode; api: ReactNode }) {
  const [tab, setTab] = useState<"mcp" | "api">("mcp");

  const tabButton = (id: "mcp" | "api", icon: ReactNode, label: string) => (
    <button
      type="button"
      onClick={() => setTab(id)}
      aria-pressed={tab === id}
      className={`inline-flex items-center gap-2 rounded-lg border px-4 py-2 text-[13px] font-medium transition-colors ${
        tab === id
          ? "border-teal bg-teal/10 text-teal"
          : "border-edge bg-panel text-ink-soft hover:border-edge-strong hover:text-ink"
      }`}
    >
      {icon}
      {label}
    </button>
  );

  return (
    <div className="mt-8">
      <div className="flex gap-2" role="group" aria-label="Connection type">
        {tabButton("mcp", <Plug size={14} aria-hidden />, "MCP")}
        {tabButton("api", <Braces size={14} aria-hidden />, "API")}
      </div>
      <div className="mt-5">{tab === "mcp" ? mcp : api}</div>
    </div>
  );
}
