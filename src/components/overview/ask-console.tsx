"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowRight, CircleAlert, LoaderCircle, Search, X } from "lucide-react";

import type { RouteLookupResult, RouteMiner } from "@/lib/overview/route-types";

export interface AskConsoleDesk {
  key: string;
  label: string;
  chip: string;
  question: string;
}

interface AskConsoleProps {
  initialQuery: string;
  initialResult: RouteLookupResult | null;
  desks: AskConsoleDesk[];
  /** Live catalog counts shown in the empty-state steps (may be null if the read failed). */
  intentCount: number | null;
  livePrice: string | null;
}

type Status = "idle" | "loading" | "ready" | "error";

const ROUTE_TIMEOUT_MS = 9000;
const DEBOUNCE_MS = 550;

function cleanQuery(value: string): string {
  return value.trim().slice(0, 300);
}

function syncUrl(query: string): void {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (query) url.searchParams.set("q", query);
  else url.searchParams.delete("q");
  window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
}

function terminalHref(intent: string | undefined, query: string): string {
  const params = new URLSearchParams();
  if (intent) params.set("intent", intent);
  if (query) params.set("q", query);
  const qs = params.toString();
  return qs ? `/terminal?${qs}` : "/terminal";
}

function scoreText(miner: RouteMiner): string {
  if (miner.score === null) return "not scored yet";
  return `score ${miner.score.toFixed(2)}${miner.rank ? ` · rank ${miner.rank}` : ""}`;
}

export function AskConsole({
  initialQuery,
  initialResult,
  desks,
  intentCount,
  livePrice,
}: AskConsoleProps) {
  const [query, setQuery] = useState(initialQuery);
  const [result, setResult] = useState<RouteLookupResult | null>(initialResult);
  const [status, setStatus] = useState<Status>(initialResult ? "ready" : "idle");
  const [error, setError] = useState<string | null>(null);

  const inputRef = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const seqRef = useRef(0);
  /** Query whose result is on screen (or null). */
  const lastReadyRef = useRef(initialResult && cleanQuery(initialQuery) ? cleanQuery(initialQuery) : "");
  /** Query whose request has been sent; stops the debounce from firing twice. */
  const lastRequestedRef = useRef("");
  const queryRef = useRef(initialQuery);

  const runLookup = useCallback(async (raw: string) => {
    const q = cleanQuery(raw);
    if (!q) {
      setError("Type a question or pick an example first.");
      setStatus("error");
      return;
    }

    const seq = ++seqRef.current;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    lastRequestedRef.current = q;
    setError(null);
    setStatus("loading");

    let timedOut = false;
    const timeoutId = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, ROUTE_TIMEOUT_MS);

    try {
      const res = await fetch(`/api/overview/route?q=${encodeURIComponent(q)}`, {
        signal: controller.signal,
        cache: "no-store",
        headers: { Accept: "application/json" },
      });
      const body = (await res.json().catch(() => null)) as
        | (RouteLookupResult & { error?: string; detail?: string })
        | null;
      if (seq !== seqRef.current) return;
      if (!res.ok || !body || typeof body.query !== "string") {
        setError(
          body && typeof body.error === "string"
            ? body.error
            : `The route check could not be read just now (HTTP ${res.status}).`,
        );
        setStatus("error");
        return;
      }
      // Ignore a late answer if the input has moved on to a different question.
      if (cleanQuery(queryRef.current) !== q) return;
      lastReadyRef.current = q;
      setResult(body);
      setStatus("ready");
      syncUrl(q);
    } catch (err) {
      if (seq !== seqRef.current) return;
      if (timedOut) {
        setError("The route check took too long. Try again.");
      } else if (err instanceof TypeError) {
        setError("Could not reach the route check. Check your connection and try again.");
      } else {
        setError(
          err instanceof Error && err.message
            ? err.message
            : "The route check could not be read just now. Try again.",
        );
      }
      setStatus("error");
    } finally {
      window.clearTimeout(timeoutId);
    }
  }, []);

  // Abort any request still running when the console unmounts.
  useEffect(() => {
    return () => {
      seqRef.current += 1;
      abortRef.current?.abort();
    };
  }, []);

  // Auto-check as the user types (debounced). Picking a Try chip or pressing
  // Find the route calls runLookup directly for an immediate answer.
  useEffect(() => {
    const trimmed = cleanQuery(query);
    if (!trimmed) {
      seqRef.current += 1;
      abortRef.current?.abort();
      lastRequestedRef.current = "";
      lastReadyRef.current = "";
      setStatus("idle");
      setResult(null);
      setError(null);
      syncUrl("");
      return;
    }
    if (trimmed === lastReadyRef.current) {
      setStatus("ready");
      setError(null);
      return;
    }
    if (trimmed === lastRequestedRef.current) return;
    const timer = window.setTimeout(() => {
      void runLookup(trimmed);
    }, DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [query, runLookup]);

  // Live answer cards send their question here. Fill the box, check at once,
  // scroll the console into view and focus the input.
  useEffect(() => {
    const onAsk = (event: Event) => {
      const question = (event as CustomEvent<{ question?: unknown }>).detail?.question;
      if (typeof question !== "string") return;
      const q = cleanQuery(question);
      if (!q) return;
      queryRef.current = q;
      setQuery(q);
      lastRequestedRef.current = "";
      lastReadyRef.current = "";
      void runLookup(q);
      window.requestAnimationFrame(() => {
        const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
        containerRef.current?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
        inputRef.current?.focus({ preventScroll: true });
      });
    };
    window.addEventListener("nightshift:ask", onAsk);
    return () => window.removeEventListener("nightshift:ask", onAsk);
  }, [runLookup]);

  function handleChange(next: string) {
    queryRef.current = next;
    setQuery(next);
    lastRequestedRef.current = "";
    setError(null);
    if (!next.trim()) {
      setStatus("idle");
      setResult(null);
    } else if (cleanQuery(next) !== lastReadyRef.current) {
      setStatus("loading");
    }
  }

  function pick(question: string) {
    const q = cleanQuery(question);
    queryRef.current = q;
    setQuery(q);
    lastRequestedRef.current = "";
    lastReadyRef.current = "";
    void runLookup(q);
    inputRef.current?.focus({ preventScroll: true });
  }

  function clear() {
    queryRef.current = "";
    setQuery("");
    lastRequestedRef.current = "";
    setError(null);
    setStatus("idle");
    setResult(null);
    syncUrl("");
    inputRef.current?.focus({ preventScroll: true });
  }

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const q = cleanQuery(query);
    if (!q) {
      inputRef.current?.focus();
      setError("Type a question or pick an example first.");
      setStatus("error");
      return;
    }
    lastRequestedRef.current = "";
    void runLookup(q);
  }

  const trimmed = cleanQuery(query);
  const activeResult = status === "ready" && result && result.query === trimmed ? result : null;
  const activeMatch = activeResult?.match ?? null;
  const otherMiners = activeResult?.otherMiners ?? [];

  return (
    <div ref={containerRef} id="ask" className="scroll-mt-24">
      <form action="/overview" method="GET" role="search" aria-label="Ask the network" onSubmit={handleSubmit}>
        <div className="x-card flex flex-col gap-2 p-2 sm:flex-row sm:items-center">
          <div className="flex min-w-0 flex-1 items-center gap-2 rounded-lg border border-edge bg-paper px-3 focus-within:border-teal focus-within:ring-2 focus-within:ring-teal/15">
            <Search size={15} aria-hidden className="shrink-0 text-ink-faint" />
            <label htmlFor="overview-ask" className="sr-only">
              Ask the network a question
            </label>
            <input
              ref={inputRef}
              id="overview-ask"
              name="q"
              type="text"
              inputMode="search"
              value={query}
              onChange={(event) => handleChange(event.target.value)}
              maxLength={300}
              autoComplete="off"
              enterKeyHint="search"
              placeholder="Ask a question — for example, the TVL of Aave"
              style={{ outline: "none" }}
              className="min-w-0 flex-1 bg-transparent py-2.5 text-[14px] text-ink placeholder:text-ink-faint"
            />
            {query && (
              <button
                type="button"
                onClick={clear}
                aria-label="Clear question"
                className="grid size-7 shrink-0 place-items-center rounded-md text-ink-faint hover:bg-panel hover:text-ink"
              >
                <X size={14} aria-hidden />
              </button>
            )}
          </div>
          <button type="submit" className="btn-primary !min-h-11 shrink-0 !px-4 !text-[13px]">
            Find the route
            <ArrowRight size={14} aria-hidden />
          </button>
        </div>
      </form>

      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
        <span className="x-label mr-1">TRY</span>
        {desks.map((desk) => (
          <button
            key={desk.key}
            type="button"
            onClick={() => pick(desk.question)}
            aria-pressed={cleanQuery(query) === cleanQuery(desk.question)}
            title={desk.question}
            className="rounded-full border border-edge bg-paper px-3 py-1 text-[12px] text-ink-soft transition-colors hover:border-teal hover:text-ink aria-pressed:border-teal aria-pressed:bg-panel aria-pressed:text-ink"
          >
            {desk.chip}
          </button>
        ))}
        {intentCount !== null && livePrice && (
          <span className="ml-auto hidden text-[11px] text-ink-faint sm:inline">
            {intentCount} question types · {livePrice} per ask
          </span>
        )}
      </div>

      {status === "idle" && !trimmed && (
        <ol className="mt-4 grid gap-2.5 sm:grid-cols-3">
          <li className="x-card p-3.5">
            <p className="x-label">1 · ASK</p>
            <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink-soft">
              Type a question or pick an example. The route check runs by itself — no page reload.
            </p>
          </li>
          <li className="x-card p-3.5">
            <p className="x-label">2 · CHECK</p>
            <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink-soft">
              See the live question type, the price right now and the best-scored miner before anything is paid.
            </p>
          </li>
          <li className="x-card p-3.5">
            <p className="x-label">3 · CONTINUE</p>
            <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink-soft">
              Open the Terminal with the question filled in. Preview is free; you approve any payment there.
            </p>
          </li>
        </ol>
      )}

      {status === "loading" && (
        <div role="status" className="x-card mt-4 flex items-start gap-3 p-4 sm:p-5">
          <LoaderCircle size={16} aria-hidden className="mt-0.5 shrink-0 animate-spin text-teal" />
          <div className="min-w-0">
            <p className="text-[13px] font-semibold text-ink">
              Checking the live route{trimmed ? ` for “${trimmed}”` : ""}…
            </p>
            <p className="mt-1 text-[12px] leading-relaxed text-ink-soft">
              Matching the question type and reading the current price and miner scores. Nothing is paid here.
            </p>
          </div>
        </div>
      )}

      {status === "error" && (
        <div
          role="alert"
          className="mt-4 rounded-xl border border-amber/40 bg-amber-soft/40 p-4 sm:p-5"
        >
          <div className="flex items-start gap-2.5">
            <CircleAlert size={16} aria-hidden className="mt-0.5 shrink-0 text-amber" />
            <div className="min-w-0">
              <p className="text-[13px] font-semibold text-ink">The route check stopped.</p>
              <p className="mt-1 text-[12.5px] leading-relaxed text-ink-soft">
                {error ?? "The route check could not be read just now. Try again."}
              </p>
              {trimmed && (
                <button
                  type="button"
                  onClick={() => {
                    lastRequestedRef.current = "";
                    void runLookup(trimmed);
                  }}
                  className="btn-secondary mt-3 !min-h-9 !px-3 !text-[12px]"
                >
                  Try again
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {activeResult && (
        <div className="x-card mt-4 p-5 sm:p-6" aria-live="polite">
          {!activeResult.intentsAvailable ? (
            <div>
              <p className="x-label">ROUTE CHECK</p>
              <p className="mt-2 text-[14px] leading-relaxed text-ink">
                The question catalog could not be read just now, so “{activeResult.query}” cannot be matched to a
                question type here.
              </p>
              <p className="mt-1.5 max-w-[66ch] text-[12.5px] leading-relaxed text-ink-soft">
                The Terminal can still send the question to the network. Nothing is shown as matched or priced when the
                catalog is unavailable.
              </p>
              <Link href={terminalHref(undefined, activeResult.query)} className="btn-primary mt-4 !min-h-10">
                Open the Terminal with this question
                <ArrowRight size={14} aria-hidden />
              </Link>
            </div>
          ) : activeMatch ? (
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <p className="x-label">ROUTE CHECK</p>
                <span className="x-tag x-tag-teal">
                  <span aria-hidden className="x-dot" />
                  {activeMatch.how === "job" ? "LIVE MATCH" : "CATALOG MATCH"}
                </span>
              </div>

              <h2 className="x-serif mt-3 text-[25px] leading-[1.12] tracking-[-0.01em] text-ink sm:text-[29px]">
                This is a{" "}
                <span className="italic text-amber">{activeMatch.label}</span> question.
              </h2>
              {activeMatch.description && (
                <p className="mt-2 max-w-[72ch] text-[13px] leading-relaxed text-ink-soft">
                  {activeMatch.description}
                </p>
              )}

              <dl className="mt-4 grid gap-4 border-y border-edge py-4 sm:grid-cols-3">
                <div>
                  <dt className="x-label">PRICE RIGHT NOW</dt>
                  <dd className="mt-1.5 text-[22px] font-semibold tracking-[-0.02em] text-ink">
                    {activeResult.price ?? "Unavailable"}
                  </dd>
                  <dd className="mt-0.5 text-[11.5px] text-ink-faint">per answer, set by the live offer</dd>
                </div>
                <div className="min-w-0">
                  <dt className="x-label">TOP-SCORED MINER</dt>
                  {activeResult.topMiner ? (
                    <>
                      <dd className="mt-1.5 truncate text-[15px] font-semibold text-ink">
                        <Link
                          href={`/miners/${activeResult.topMiner.slug}`}
                          className="underline-offset-4 hover:text-teal hover:underline"
                        >
                          {activeResult.topMiner.name}
                        </Link>
                      </dd>
                      <dd className="mt-0.5 text-[11.5px] text-ink-faint">
                        {scoreText(activeResult.topMiner)}
                        {activeResult.topMiner.epoch !== null ? ` · epoch ${activeResult.topMiner.epoch}` : ""}
                      </dd>
                    </>
                  ) : (
                    <dd className="mt-1.5 text-[13px] leading-snug text-ink-soft">
                      {activeResult.minersAvailable ? "No miner has scored on this question type yet." : "Miner scores are unavailable right now."}
                    </dd>
                  )}
                </div>
                <div>
                  <dt className="x-label">MINERS SERVING IT</dt>
                  <dd className="mt-1.5 text-[22px] font-semibold tracking-[-0.02em] text-ink">
                    {activeMatch.minerCount}
                  </dd>
                  <dd className="mt-0.5 text-[11.5px] text-ink-faint">in the live catalog</dd>
                </div>
              </dl>

              {otherMiners.length > 0 && (
                <p className="mt-3 text-[12px] leading-relaxed text-ink-soft">
                  <span className="text-ink-faint">Also scored: </span>
                  {otherMiners.map((miner, index) => (
                    <span key={miner.slug}>
                      {index > 0 ? " · " : ""}
                      <Link
                        href={`/miners/${miner.slug}`}
                        className="font-medium text-ink underline decoration-edge-strong underline-offset-4 hover:text-teal"
                      >
                        {miner.name}
                      </Link>{" "}
                      <span className="tabular text-ink-faint">{miner.score !== null ? miner.score.toFixed(2) : "—"}</span>
                    </span>
                  ))}
                </p>
              )}

              {!activeResult.minersAvailable && (
                <p className="mt-3 text-[12px] leading-relaxed text-ink-soft">
                  The miner catalog could not be read just now. Miner names and scores are shown as unavailable, not as
                  zero.
                </p>
              )}

              <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2.5">
                <Link
                  href={terminalHref(activeMatch.intent, activeResult.query)}
                  className="btn-primary !min-h-10"
                >
                  Open in Terminal with this question
                  <ArrowRight size={14} aria-hidden />
                </Link>
                <Link
                  href={`/intents/${encodeURIComponent(activeMatch.intent)}`}
                  className="text-[12.5px] font-medium text-teal underline decoration-teal/30 underline-offset-4 hover:decoration-teal"
                >
                  See the question type
                </Link>
              </div>
              <p className="mt-2.5 text-[11.5px] text-ink-faint">
                Nothing is paid until you approve the price in the Terminal.
              </p>
            </div>
          ) : (
            <div>
              <p className="x-label">ROUTE CHECK</p>
              <p className="mt-2 text-[14px] leading-relaxed text-ink">
                No exact question type matched “{activeResult.query}”.
              </p>
              <p className="mt-1.5 max-w-[66ch] text-[12.5px] leading-relaxed text-ink-soft">
                The Terminal can still send it to the network. For a sharper match, name the job — a company registry
                check, a sports score, a CVE score, or peer-reviewed papers.
              </p>
              {activeResult.minersAvailable === false && (
                <p className="mt-2 text-[12px] leading-relaxed text-ink-soft">
                  Miner scores could not be read just now.
                </p>
              )}
              <Link
                href={terminalHref(undefined, activeResult.query)}
                className="btn-primary mt-4 !min-h-10"
              >
                Open the Terminal with this question
                <ArrowRight size={14} aria-hidden />
              </Link>
              <p className="mt-2.5 text-[11.5px] text-ink-faint">
                Nothing is paid until you approve the price in the Terminal.
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
