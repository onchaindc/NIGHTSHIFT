"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import {
  ArrowRight,
  Coins,
  FlaskConical,
  Globe2,
  Landmark,
  Pause,
  Play,
  ShieldAlert,
  Trophy,
  type LucideIcon,
} from "lucide-react";

export interface SpotlightSlide {
  key: string;
  label: string;
  question: string;
  claimed: boolean;
  minerName: string | null;
  minerSlug: string | null;
  minerScore: string | null;
  price: string | null;
  timestamp: string | null;
  source: string | null;
  terminalHref: string;
  routeHref: string;
  body: ReactNode;
}

const DESK_ICONS: Record<string, LucideIcon> = {
  sports: Trophy,
  crypto: Coins,
  companies: Landmark,
  infrastructure: Globe2,
  security: ShieldAlert,
  research: FlaskConical,
};

const ROTATE_MS = 6500;

/**
 * The live answer spotlight at the top of the Answer Board.
 *
 * One real miner answer is shown at a time and advances on its own. Pausing
 * happens on hover, on the explicit Play/Pause control, and for people who
 * prefer reduced motion. Inactive slides stay in the grid stack so the card
 * does not jump in height when the rotation moves to a shorter answer.
 */
export function LiveAnswerSpotlight({ slides }: { slides: SpotlightSlide[] }) {
  const [active, setActive] = useState(0);
  const [paused, setPaused] = useState(false);
  const [hold, setHold] = useState(false);
  const total = slides.length;

  useEffect(() => {
    if (typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      setPaused(true);
    }
  }, []);

  useEffect(() => {
    if (paused || hold || total < 2) return;
    const timer = window.setTimeout(() => setActive((i) => (i + 1) % total), ROTATE_MS);
    return () => window.clearTimeout(timer);
  }, [active, paused, hold, total]);

  if (total === 0) return null;

  const isPaused = paused || hold;
  const status = paused ? "Auto-rotation paused" : hold ? "Paused while you look" : `Auto-rotates every ${ROTATE_MS / 1000}s`;

  return (
    <div onMouseEnter={() => setHold(true)} onMouseLeave={() => setHold(false)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="x-label !text-[#f4b266]">LIVE SPOTLIGHT</p>
        <div className="flex items-center gap-2">
          <span className="tabular text-[10.5px] text-white/45">{status}</span>
          <button
            type="button"
            onClick={() => setPaused((p) => !p)}
            aria-label={paused ? "Resume rotating live answers" : "Pause rotating live answers"}
            className="inline-flex h-7 items-center gap-1.5 rounded-md border border-white/15 px-2.5 text-[11px] font-medium text-white/70 transition-colors hover:border-white/35 hover:text-white"
          >
            {paused ? <Play size={11} aria-hidden /> : <Pause size={11} aria-hidden />}
            {paused ? "Play" : "Pause"}
          </button>
        </div>
      </div>

      <div className="mt-2.5 h-0.5 overflow-hidden rounded-full bg-white/10" aria-hidden>
        {total > 1 && (
          <span
            key={active}
            className="x-spot-progress block h-full w-full rounded-full bg-[#6ee7d3]"
            style={{ animationPlayState: isPaused ? "paused" : "running" }}
          />
        )}
      </div>

      <div className="mt-3 grid">
        {slides.map((slide, i) => {
          const Icon = DESK_ICONS[slide.key] ?? Globe2;
          const isActive = i === active;
          return (
            <article
              key={slide.key}
              aria-label={`${slide.label}: ${slide.question}`}
              className={`col-start-1 row-start-1 x-card min-w-0 p-5 transition-opacity duration-500 sm:p-7 ${
                isActive ? "visible opacity-100" : "invisible opacity-0"
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="inline-flex items-center gap-2 text-[12px] font-semibold text-ink-soft">
                  <span aria-hidden className="grid size-7 place-items-center rounded-lg border border-edge bg-panel-2 text-ink-soft">
                    <Icon size={13} strokeWidth={1.8} />
                  </span>
                  {slide.label}
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  {slide.minerScore && (
                    <span className="tabular text-[11px] text-ink-faint">miner score {slide.minerScore}</span>
                  )}
                  <span className={slide.claimed ? "x-tag x-tag-muted" : "x-tag x-tag-amber"}>
                    <span aria-hidden className={`x-dot ${slide.claimed ? "bg-teal" : "bg-amber"}`} />
                    {slide.claimed ? "LIVE" : "UNAVAILABLE"}
                  </span>
                </div>
              </div>

              <p className="x-label mt-5 !text-ink-faint">
                Question {String(i + 1).padStart(2, "0")} / {String(total).padStart(2, "0")}
              </p>
              <h2 className="x-serif mt-1.5 text-balance text-[24px] leading-[1.15] tracking-[-0.01em] text-ink sm:text-[29px]">
                {slide.question}
              </h2>

              <div className="mt-5">{slide.body}</div>

              <div className="mt-6 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-edge pt-4 text-[11px] text-ink-faint">
                <span className="min-w-0">
                  Answered by{" "}
                  {slide.minerName && slide.minerSlug ? (
                    <Link
                      href={`/miners/${slide.minerSlug}`}
                      className="font-medium text-ink-soft underline-offset-2 hover:underline"
                    >
                      {slide.minerName}
                    </Link>
                  ) : (
                    <span className="text-ink-soft">{slide.label} miner</span>
                  )}
                  {slide.minerScore ? ` · score ${slide.minerScore}` : " · not scored yet"}
                </span>
                <span className="tabular shrink-0">
                  {slide.price ? `${slide.price} per ask` : "price unavailable"}
                  {slide.timestamp ? ` · ${slide.timestamp}` : ""}
                </span>
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[12px]">
                <Link href={slide.terminalHref} className="inline-flex items-center gap-1 font-semibold text-teal hover:text-ink">
                  Ask this yourself
                  <ArrowRight size={12} aria-hidden />
                </Link>
                <Link
                  href={slide.routeHref}
                  className="text-ink-soft underline decoration-edge-strong underline-offset-4 hover:text-ink"
                >
                  See the route
                </Link>
                {slide.source && (
                  <span className="min-w-0 truncate text-[10.5px] text-ink-faint" title={slide.source}>
                    {slide.source}
                  </span>
                )}
              </div>
            </article>
          );
        })}
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5" aria-label="Live answer samples">
          {slides.map((slide, i) => (
            <button
              key={slide.key}
              type="button"
              onClick={() => setActive(i)}
              aria-pressed={i === active}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[11.5px] font-medium transition-colors ${
                i === active
                  ? "bg-[#f4f0e8] text-[#171612]"
                  : "border border-white/15 text-white/65 hover:border-white/35 hover:text-white"
              }`}
            >
              <span className={`tabular text-[10px] ${i === active ? "text-[#171612]/55" : "text-white/35"}`}>
                {String(i + 1).padStart(2, "0")}
              </span>
              {slide.label}
            </button>
          ))}
        </div>
        <span className="tabular text-[11px] text-white/35">
          {active + 1} / {total}
        </span>
      </div>
    </div>
  );
}
