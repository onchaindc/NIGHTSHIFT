"use client";

import { ArrowUpRight } from "lucide-react";

/**
 * A live answer card's button that sends its question to the ask console at
 * the top of the page, where the route is checked in place. No navigation,
 * no reload and no charge.
 */
export function RouteThisButton({ question }: { question: string }) {
  return (
    <button
      type="button"
      onClick={() => window.dispatchEvent(new CustomEvent("nightshift:ask", { detail: { question } }))}
      className="inline-flex items-center gap-1 rounded-md border border-edge bg-panel px-2.5 py-1.5 text-[12px] font-semibold text-ink transition-colors hover:border-teal hover:text-teal"
      title="Fill the ask box at the top and check this live route"
    >
      Check this route
      <ArrowUpRight size={12} aria-hidden />
    </button>
  );
}
