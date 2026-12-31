"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ArrowRight, Plug } from "lucide-react";
import { ThemeToggle } from "@/components/theme-toggle";

import { NavLinks } from "@/components/explorer/nav-links";
import { Wordmark } from "@/components/explorer/brand";
import { PRIMARY_NAV } from "@/lib/explorer/nav";

/**
 * Six primary destinations, named the way a customer names them: Overview,
 * Minds, Investigations (Deal Desk + Assurance), Buyer Desk, Money, Wallet.
 * No secondary cluster: Reliability and the Network directories live on the
 * Overview (the Service Assurance card and the #network band), not in the
 * chrome — the header stays six tabs, a theme toggle, and the global Ask.
 */
export function ExplorerHeader() {
  const pathname = usePathname();

  // The front page is a front page: it opens with a headline, not a menu.
  if (pathname === "/") return null;

  return (
    /* Opaque on purpose: translucent headers let scrolling text bleed through
       on mobile, which read as broken rendering. */
    <header className="sticky top-0 z-40 border-b border-edge bg-night">
      <div className="mx-auto grid h-14 max-w-6xl grid-cols-[1fr_auto] items-center gap-3 px-4 lg:grid-cols-[auto_1fr_auto] lg:gap-4 lg:px-6">
        <div className="justify-self-start">
          <Wordmark hideTextBelow="sm" />
        </div>

        <nav aria-label="Primary" className="hidden min-w-0 items-center gap-0.5 justify-self-center lg:flex">
          <NavLinks items={PRIMARY_NAV} />
        </nav>

        <div className="flex items-center gap-2 justify-self-end">
          <ThemeToggle />
          <Link
            href="/developers"
            aria-label="Developers"
            title="Developers"
            className="btn-quiet !min-h-10 !w-10 !justify-center !px-0 sm:!min-h-9 sm:!w-9"
          >
            <Plug size={15} aria-hidden />
          </Link>
          <Link
            href="/terminal"
            aria-label="Ask the network"
            className="group inline-flex min-h-9 items-center gap-2 rounded-[9px] bg-ink px-3.5 text-[12.5px] font-semibold text-night shadow-[0_1px_2px_rgba(22,24,29,0.18),0_6px_16px_-10px_rgba(22,24,29,0.45)] transition-all duration-200 hover:-translate-y-px hover:shadow-[0_2px_4px_rgba(22,24,29,0.18),0_10px_22px_-10px_rgba(22,24,29,0.5)] active:translate-y-0"
          >
            <span aria-hidden className="size-1.5 rounded-full bg-teal transition-colors group-hover:bg-amber" />
            Ask
            <ArrowRight
              size={13}
              aria-hidden
              className="transition-transform duration-200 group-hover:translate-x-0.5"
            />
          </Link>
        </div>
      </div>
    </header>
  );
}
