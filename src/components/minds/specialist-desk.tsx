"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Package,
  Globe,
  Wallet,
  Building2,
  CloudLightning,
  Plane,
  FileText,
  PackageX,
  Star,
  ScrollText,
  LoaderCircle,
  ShieldCheck,
  TriangleAlert,
  CircleMinus,
  Quote,
} from "lucide-react";

import { SPECIALISTS, specialistByKey, type SpecialistSpec } from "@/lib/minds/specialists";

/**
 * The one specialist desk — ten deterministic verifiers, one soft surface.
 *
 * Every specialist is a free miner route on this deployment; the desk renders
 * exactly what the miner said: its verdict banner, its scored fields, its own
 * answer sentence, the provenance, and the boundary of what it does not
 * claim. No interpretation is added on top of the miner's words.
 */

const ICONS = {
  package: Package,
  globe: Globe,
  wallet: Wallet,
  building: Building2,
  hazard: CloudLightning,
  plane: Plane,
  filing: FileText,
  recall: PackageX,
  star: Star,
  patent: ScrollText,
} as const;

type Tone = "ok" | "found" | "negative" | "unavailable" | "error";

const TONE_STYLE: Record<Tone, { chip: string; label: string; Icon: typeof ShieldCheck; word: string }> = {
  ok: { chip: "border-teal/35 bg-teal/10 text-teal", label: "text-teal", Icon: ShieldCheck, word: "verified" },
  found: { chip: "border-amber/40 bg-amber/10 text-amber-deep", label: "text-amber-deep", Icon: TriangleAlert, word: "found" },
  negative: { chip: "border-edge bg-panel-3 text-ink-soft", label: "text-ink-soft", Icon: CircleMinus, word: "clear" },
  unavailable: { chip: "border-edge bg-panel-3 text-ink-faint", label: "text-ink-faint", Icon: CircleMinus, word: "unavailable" },
  error: { chip: "border-risk/40 bg-risk/10 text-risk", label: "text-risk", Icon: TriangleAlert, word: "upstream error" },
};

const NEGATIVE_VERDICTS = new Set(["no_hazard_found", "no_recalls_found", "clear", "no_mapped_feature", "not_currently_observed", "package_not_found", "app_not_found", "patent_not_found", "company_not_found", "unregistered"]);
const POSITIVE_VERDICTS = new Set(["hazard_observed", "recalls_found", "sanctions_match", "possible_match", "blocklisted"]);
const UNAVAILABLE_VERDICTS = new Set(["cannot_verify", "upstream_unconfigured", "upstream_blocked", "ecosystem_unsupported"]);

function toneOf(verdict: string): Tone {
  if (POSITIVE_VERDICTS.has(verdict)) return "found";
  if (NEGATIVE_VERDICTS.has(verdict)) return "negative";
  if (UNAVAILABLE_VERDICTS.has(verdict)) return "unavailable";
  if (verdict === "upstream_error") return "error";
  return "ok";
}

function fieldLabel(key: string): string {
  return key.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

function renderValue(v: unknown): string {
  if (v === null || v === undefined) return "—";
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (typeof v === "number") return String(v);
  if (typeof v === "string") return v.length > 220 ? `${v.slice(0, 220)}…` : v;
  if (Array.isArray(v)) {
    if (v.length === 0) return "none";
    return v
      .slice(0, 6)
      .map((item) => (typeof item === "object" ? "" : String(item)))
      .filter(Boolean)
      .join(" · ");
  }
  return "";
}

interface ResultState {
  status: "idle" | "loading" | "done" | "failed";
  data?: Record<string, unknown>;
  error?: string;
}

export function SpecialistDesk({ initialKey }: { initialKey: string | null }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [selected, setSelected] = useState<SpecialistSpec>(specialistByKey(initialKey) ?? SPECIALISTS[0]);
  const [form, setForm] = useState<Record<string, string>>({});
  const [result, setResult] = useState<ResultState>({ status: "idle" });

  // Keep the URL shareable without a navigation.
  useEffect(() => {
    const params = new URLSearchParams(Array.from(searchParams.entries()));
    if (params.get("s") !== selected.key) {
      params.set("s", selected.key);
      window.history.replaceState(null, "", `?${params.toString()}`);
    }
  }, [selected, searchParams]);

  const select = useCallback((spec: SpecialistSpec) => {
    setSelected(spec);
    setForm({});
    setResult({ status: "idle" });
  }, []);

  const loadExample = useCallback(
    (fill: Record<string, string>) => {
      setForm(fill);
      setResult({ status: "idle" });
    },
    [],
  );

  const run = useCallback(async () => {
    const spec = selected;
    const primary = spec.params.find((p) => p.required);
    if (primary && !form[primary.name]?.trim()) return;
    setResult({ status: "loading" });
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(form)) {
      if (v?.trim()) qs.set(k, v.trim());
    }
    qs.set("query", Object.entries(form).find(([k]) => spec.params.find((p) => p.name === k)?.required)?.[1] ?? "");
    try {
      const res = await fetch(`/api/miner/${spec.slug}?${qs.toString()}`, { cache: "no-store" });
      const data = (await res.json()) as Record<string, unknown>;
      if (typeof data.verdict !== "string") throw new Error("the miner returned no verdict");
      setResult({ status: "done", data });
    } catch (err) {
      setResult({ status: "failed", error: err instanceof Error ? err.message : "the desk could not read the miner's answer" });
    }
  }, [form, selected]);

  const verdict = useMemo(() => (typeof result.data?.verdict === "string" ? result.data.verdict : null), [result]);

  return (
    <div className="mt-8">
      {/* The ten specialists — one row, horizontally scrollable on phones */}
      <nav aria-label="Specialists" className="-mx-4 flex snap-x gap-2 overflow-x-auto px-4 pb-2 sm:mx-0 sm:flex-wrap sm:px-0">
        {SPECIALISTS.map((spec) => {
          const Icon = ICONS[spec.icon];
          const active = spec.key === selected.key;
          return (
            <button
              key={spec.key}
              type="button"
              onClick={() => select(spec)}
              aria-pressed={active}
              className={`flex shrink-0 snap-start items-center gap-2 rounded-full border px-3.5 py-2 text-[12.5px] transition-all duration-150 ${
                active ? "border-teal/50 bg-teal/10 font-medium text-teal" : "border-edge bg-panel-2 text-ink-soft hover:border-edge-strong hover:text-ink"
              }`}
            >
              <Icon size={14} aria-hidden className={active ? "text-teal" : "text-ink-faint"} />
              {spec.name}
            </button>
          );
        })}
      </nav>

      {/* Header of the selected specialist */}
      <header className="mt-6 border-b border-edge pb-5">
        <p className="x-label !text-[11px]">{selected.domain.toUpperCase()} · {selected.intent}</p>
        <h2 className="x-display-2 mt-2 text-ink">{selected.name}</h2>
        <p className="mt-1.5 max-w-[70ch] text-[13px] leading-relaxed text-ink-soft">{selected.tagline}</p>
        <p className="mt-2 max-w-[75ch] text-[12.5px] leading-relaxed text-ink-faint">{selected.description}</p>
      </header>

      <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,340px)_minmax(0,1fr)]">
        {/* Form */}
        <section aria-label="Inputs" className="rounded-2xl border border-edge bg-panel p-4 sm:p-5">
          <p className="x-label !text-[11px]">ASK THE SPECIALIST — FREE</p>
          <div className="mt-3 space-y-3.5">
            {selected.params.map((p) => (
              <label key={p.name} className="block">
                <span className="text-[11px] uppercase tracking-wider text-ink-faint">{p.label}</span>
                <input
                  value={form[p.name] ?? ""}
                  onChange={(e) => setForm((f) => ({ ...f, [p.name]: e.target.value }))}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void run();
                  }}
                  placeholder={p.placeholder}
                  inputMode={p.name === "date" ? "numeric" : undefined}
                  className="mt-1 w-full rounded-lg border border-edge bg-panel-2 px-3 py-2 text-[13px] text-ink placeholder:text-ink-faint focus:border-teal/50 focus:outline-none"
                />
                {p.hint && <span className="mt-1 block text-[10.5px] text-ink-faint">{p.hint}</span>}
              </label>
            ))}
          </div>
          <button
            type="button"
            onClick={() => void run()}
            disabled={result.status === "loading" || selected.params.some((p) => p.required && !form[p.name]?.trim())}
            className="btn-primary mt-4 w-full !min-h-10 disabled:opacity-50"
          >
            {result.status === "loading" ? (
              <>
                <LoaderCircle size={13} aria-hidden className="motion-safe:animate-spin" /> Asking the specialist…
              </>
            ) : (
              "Verify — free, no payment"
            )}
          </button>

          {/* Examples */}
          {selected.examples.length > 0 && (
            <div className="mt-4 border-t border-edge pt-3">
              <p className="text-[10.5px] uppercase tracking-wider text-ink-faint">Try one</p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {selected.examples.map((ex) => (
                  <button
                    key={ex.label}
                    type="button"
                    onClick={() => loadExample(ex.fill)}
                    className="rounded-md border border-edge bg-panel-2 px-2.5 py-1 text-[11.5px] text-ink-soft transition-colors hover:border-edge-strong hover:text-ink"
                  >
                    {ex.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          <p className="mt-4 border-t border-edge pt-3 text-[11px] leading-relaxed text-ink-faint">{selected.boundary}</p>
        </section>

        {/* Result */}
        <section aria-label="Result" aria-live="polite" className="min-w-0">
          {result.status === "idle" && (
            <div className="rounded-2xl border border-dashed border-edge bg-panel/50 px-5 py-10 text-center">
              <p className="text-[12.5px] text-ink-faint">
                Pick a specialist, fill the form (or tap an example), and the verdict lands here with its scored fields and provenance.
              </p>
            </div>
          )}

          {result.status === "loading" && (
            <div className="animate-pulse rounded-2xl border border-edge bg-panel p-5">
              <div className="h-5 w-36 rounded bg-panel-3" />
              <div className="mt-4 space-y-2.5">
                {selected.scoredFields.map((f) => (
                  <div key={f} className="h-9 rounded-lg bg-panel-2" />
                ))}
              </div>
            </div>
          )}

          {result.status === "failed" && (
            <div className="rounded-2xl border border-risk/40 bg-risk/5 p-5">
              <p className="text-[13px] text-risk">The desk could not complete the check: {result.error}</p>
            </div>
          )}

          {result.status === "done" && result.data && (
            <div className="space-y-4">
              {/* Verdict banner */}
              <div className={`flex flex-wrap items-center gap-2.5 rounded-2xl border px-4 py-3.5 ${TONE_STYLE[toneOf(verdict!)].chip}`}>
                {(() => {
                  const T = TONE_STYLE[toneOf(verdict!)];
                  return (
                    <>
                      <T.Icon size={15} aria-hidden />
                      <p className="text-[13px] font-semibold">{T.word}</p>
                      <p className="text-[12px] opacity-80">verdict: <span className="tabular">{verdict}</span></p>
                      <p className="ml-auto tabular text-[11.5px] opacity-80">
                        confidence {typeof result.data.confidence === "number" ? result.data.confidence.toFixed(2) : "—"}
                      </p>
                    </>
                  );
                })()}
              </div>

              {/* The miner's own answer sentence — every verdict speaks:
                  when a branch ships no answer string, the reason IS the
                  miner's sentence, so it stands in the quote box rather
                  than leaving an empty result card. */}
              {(typeof result.data.answer === "string" || typeof result.data.reason === "string") && (
                <div className="flex gap-2.5 rounded-2xl border border-edge bg-panel px-4 py-3.5">
                  <Quote size={14} aria-hidden className="mt-0.5 shrink-0 text-ink-faint" />
                  <p className="text-[13px] leading-relaxed text-ink">
                    {typeof result.data.answer === "string" ? result.data.answer : String(result.data.reason ?? "")}
                  </p>
                </div>
              )}

              {/* Scored fields first, then the rest */}
              <div className="rounded-2xl border border-edge bg-panel p-4 sm:p-5">
                <p className="x-label !text-[11px]">SCORED FIELDS</p>
                <dl className="mt-3 grid gap-x-6 gap-y-2.5 sm:grid-cols-2">
                  {selected.scoredFields.map((f) => (
                    <div key={f} className="flex items-baseline justify-between gap-3 border-b border-edge/60 pb-2">
                      <dt className="text-[11.5px] text-ink-faint">{fieldLabel(f)}</dt>
                      <dd className={`tabular min-w-0 truncate text-[12.5px] ${result.data?.[f] !== null && result.data?.[f] !== undefined ? "font-medium text-ink" : "text-ink-faint"}`}>
                        {renderValue(result.data?.[f])}
                      </dd>
                    </div>
                  ))}
                </dl>
                {result.data?.vulnerability_ids instanceof Array && result.data.vulnerability_ids.length > 0 && (
                  <p className="mt-2 break-words text-[11.5px] text-ink-soft">Vulnerability ids: {renderValue(result.data.vulnerability_ids)}</p>
                )}
                {result.data?.recalls instanceof Array && result.data.recalls.length > 0 && (
                  <ul className="mt-3 space-y-2">
                    {(result.data.recalls as Record<string, unknown>[]).slice(0, 3).map((r, i) => (
                      <li key={i} className="rounded-lg bg-panel-2 px-3 py-2 text-[11.5px] leading-relaxed text-ink-soft">
                        <span className="font-medium text-ink">{String(r.product ?? "record")}</span>
                        {r.reason ? ` — ${String(r.reason)}` : ""}
                        {r.recall_date ? ` (${String(r.recall_date)})` : ""}
                        {r.classification ? ` · ${String(r.classification)}` : ""}
                      </li>
                    ))}
                  </ul>
                )}
                {result.data?.recent_forms instanceof Array && result.data.recent_forms.length > 0 && (
                  <ul className="mt-3 space-y-1.5">
                    {(result.data.recent_forms as Record<string, unknown>[]).slice(0, 5).map((r, i) => (
                      <li key={i} className="flex items-baseline justify-between gap-3 text-[11.5px] text-ink-soft">
                        <span className="tabular font-medium text-ink">{String(r.form)}</span>
                        <span className="tabular text-ink-faint">{String(r.date)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {/* The full field set, collapsed */}
              <details className="rounded-2xl border border-edge bg-panel px-4 py-3">
                <summary className="cursor-pointer text-[12px] text-ink-faint transition-colors hover:text-ink-soft">Every field the miner returned</summary>
                <dl className="mt-3 space-y-1.5">
                  {Object.entries(result.data)
                    .filter(([k]) => !["answer", "reason", "confidence", "verdict", ...selected.scoredFields].includes(k))
                    .map(([k, v]) => (
                      <div key={k} className="flex items-baseline justify-between gap-3 border-b border-edge/40 pb-1.5">
                        <dt className="shrink-0 text-[11px] text-ink-faint">{fieldLabel(k)}</dt>
                        <dd className="min-w-0 break-words text-right text-[11.5px] text-ink-soft">{renderValue(v) || "—"}</dd>
                      </div>
                    ))}
                </dl>
              </details>

              {/* Provenance + the miner's reason */}
              <div className="rounded-2xl border border-edge bg-panel-2 px-4 py-3.5">
                <p className="text-[11px] leading-relaxed text-ink-faint">
                  Source: <span className="text-ink-soft">{String(result.data.source ?? "—")}</span>
                  {typeof result.data.retrieved_at === "string" ? ` · read at ${result.data.retrieved_at}` : ""}
                </p>
                {typeof result.data.reason === "string" && (
                  <p className="mt-1.5 text-[11.5px] leading-relaxed text-ink-soft">{result.data.reason}</p>
                )}
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
