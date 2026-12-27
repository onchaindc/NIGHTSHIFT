"use client";

import { useEffect, useRef, useState } from "react";
import { Braces, Plug } from "lucide-react";

import type { KeyboardEvent, ReactNode } from "react";

/**
 * The two connect surfaces, side by side as tabs: MCP (endpoint, client
 * config, tools) and API (curl, receipt envelope, endpoint surface). One
 * active tab keeps the page short; both remain reachable without reload.
 * Tabs use an underline rail, arrow-key navigation, and a URL hash
 * (#api / #mcp) so a link can open the right tab directly.
 */

const TABS = [
  { id: "mcp", label: "MCP", hint: "12 tools", icon: <Plug size={14} aria-hidden /> },
  { id: "api", label: "API", hint: "REST · one curl", icon: <Braces size={14} aria-hidden /> },
] as const;

type TabId = (typeof TABS)[number]["id"];

export function ConnectTabs({ mcp, api }: { mcp: ReactNode; api: ReactNode }) {
  const [tab, setTab] = useState<TabId>("mcp");
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    const applyHash = () => {
      const hash = window.location.hash.replace("#", "");
      if (hash === "mcp" || hash === "api") setTab(hash);
    };
    applyHash();
    window.addEventListener("hashchange", applyHash);
    return () => window.removeEventListener("hashchange", applyHash);
  }, []);

  const select = (id: TabId) => {
    setTab(id);
    try {
      history.replaceState(null, "", `#${id}`);
    } catch {
      /* history unavailable; the tab still switches */
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft" && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    const order: TabId[] = ["mcp", "api"];
    const current = order.indexOf(tab);
    const next =
      e.key === "Home"
        ? 0
        : e.key === "End"
          ? order.length - 1
          : (current + (e.key === "ArrowRight" ? 1 : -1) + order.length) % order.length;
    select(order[next]);
    buttons.current[next]?.focus();
  };

  return (
    <div className="mt-8">
      <div className="cn-tabs" role="tablist" aria-label="Connection type" onKeyDown={onKeyDown}>
        {TABS.map((t, i) => (
          <button
            key={t.id}
            ref={(el) => {
              buttons.current[i] = el;
            }}
            type="button"
            role="tab"
            id={`connect-tab-${t.id}`}
            aria-selected={tab === t.id}
            aria-controls={`connect-panel-${t.id}`}
            tabIndex={tab === t.id ? 0 : -1}
            onClick={() => select(t.id)}
            className="cn-tab"
          >
            {t.icon}
            <span>{t.label}</span>
            <span className="cn-tab-hint">{t.hint}</span>
          </button>
        ))}
      </div>
      <div
        key={tab}
        id={`connect-panel-${tab}`}
        role="tabpanel"
        aria-labelledby={`connect-tab-${tab}`}
        className="cn-panel mt-6"
      >
        {tab === "mcp" ? mcp : api}
      </div>
    </div>
  );
}
