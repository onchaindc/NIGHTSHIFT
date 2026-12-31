import type { Metadata } from "next";
import Link from "next/link";
import {
  ArrowRight,
  ArrowUpRight,
  CircleAlert,
  Coins,
  FlaskConical,
  Globe2,
  Landmark,
  Search,
  ShieldAlert,
  Trophy,
  type LucideIcon,
} from "lucide-react";

import { NetworkBadge } from "@/components/explorer/network-badge";
import { LiveAnswerSpotlight, type SpotlightSlide } from "@/components/overview/live-spotlight";
import {
  fetchIntents,
  fetchLiveOffer,
  fetchMiners,
  type LiveChallengeOffer,
  type NetworkIntent,
  type NetworkMiner,
} from "@/lib/explorer/network";
import { NETWORK_DIRECTORIES } from "@/lib/explorer/nav";
import {
  ANSWER_DESKS,
  loadLiveAnswers,
  loadRecentAnswers,
  matchQuestionIntent,
  rankMinersForIntent,
  scoreGap,
  shortIntent,
  summarizeMinerScores,
  usdFromMicros,
  type AnswerDesk,
  type LiveAnswer,
  type MinerAnswer,
  type RankedMiner,
  type RecentAnswer,
  type ScoreTapeEntry,
} from "@/lib/overview/answer-board";

export const metadata: Metadata = {
  title: "Overview",
  description:
    "The live Answer Board for the NIGHTSHIFT network: real questions answered by working miners, the scoreboard behind each kind of question, and the live price of an ask.",
};

export const dynamic = "force-dynamic";

const DESK_ICONS: Record<AnswerDesk["key"], LucideIcon> = {
  sports: Trophy,
  crypto: Coins,
  companies: Landmark,
  infrastructure: Globe2,
  security: ShieldAlert,
  research: FlaskConical,
};

function asObject(value: unknown): MinerAnswer | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as MinerAnswer) : null;
}

function textOf(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function numOf(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function compactUsd(value: number): string {
  if (value >= 1_000_000_000) return `$${(value / 1_000_000_000).toFixed(2)}B`;
  if (value >= 1_000_000) return `$${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `$${Math.round(value / 1_000)}K`;
  return `$${Math.round(value).toLocaleString("en-US")}`;
}

function timeUtc(value: string | null | undefined): string | null {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" })} UTC`;
}

function stampUtc(value: string | null | undefined): string {
  if (!value) return "time not published";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return `${d.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })} ${d.toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
  })} UTC`;
}

function gameTime(value: string | null | undefined): string | null {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return `${d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })} ${d.toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
  })} UTC`;
}

function claimedAnswer(answer: LiveAnswer): boolean {
  if (!answer.ok || !answer.data) return false;
  const verdict = textOf(answer.data.verdict);
  return answer.data.available !== false && verdict !== "upstream_error" && verdict !== "lookup_failed";
}

function terminalHref(intent: string, question?: string, miner?: string): string {
  const qs = new URLSearchParams();
  if (intent) qs.set("intent", intent);
  if (question) qs.set("q", question);
  if (miner) qs.set("miner", miner);
  return `/terminal?${qs.toString()}`;
}

const BAND_TONES: Record<string, string> = {
  perfect: "bg-[#6ee7d3]",
  high: "bg-[#f4b266]",
  mid: "bg-[#f4f0e8]/60",
  low: "bg-[#f4f0e8]/30",
  zero: "bg-[#f4f0e8]/12",
};

function ScoreTapeGroup({ items, duplicate = false }: { items: ScoreTapeEntry[]; duplicate?: boolean }) {
  return (
    <ul
      className={`flex shrink-0 items-center gap-6 pr-6 ${duplicate ? "x-score-tape-dup" : ""}`}
      aria-hidden={duplicate || undefined}
    >
      {items.map((entry, index) => (
        <li key={`${entry.intent}-${entry.minerSlug}-${index}`} className="inline-flex items-center gap-2 whitespace-nowrap text-[11.5px]">
          <span className="tabular font-semibold text-[#6ee7d3]">{entry.score.toFixed(3)}</span>
          <span className="text-white/80">{entry.label}</span>
          <span className="text-white/40">{entry.minerName}</span>
        </li>
      ))}
    </ul>
  );
}

/* ------------------------------------------------------------------ */
/* Live answer card body                                               */
/* ------------------------------------------------------------------ */

function NoAnswer({
  heading,
  detail,
  verdict,
  source,
}: {
  heading: string;
  detail: string;
  verdict?: string | null;
  source?: string | null;
}) {
  return (
    <div className="rounded-xl border border-amber/40 bg-amber-soft/40 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="x-label">NO ANSWER CLAIMED</p>
        {verdict && (
          <span className="rounded-[6px] border border-amber/40 bg-panel/60 px-2 py-0.5 text-[10.5px] text-amber-deep">
            {verdict.replaceAll("_", " ")}
          </span>
        )}
      </div>
      <p className="mt-2 text-[13.5px] font-medium leading-snug text-ink">{heading}</p>
      <p className="mt-1.5 line-clamp-4 text-[12px] leading-relaxed text-ink-soft">{detail}</p>
      {source && <p className="mt-2 text-[10.5px] text-ink-faint">Source: {source}</p>}
    </div>
  );
}

function CardBody({ answer }: { answer: LiveAnswer }) {
  if (!answer.ok || !answer.data) {
    return (
      <NoAnswer
        heading="This miner could not be read just now"
        detail="The live call failed or timed out. No answer is shown in its place — reload to try again."
        source={answer.error}
      />
    );
  }
  const data = answer.data;
  const verdict = textOf(data.verdict);
  if (data.available === false || verdict === "upstream_error" || verdict === "lookup_failed") {
    return (
      <NoAnswer
        heading="The miner declined to claim an answer"
        detail={textOf(data.reason) ?? textOf(data.answer) ?? "No reason was published."}
        verdict={verdict}
        source={textOf(data.source)}
      />
    );
  }

  if (answer.desk.key === "sports") {
    const home = textOf(data.home_team);
    const away = textOf(data.away_team);
    const homeScore = numOf(data.home_score);
    const awayScore = numOf(data.away_score);
    const league = textOf(data.league);
    const status = textOf(data.status);
    const winner = textOf(data.winner);
    const when = gameTime(textOf(data.game_time));
    const venue = textOf(data.venue);
    if (!home || !away) {
      return (
        <p className="line-clamp-5 text-[13.5px] leading-relaxed text-ink-soft">
          {textOf(data.answer) ?? textOf(data.reason) ?? "No game found."}
        </p>
      );
    }
    const scoreKnown = homeScore !== null && awayScore !== null;
    return (
      <div className="rounded-xl border border-edge bg-panel-2 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="x-label">{league ?? "Sports score"}</p>
          {status && (
            <span className="rounded-[6px] border border-edge bg-panel px-2 py-0.5 text-[10.5px] text-ink-soft">
              {status}
            </span>
          )}
        </div>
        <div className="mt-4 grid grid-cols-[1fr_auto_1fr] items-center gap-2">
          <div className="min-w-0 text-right">
            <p className="text-[10px] uppercase tracking-wide text-ink-faint">Away</p>
            <p className="mt-0.5 break-words text-[14px] font-semibold leading-snug text-ink">{away}</p>
          </div>
          <div className="tabular shrink-0 text-center text-[27px] font-semibold leading-none text-ink">
            {scoreKnown ? `${awayScore} – ${homeScore}` : "vs"}
          </div>
          <div className="min-w-0">
            <p className="text-[10px] uppercase tracking-wide text-ink-faint">Home</p>
            <p className="mt-0.5 break-words text-[14px] font-semibold leading-snug text-ink">{home}</p>
          </div>
        </div>
        {winner && <p className="mt-3 text-center text-[12px] font-medium text-teal">Winner: {winner}</p>}
        {(when || venue) && (
          <p className="mt-2 text-center text-[11px] text-ink-faint">
            {when}
            {when && venue ? " · " : ""}
            {venue}
          </p>
        )}
      </div>
    );
  }

  if (answer.desk.key === "crypto") {
    const tvl = numOf(data.tvl_usd);
    const protocol = textOf(data.protocol) ?? "Protocol";
    const category = textOf(data.category);
    const chains = Array.isArray(data.chains) ? data.chains.filter((c): c is string => typeof c === "string") : [];
    return (
      <div>
        <p className="tabular text-[34px] font-semibold leading-none tracking-tight text-ink">
          {tvl !== null ? compactUsd(tvl) : "—"}
        </p>
        <p className="mt-2.5 text-[13.5px] font-medium text-ink">
          {protocol}
          {category ? ` · ${category}` : ""}
        </p>
        <p className="mt-1 text-[12px] leading-relaxed text-ink-faint">
          Total value locked, read live from DefiLlama
          {chains.length > 0 ? ` across ${chains.length} chains` : ""}.
        </p>
      </div>
    );
  }

  if (answer.desk.key === "companies") {
    const name = textOf(data.entity_name) ?? textOf(data.legal_name) ?? answer.desk.question;
    const active = data.active === true;
    const activeBasis = textOf(data.active_basis);
    const id = textOf(data.registry_id) ?? textOf(data.registration_id);
    const registry = textOf(data.registry_source) ?? textOf(data.source);
    const jurisdiction = textOf(data.jurisdiction);
    return (
      <div>
        <p className="text-[22px] font-semibold leading-tight tracking-tight text-ink">{name}</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <span className={active ? "x-tag x-tag-teal" : "x-tag x-tag-amber"}>
            <span aria-hidden className="x-dot" />
            {active ? "Active SEC registrant" : "Active status not confirmed"}
          </span>
          {jurisdiction && <span className="x-tag">{jurisdiction}</span>}
        </div>
        <p className="mt-3 text-[12px] leading-relaxed text-ink-faint">
          {id ? `Registry id ${id}` : "Registry id not published"}
          {registry ? ` · ${registry}` : ""}
        </p>
        {activeBasis && <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-ink-faint">{activeBasis}</p>}
      </div>
    );
  }

  if (answer.desk.key === "infrastructure") {
    const country = textOf(data.country) ?? textOf(data.country_code) ?? "Unknown location";
    const city = textOf(data.city);
    const region = textOf(data.region);
    const org = textOf(data.org);
    const asn = numOf(data.asn);
    const lat = numOf(data.latitude);
    const lon = numOf(data.longitude);
    const ip = textOf(data.ip);
    const place = [city, region].filter(Boolean).join(", ");
    return (
      <div>
        <p className="text-[26px] font-semibold leading-tight tracking-tight text-ink">{country}</p>
        {place && <p className="mt-1 text-[13px] text-ink-soft">{place}</p>}
        <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 text-[11.5px]">
          {ip && (
            <div>
              <dt className="text-ink-faint">Address</dt>
              <dd className="tabular mt-0.5 text-ink">{ip}</dd>
            </div>
          )}
          {asn !== null && (
            <div>
              <dt className="text-ink-faint">Network</dt>
              <dd className="mt-0.5 break-words text-ink">
                <span className="tabular">AS{asn}</span>
                {org ? ` · ${org}` : ""}
              </dd>
            </div>
          )}
          {lat !== null && lon !== null && (
            <div className="col-span-2">
              <dt className="text-ink-faint">Coordinates</dt>
              <dd className="tabular mt-0.5 text-ink">
                {lat}, {lon}
              </dd>
            </div>
          )}
        </dl>
        <p className="mt-3 text-[11px] leading-relaxed text-ink-faint">Approximate location of the address block, not a device.</p>
      </div>
    );
  }

  if (answer.desk.key === "security") {
    const score = numOf(data.score) ?? numOf(data.cvss_score);
    const severity = textOf(data.severity);
    const id = textOf(data.id) ?? "CVE";
    const description = textOf(data.description);
    return (
      <div>
        <div className="flex flex-wrap items-end gap-x-3 gap-y-1">
          <span className="tabular text-[34px] font-semibold leading-none tracking-tight text-ink">
            {score !== null ? score.toFixed(1) : "—"}
          </span>
          {severity && <span className="x-tag x-tag-risk">{severity}</span>}
        </div>
        <p className="tabular mt-2.5 text-[12.5px] font-medium text-ink">{id} · CVSS v3.1 base score</p>
        {description && <p className="mt-2 line-clamp-3 text-[12px] leading-relaxed text-ink-soft">{description}</p>}
      </div>
    );
  }

  // Research
  const results = Array.isArray(data.results) ? data.results : [];
  const top = asObject(results[0]);
  const title = top ? textOf(top.title) : null;
  if (title && top) {
    const total = numOf(data.total_matches) ?? numOf(data.count) ?? numOf(data.result_count);
    const year = numOf(top.year);
    const venue = textOf(top.venue);
    const citations = numOf(top.citations);
    const meta = [year ?? null, venue, citations !== null ? `${citations.toLocaleString()} citations` : null].filter(Boolean).join(" · ");
    return (
      <div>
        <p className="x-label">{total !== null ? `${total} indexed paper${total === 1 ? "" : "s"}` : "Indexed papers"}</p>
        <p className="mt-2 text-[14.5px] font-medium leading-snug text-ink">{title}</p>
        {meta && <p className="mt-2 text-[11.5px] text-ink-faint">{meta}</p>}
      </div>
    );
  }
  return (
    <p className="line-clamp-5 text-[13.5px] leading-relaxed text-ink-soft">
      {textOf(data.answer) ?? "The miner returned no readable answer."}
    </p>
  );
}

/* ------------------------------------------------------------------ */
/* Page                                                                */
/* ------------------------------------------------------------------ */

export default async function OverviewPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const { q = "" } = await searchParams;
  const qTrim = q.trim().slice(0, 300);

  const [minersResult, intentsResult, offerResult, liveAnswers, recentResult] = await Promise.all([
    fetchMiners(),
    fetchIntents(),
    fetchLiveOffer(),
    loadLiveAnswers(),
    loadRecentAnswers(),
  ]);

  const miners: NetworkMiner[] | null = minersResult.status === "ok" ? minersResult.payload : null;
  const intents: NetworkIntent[] | null = intentsResult.status === "ok" ? intentsResult.payload : null;
  const offer: LiveChallengeOffer | null = offerResult.status === "ok" ? offerResult.payload : null;

  const allLive = minersResult.status === "ok" && intentsResult.status === "ok";
  const minerCount = miners ? miners.length : null;
  const intentCount = intents ? intents.filter((i) => i.canonical).length : null;
  const livePrice = offer ? usdFromMicros(Number(offer.amount)) : null;

  const questionMatch = qTrim && intents ? matchQuestionIntent(qTrim, intents) : null;
  const questionRanked = questionMatch && miners ? rankMinersForIntent(miners, questionMatch.intent.intent_name ?? questionMatch.intent.intent_id) : [];
  const questionTop = questionRanked[0] ?? null;
  const questionPrice = livePrice ?? usdFromMicros(questionTop?.miner.min_price_usdc);

  const leaders =
    miners !== null
      ? ANSWER_DESKS.map((desk) => {
          const intent = intents?.find(
            (i) => (i.intent_name ?? i.intent_id).toUpperCase() === desk.intent || i.intent_id.toUpperCase() === desk.intent,
          );
          const ranked = rankMinersForIntent(miners, desk.intent);
          return {
            desk,
            label: intent ? shortIntent(intent.intent_name ?? intent.intent_id) : shortIntent(desk.intent),
            serving: intent?.miner_count ?? ranked.length,
            top: ranked[0] ?? null,
            second: ranked[1] ?? null,
          };
        })
      : null;

  // Every score the catalog publishes, not just the six sample desks. The
  // board uses this for the score field and the top-score tape.
  const scoreSummary = miners ? summarizeMinerScores(miners) : null;
  const loadedAt = timeUtc(new Date().toISOString());

  const spotlightSlides: SpotlightSlide[] = liveAnswers.map((answer) => {
    const deskMiner = miners?.find((m) => m.slug === answer.desk.minerSlug) ?? null;
    const deskRank = deskMiner ? rankMinersForIntent([deskMiner], answer.desk.intent)[0] ?? null : null;
    const data = answer.ok ? answer.data : null;
    const retrieved = timeUtc(textOf(data?.retrieved_at) ?? textOf(data?.as_of));
    const checked = timeUtc(answer.checkedAt);
    const source = data ? textOf(data.source) : null;
    return {
      key: answer.desk.key,
      label: answer.desk.label,
      question: answer.desk.question,
      claimed: claimedAnswer(answer),
      minerName: deskMiner?.name ?? null,
      minerSlug: deskMiner?.slug ?? null,
      minerScore: deskRank?.score !== null && deskRank?.score !== undefined ? deskRank.score.toFixed(2) : null,
      price: livePrice ?? usdFromMicros(deskMiner?.min_price_usdc),
      timestamp: retrieved ?? checked,
      source,
      terminalHref: terminalHref(answer.desk.intent, answer.desk.question),
      routeHref: `/intents/${encodeURIComponent(answer.desk.intent)}`,
      body: <CardBody answer={answer} />,
    };
  });

  return (
    <div>
      {/* The board: live answers, the full score field and the route console */}
      <section className="relative overflow-hidden border-b border-edge bg-[#171612] text-[#f4f0e8]">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 opacity-70"
          style={{
            backgroundImage:
              "linear-gradient(rgba(244,240,232,0.045) 1px, transparent 1px), linear-gradient(90deg, rgba(244,240,232,0.045) 1px, transparent 1px)",
            backgroundSize: "48px 48px",
            maskImage: "linear-gradient(to bottom, black, transparent 82%)",
            WebkitMaskImage: "linear-gradient(to bottom, black, transparent 82%)",
          }}
        />
        <div className="relative mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-10">
          <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3 border-b border-white/10 pb-5">
            <div className="min-w-0">
              <p className="text-[10.5px] font-semibold uppercase tracking-[0.2em] text-white/40">
                NIGHTSHIFT / Live network
              </p>
              <h1 className="x-serif mt-1.5 text-[36px] leading-[1.02] tracking-[-0.02em] text-[#f4f0e8] sm:text-[48px]">
                The Answer Board
              </h1>
              <p className="mt-2 max-w-[62ch] text-[13px] leading-relaxed text-white/55">
                Real answers from working miners, the full score field behind them, and one live route to ask your own
                question.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="tabular text-[10.5px] text-white/40">{loadedAt ? `read ${loadedAt}` : "read live"}</span>
              <NetworkBadge live={allLive} />
            </div>
          </div>

          {scoreSummary && scoreSummary.tape.length > 0 && (
            <div className="x-score-tape-wrap mt-4 overflow-hidden border-b border-white/10 pb-3">
              <div className="flex items-center gap-4">
                <p className="x-label shrink-0 !text-[#f4b266]">TOP SCORES · ALL MINERS</p>
                <div className="x-score-tape-mask min-w-0 flex-1 overflow-hidden">
                  <div className="x-score-tape flex w-max">
                    <ScoreTapeGroup items={scoreSummary.tape} />
                    <ScoreTapeGroup items={scoreSummary.tape} duplicate />
                  </div>
                </div>
              </div>
            </div>
          )}

          <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,0.95fr)] lg:gap-8">
            <LiveAnswerSpotlight slides={spotlightSlides} />

            <aside className="min-w-0 self-start border border-white/10 bg-white/[0.035] p-5 sm:p-6">
              <div className="flex items-center justify-between gap-2">
                <p className="x-label !text-[#f4b266]">ALL MINER SCORES</p>
                <span className="tabular inline-flex items-center gap-1.5 text-[10.5px] text-[#6ee7d3]">
                  <span aria-hidden className="x-live-dot h-1.5 w-1.5 rounded-full bg-[#6ee7d3]" />
                  read live
                </span>
              </div>

              {scoreSummary ? (
                <>
                  <div className="mt-4 grid grid-cols-2 gap-x-4 gap-y-4">
                    <div>
                      <p className="tabular text-[30px] font-semibold leading-none text-[#f4f0e8]">
                        {scoreSummary.scoredMiners.toLocaleString()}
                      </p>
                      <p className="mt-1.5 text-[11px] leading-snug text-white/50">
                        miners with a score
                        <br />
                        of {scoreSummary.totalMiners.toLocaleString()} in the catalog
                      </p>
                    </div>
                    <div>
                      <p className="tabular text-[30px] font-semibold leading-none text-[#f4f0e8]">
                        {scoreSummary.scoreRows.toLocaleString()}
                      </p>
                      <p className="mt-1.5 text-[11px] leading-snug text-white/50">
                        score rows across
                        <br />
                        {scoreSummary.scoredIntents.toLocaleString()} question types
                      </p>
                    </div>
                    <div>
                      <p className="tabular text-[22px] font-semibold leading-none text-[#f4f0e8]">
                        {scoreSummary.perfectRows.toLocaleString()}
                      </p>
                      <p className="mt-1.5 text-[11px] leading-snug text-white/50">
                        perfect 1.000 scores
                        <br />
                        from {scoreSummary.perfectMiners.toLocaleString()} miners
                      </p>
                    </div>
                    <div>
                      <p className="tabular text-[22px] font-semibold leading-none text-[#f4f0e8]">
                        {scoreSummary.unscoredMiners.toLocaleString()}
                      </p>
                      <p className="mt-1.5 text-[11px] leading-snug text-white/50">
                        miners not scored yet
                        <br />
                        shown as unranked
                      </p>
                    </div>
                  </div>

                  <div className="mt-5">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
                      <p className="text-[11px] text-white/50">Where every score sits</p>
                      <span className="tabular text-[10px] text-white/35">
                        latest epoch {scoreSummary.latestEpoch ?? "—"}
                      </span>
                    </div>
                    <div
                      role="img"
                      aria-label={`Score bands: ${scoreSummary.bands.map((b) => `${b.label}: ${b.count}`).join(", ")}`}
                      className="mt-2 flex h-2 overflow-hidden rounded-full bg-white/10"
                    >
                      {scoreSummary.bands.map((band) => (
                        <span
                          key={band.key}
                          className={BAND_TONES[band.key] ?? "bg-white/20"}
                          style={{ width: `${scoreSummary.scoreRows > 0 ? (band.count / scoreSummary.scoreRows) * 100 : 0}%` }}
                        />
                      ))}
                    </div>
                    <ul className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1.5">
                      {scoreSummary.bands.map((band) => (
                        <li key={band.key} className="flex items-center justify-between gap-2 text-[10.5px]">
                          <span className="inline-flex items-center gap-1.5 text-white/55">
                            <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${BAND_TONES[band.key] ?? "bg-white/20"}`} />
                            {band.range}
                          </span>
                          <span className="tabular text-white/80">{band.count.toLocaleString()}</span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  {scoreSummary.widest && (
                    <p className="mt-4 border-t border-white/10 pt-3 text-[11px] leading-relaxed text-white/45">
                      Widest coverage:{" "}
                      <Link
                        href={`/miners/${scoreSummary.widest.slug}`}
                        className="text-white/80 underline decoration-white/25 underline-offset-2 hover:text-white"
                      >
                        {scoreSummary.widest.name}
                      </Link>{" "}
                      — {scoreSummary.widest.scored.toLocaleString()} scored question types.
                    </p>
                  )}
                </>
              ) : (
                <p className="mt-4 rounded-lg border border-[#f4b266]/30 bg-[#f4b266]/10 p-3 text-[12px] leading-relaxed text-[#f4b266]">
                  The miner catalog could not be read just now. Scores are shown as unavailable, not as zero.
                </p>
              )}
            </aside>
          </div>

          <div className="mt-8 border-t border-white/10 pt-6">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1.5">
              <p className="x-label !text-[#f4b266]">ASK A REAL QUESTION</p>
              <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px] text-white/45">
                <span>
                  <strong className="tabular font-semibold text-white/80">
                    {minerCount !== null ? minerCount.toLocaleString() : "—"}
                  </strong>{" "}
                  miners
                </span>
                <span>
                  <strong className="tabular font-semibold text-white/80">
                    {intentCount !== null ? intentCount.toLocaleString() : "—"}
                  </strong>{" "}
                  question types
                </span>
                <span>
                  <strong className="tabular font-semibold text-white/80">{livePrice ?? "—"}</strong> per ask
                </span>
                <Link href="/terminal" className="inline-flex items-center gap-1 font-medium text-[#6ee7d3] hover:text-white">
                  Open the Terminal
                  <ArrowRight size={12} aria-hidden />
                </Link>
              </p>
            </div>

            <form
              action="/overview"
              method="GET"
              role="search"
              aria-label="Ask the network"
              className="mt-3 flex max-w-4xl flex-col gap-2 rounded-xl border border-white/15 bg-white/[0.04] p-2 transition-colors focus-within:border-[#6ee7d3] sm:flex-row sm:items-center"
            >
              <div className="flex min-w-0 flex-1 items-center gap-2.5 px-2.5">
                <Search size={17} aria-hidden className="shrink-0 text-white/40" />
                <input
                  type="search"
                  name="q"
                  defaultValue={qTrim}
                  maxLength={300}
                  placeholder="Ask a real question — a score, a TVL, a CVE, a company…"
                  aria-label="Ask the network a question"
                  className="min-h-11 w-full min-w-0 bg-transparent text-[15px] text-[#f4f0e8] outline-none placeholder:text-white/35"
                />
              </div>
              <button
                type="submit"
                className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-lg bg-[#f4f0e8] px-5 text-[13px] font-semibold text-[#171612] transition-colors hover:bg-white"
              >
                Find the route
                <ArrowRight size={14} aria-hidden />
              </button>
            </form>

            <div className="mt-3 flex flex-wrap items-center gap-2">
              <span className="x-label mr-1 !text-white/35">TRY</span>
              {ANSWER_DESKS.map((desk) => (
                <Link
                  key={desk.key}
                  href={`/overview?q=${encodeURIComponent(desk.question)}`}
                  className="rounded-md border border-white/12 bg-white/[0.035] px-2.5 py-1 text-[11.5px] text-white/65 transition-colors hover:border-white/30 hover:text-white"
                >
                  {desk.chip}
                </Link>
              ))}
            </div>

          {qTrim && (
            <div className="x-card mt-5 max-w-5xl p-5 text-ink sm:p-6" aria-live="polite">
              {intents === null ? (
                <div>
                  <p className="x-label">ROUTE PREVIEW</p>
                  <p className="mt-2 text-[14px] leading-relaxed text-ink-soft">
                    The intent registry could not be read just now, so this question cannot be matched to a question
                    type here. The Terminal can still try to route it.
                  </p>
                  <Link href={terminalHref("", qTrim)} className="btn-primary mt-4 !min-h-10">
                    Open the Terminal with this question
                    <ArrowRight size={14} aria-hidden />
                  </Link>
                </div>
              ) : questionMatch ? (
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="x-label">ROUTE PREVIEW · LIVE MATCH</p>
                    <span className="x-tag x-tag-teal">
                      <span aria-hidden className="x-dot" />
                      {questionMatch.how === "job" ? "Recognised question type" : "Catalog match"}
                    </span>
                  </div>
                  <h2 className="x-display-2 mt-3 text-balance text-ink">
                    This is a <span className="italic text-amber-deep">{shortIntent(questionMatch.intent.intent_name ?? questionMatch.intent.intent_id)}</span>{" "}
                    question.
                  </h2>
                  {questionMatch.intent.description && (
                    <p className="mt-3 max-w-[74ch] text-[13px] leading-relaxed text-ink-soft">
                      {questionMatch.intent.description.split(/(?<=\.)\s/)[0]}
                    </p>
                  )}

                  <dl className="mt-5 grid gap-5 border-y border-edge py-4 sm:grid-cols-3">
                    <div>
                      <dt className="x-label">PRICE RIGHT NOW</dt>
                      <dd className="tabular mt-1.5 text-[22px] font-semibold leading-none text-ink">
                        {questionPrice ?? "Unavailable"}
                      </dd>
                      <p className="mt-1 text-[11px] text-ink-faint">one ask, before you approve</p>
                    </div>
                    <div className="min-w-0">
                      <dt className="x-label">TOP SCORED MINER</dt>
                      <dd className="mt-1.5">
                        {questionTop && questionTop.score !== null ? (
                          <>
                            <Link
                              href={`/miners/${questionTop.miner.slug}`}
                              className="text-[14.5px] font-semibold leading-snug text-ink underline decoration-edge-strong underline-offset-4 hover:text-teal"
                            >
                              {questionTop.miner.name}
                            </Link>
                            <p className="tabular mt-1 text-[12px] text-ink-soft">
                              score {questionTop.score.toFixed(3)}
                              {questionTop.rank !== null ? ` · rank #${questionTop.rank}` : ""}
                              {questionTop.epoch !== null ? ` · epoch ${questionTop.epoch}` : ""}
                            </p>
                          </>
                        ) : (
                          <p className="text-[13px] text-ink-soft">No scorer has ranked this question type yet.</p>
                        )}
                      </dd>
                    </div>
                    <div>
                      <dt className="x-label">MINERS SERVING IT</dt>
                      <dd className="tabular mt-1.5 text-[22px] font-semibold leading-none text-ink">
                        {(questionMatch.intent.miner_count ?? questionRanked.length).toLocaleString()}
                      </dd>
                      <p className="mt-1 text-[11px] text-ink-faint">
                        {questionRanked.length > 1 ? "more than one line of supply" : "on the live catalog"}
                      </p>
                    </div>
                  </dl>

                  {questionRanked.length > 1 && (
                    <div className="mt-4 flex flex-wrap items-center gap-x-2 gap-y-1.5">
                      <span className="x-label mr-1">OTHER MINERS</span>
                      {questionRanked.slice(1, 4).map((r) => (
                        <Link
                          key={r.miner.slug}
                          href={`/miners/${r.miner.slug}`}
                          className="inline-flex min-w-0 items-center gap-1.5 rounded-[6px] border border-edge bg-panel-2 px-2.5 py-1 text-[11.5px] text-ink-soft transition-colors hover:border-teal hover:text-teal"
                        >
                          <span className="max-w-[16rem] truncate">{r.miner.name}</span>
                          {r.score !== null && <span className="tabular shrink-0 text-ink-faint">{r.score.toFixed(2)}</span>}
                        </Link>
                      ))}
                    </div>
                  )}

                  {miners === null && (
                    <p className="mt-3 text-[12px] text-amber-deep">
                      The miner catalog is unavailable right now, so the best miner cannot be shown — the question
                      type and price still come from the live node.
                    </p>
                  )}

                  <div className="mt-5 flex flex-wrap items-center gap-3">
                    <Link
                      href={terminalHref(questionMatch.intent.intent_name ?? questionMatch.intent.intent_id, qTrim)}
                      className="btn-primary !min-h-10"
                    >
                      Open in Terminal with this question
                      <ArrowRight size={14} aria-hidden />
                    </Link>
                    <Link
                      href={`/intents/${encodeURIComponent(questionMatch.intent.intent_name ?? questionMatch.intent.intent_id)}`}
                      className="text-[12.5px] font-medium text-teal underline decoration-teal/30 underline-offset-4 hover:decoration-teal"
                    >
                      See the question type
                    </Link>
                    <span className="text-[11.5px] text-ink-faint">Nothing is paid until you approve the price in the Terminal.</span>
                  </div>
                </div>
              ) : (
                <div>
                  <p className="x-label">ROUTE PREVIEW</p>
                  <p className="mt-2 text-[14px] leading-relaxed text-ink">
                    No exact question type matched “{qTrim}”.
                  </p>
                  <p className="mt-1.5 max-w-[66ch] text-[12.5px] leading-relaxed text-ink-soft">
                    The Terminal can still send it to the network. For a sharper match, name the job — for example a
                    company registry check, a sports score, a CVE score, or peer-reviewed papers.
                  </p>
                  <Link href={terminalHref("", qTrim)} className="btn-primary mt-4 !min-h-10">
                    Open the Terminal with this question
                    <ArrowRight size={14} aria-hidden />
                  </Link>
                </div>
              )}
            </div>
          )}

          </div>
        </div>
      </section>

      {/* The Answer Board */}
      <section className="border-b border-edge bg-panel/40">
        <div className="mx-auto max-w-6xl px-4 py-14 sm:px-6 sm:py-16">
          <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4">
            <div className="max-w-2xl">
              <p className="x-eyebrow">The Answer Board</p>
              <h2 className="x-display-1 mt-3 text-balance text-ink">Real answers, read live.</h2>
              <p className="mt-3 text-[14px] leading-relaxed text-pretty text-ink-soft">
                Every card is a real call to a working miner on the NIGHTSHIFT network, made when this page loaded.
                When a source fails, the card says so instead of filling the gap.
              </p>
            </div>
            <p className="text-[12px] text-ink-faint">
              {liveAnswers.every(claimedAnswer)
                ? `${liveAnswers.length} of ${liveAnswers.length} miners answered`
                : `${liveAnswers.filter(claimedAnswer).length} of ${liveAnswers.length} miners answered; the rest are shown as unavailable`}
            </p>
          </div>

          <div className="mt-8 grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {liveAnswers.map((answer) => {
              const Icon = DESK_ICONS[answer.desk.key];
              const deskMiner = miners?.find((m) => m.slug === answer.desk.minerSlug) ?? null;
              const deskRank = deskMiner ? rankMinersForIntent([deskMiner], answer.desk.intent)[0] ?? null : null;
              const cardPrice = livePrice ?? usdFromMicros(deskMiner?.min_price_usdc);
              const data = answer.ok ? answer.data : null;
              const checked = timeUtc(answer.checkedAt);
              const retrieved = timeUtc(textOf(data?.retrieved_at) ?? textOf(data?.as_of));
              const claimed = claimedAnswer(answer);
              return (
                <article key={answer.desk.key} className="x-card flex h-full min-w-0 flex-col p-5 sm:p-6">
                  <div className="flex items-center justify-between gap-3">
                    <p className="inline-flex items-center gap-2 text-[12px] font-semibold text-ink-soft">
                      <span aria-hidden className="grid size-7 place-items-center rounded-lg border border-edge bg-panel-2 text-ink-soft">
                        <Icon size={13} strokeWidth={1.8} />
                      </span>
                      {answer.desk.label}
                    </p>
                    <span className={claimed ? "x-tag x-tag-muted" : "x-tag x-tag-amber"}>
                      <span aria-hidden className={`x-dot ${claimed ? "bg-teal" : "bg-amber"}`} />
                      {claimed ? "LIVE" : "UNAVAILABLE"}
                    </span>
                  </div>

                  <h3 className="x-serif mt-4 text-[21px] leading-[1.18] tracking-[-0.01em] text-ink">
                    {answer.desk.question}
                  </h3>

                  <div className="mt-4 flex-1">
                    <CardBody answer={answer} />
                  </div>

                  <div className="mt-5 border-t border-edge pt-4">
                    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px] text-ink-faint">
                      <span className="min-w-0">
                        Answered by{" "}
                        {deskMiner ? (
                          <Link href={`/miners/${deskMiner.slug}`} className="font-medium text-ink-soft underline-offset-2 hover:underline">
                            {deskMiner.name}
                          </Link>
                        ) : (
                          <span className="text-ink-soft">{answer.desk.label} miner</span>
                        )}
                        {deskRank?.score !== null && deskRank?.score !== undefined
                          ? ` · score ${deskRank.score.toFixed(2)}`
                          : " · not scored yet"}
                      </span>
                      <span className="tabular shrink-0">
                        {cardPrice ? `${cardPrice} per ask` : "price unavailable"}
                        {retrieved ?? checked ? ` · ${retrieved ?? checked}` : ""}
                      </span>
                    </div>
                    <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[12px]">
                      <Link
                        href={terminalHref(answer.desk.intent, answer.desk.question)}
                        className="inline-flex items-center gap-1 font-semibold text-teal hover:text-ink"
                      >
                        Ask this yourself
                        <ArrowRight size={12} aria-hidden />
                      </Link>
                      <Link
                        href={`/intents/${encodeURIComponent(answer.desk.intent)}`}
                        className="text-ink-soft underline decoration-edge-strong underline-offset-4 hover:text-ink"
                      >
                        See the route
                      </Link>
                      {data && textOf(data.source) && (
                        <span className="min-w-0 truncate text-[10.5px] text-ink-faint" title={textOf(data.source) ?? undefined}>
                          {textOf(data.source)}
                        </span>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </div>
      </section>

      {/* Who is winning */}
      <section className="border-b border-edge">
        <div className="mx-auto max-w-6xl px-4 py-14 sm:px-6 sm:py-16">
          <div className="max-w-2xl">
            <p className="x-eyebrow">Who is winning</p>
            <h2 className="x-display-1 mt-3 text-balance text-ink">The race behind each answer.</h2>
            <p className="mt-3 text-[14px] leading-relaxed text-pretty text-ink-soft">
              For each kind of question, the miner with the highest latest evaluator score. A miner with no score
              yet is not ranked. The gap shows how far second place is.
            </p>
          </div>

          {leaders === null ? (
            <div role="status" className="mt-8 flex items-start gap-3 rounded-2xl border border-amber/40 bg-amber-soft/40 p-5">
              <CircleAlert size={16} aria-hidden className="mt-0.5 shrink-0 text-amber-deep" />
              <div>
                <p className="text-[13.5px] font-medium text-ink">The miner catalog could not be read just now.</p>
                <p className="mt-1 text-[12.5px] leading-relaxed text-ink-soft">
                  The leaderboard is shown as unavailable, not as an empty field. Reload in a moment to try again.
                </p>
              </div>
            </div>
          ) : (
            <div className="mt-8 border-y border-edge">
              <div className="x-label hidden gap-4 py-3 md:grid md:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)_minmax(0,1.1fr)_minmax(0,0.9fr)_auto]">
                <span>THE QUESTION TYPE</span>
                <span>TOP SCORED MINER</span>
                <span>SCORE</span>
                <span>GAP TO #2 · PRICE</span>
                <span className="text-right">ASK</span>
              </div>
              <ul className="divide-y divide-edge">
                {leaders.map(({ desk, label, serving, top, second }) => {
                  const Icon = DESK_ICONS[desk.key];
                  const gap = scoreGap(top, second);
                  const gapLabel =
                    gap === null
                      ? "No second score"
                      : gap <= 0.00005
                        ? "Tied for first"
                        : `+${gap.toFixed(3)} ahead`;
                  const rowPrice = livePrice ?? usdFromMicros(top?.miner.min_price_usdc);
                  const pct = top?.score !== null && top?.score !== undefined ? Math.max(4, Math.min(100, Math.round(top.score * 100))) : 0;
                  return (
                    <li
                      key={desk.key}
                      className="grid gap-x-4 gap-y-3 py-5 md:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)_minmax(0,1.1fr)_minmax(0,0.9fr)_auto] md:items-center"
                    >
                      <div className="min-w-0">
                        <p className="inline-flex items-center gap-2 text-[12px] font-semibold text-ink-soft">
                          <span aria-hidden className="grid size-6 place-items-center rounded-md border border-edge bg-panel-2 text-ink-soft">
                            <Icon size={12} strokeWidth={1.8} />
                          </span>
                          {desk.label}
                        </p>
                        <p className="mt-1.5 truncate text-[11.5px] text-ink-faint">
                          {label} · {serving.toLocaleString()} miner{serving === 1 ? "" : "s"}
                        </p>
                      </div>

                      <div className="min-w-0">
                        {top ? (
                          <Link
                            href={`/miners/${top.miner.slug}`}
                            className="block min-w-0 truncate text-[13.5px] font-semibold text-ink underline decoration-edge-strong underline-offset-4 transition-colors hover:text-teal"
                          >
                            {top.miner.name}
                          </Link>
                        ) : (
                          <span className="text-[13px] text-ink-faint">No miner on record</span>
                        )}
                        {top && (
                          <p className="mt-0.5 text-[11px] text-ink-faint">
                            {top.epoch !== null ? `Latest score · epoch ${top.epoch}` : "Latest score"}
                            {top.rank !== null ? ` · rank #${top.rank}` : ""}
                          </p>
                        )}
                      </div>

                      <div className="min-w-0">
                        {top?.score !== null && top?.score !== undefined ? (
                          <>
                            <p className="tabular text-[16px] font-semibold leading-none text-ink">{top.score.toFixed(3)}</p>
                            <div aria-hidden className="mt-2 h-1 w-full max-w-[8rem] overflow-hidden rounded-full bg-panel-3">
                              <div className="h-full rounded-full bg-teal" style={{ width: `${pct}%` }} />
                            </div>
                          </>
                        ) : (
                          <span className="text-[12px] text-ink-faint">Not scored yet</span>
                        )}
                      </div>

                      <div className="min-w-0">
                        <p className="text-[11.5px] text-ink-soft">{gapLabel}</p>
                        <p className="tabular mt-0.5 text-[11px] text-ink-faint">
                          {rowPrice ? `${rowPrice} per ask` : "price unavailable"}
                        </p>
                      </div>

                      <div className="md:justify-self-end">
                        <Link
                          href={terminalHref(
                            top?.miner.supported_intents?.find((i) => i.toUpperCase() === desk.intent) ?? desk.intent,
                            desk.question,
                            top?.miner.slug,
                          )}
                          aria-label={top ? `Ask ${top.miner.name} a ${label} question` : `Ask a ${label} question`}
                          className="btn-quiet !min-h-9 !px-3 !text-[12px]"
                        >
                          {top ? "Ask this miner" : "Ask"}
                          <ArrowUpRight size={12} aria-hidden />
                        </Link>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </div>
      </section>

      {/* Recent answers on the record */}
      <section className="border-b border-edge bg-panel/40">
        <div className="mx-auto max-w-6xl px-4 py-14 sm:px-6 sm:py-16">
          <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-3">
            <div className="max-w-2xl">
              <p className="x-eyebrow">On the record</p>
              <h2 className="x-display-1 mt-3 text-balance text-ink">Answers from the last few minutes.</h2>
              <p className="mt-3 text-[14px] leading-relaxed text-pretty text-ink-soft">
                Direct answers and feed answers the node has recently recorded. Open any row to read the stored signal
                and its verification record.
              </p>
            </div>
            <Link href="/signals" className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-teal hover:text-ink">
              All signals
              <ArrowRight size={13} aria-hidden />
            </Link>
          </div>

          {recentResult.status === "unavailable" ? (
            <div role="status" className="mt-7 flex items-start gap-3 rounded-2xl border border-edge bg-panel p-5">
              <CircleAlert size={16} aria-hidden className="mt-0.5 shrink-0 text-ink-faint" />
              <div>
                <p className="text-[13.5px] font-medium text-ink">The signal feed could not be read just now.</p>
                <p className="mt-1 text-[12.5px] leading-relaxed text-ink-soft">
                  No rows are shown instead of an invented feed. Detail: <span className="tabular text-[11px]">{recentResult.detail}</span>
                </p>
              </div>
            </div>
          ) : recentResult.rows.length === 0 ? (
            <p className="mt-7 rounded-2xl border border-edge bg-panel p-5 text-[13px] text-ink-soft">
              The node has no recent answer with readable text in its feed. This is an empty feed, not an outage.
            </p>
          ) : (
            <ul className="mt-7 divide-y divide-edge border-y border-edge">
              {recentResult.rows.map((row: RecentAnswer) => (
                <li key={row.hash}>
                  <Link
                    href={`/signals/${row.hash}`}
                    className="group grid gap-x-6 gap-y-2 py-4 transition-colors sm:px-2 sm:hover:rounded-lg sm:hover:bg-panel"
                  >
                    <div className="flex items-start justify-between gap-4">
                      <p className="line-clamp-2 text-[14px] leading-snug text-ink transition-colors group-hover:text-teal">
                        {row.answer}
                      </p>
                      <ArrowUpRight size={15} aria-hidden className="mt-0.5 shrink-0 text-ink-faint transition-colors group-hover:text-teal" />
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-ink-faint">
                      <span className="rounded-[6px] border border-edge bg-panel px-2 py-0.5 text-[10.5px] font-medium uppercase tracking-wide text-ink-soft">
                        {row.kind === "daemon" ? "Daemon" : "Direct"}
                      </span>
                      {row.intent && <span className="text-ink-soft">{shortIntent(row.intent)}</span>}
                      {row.miner && (
                        <span>
                          Miner: <span className="text-ink-soft">{row.miner}</span>
                        </span>
                      )}
                      <span className="tabular">{stampUtc(row.at)}</span>
                      <span className="tabular">signal {row.hash.slice(0, 10)}…</span>
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      {/* The network directory, kept quiet and at the bottom */}
      <section id="network" aria-label="The Telegraph network" className="mx-auto max-w-6xl scroll-mt-20 px-4 py-10 sm:px-6">
        <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-5">
          <div className="max-w-md">
            <p className="x-eyebrow">Explore the network</p>
            <p className="mt-2 text-[13px] leading-relaxed text-ink-soft">
              Every miner, question type, validator, evaluator, signal and developer doc in the network.
            </p>
          </div>
          <nav aria-label="Network directories" className="flex flex-wrap gap-x-5 gap-y-2">
            {NETWORK_DIRECTORIES.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                className="text-[13px] font-medium text-ink-soft underline decoration-edge-strong underline-offset-4 transition-colors hover:text-teal"
              >
                {item.label}
              </Link>
            ))}
          </nav>
        </div>
        <p className="mt-5 border-t border-edge pt-5 text-[11.5px] leading-relaxed text-ink-faint">
          Your own records live in{" "}
          <Link href="/activity" className="text-ink-soft underline decoration-edge-strong underline-offset-2 hover:text-teal">
            Activity
          </Link>
          ,{" "}
          <Link href="/investigations" className="text-ink-soft underline decoration-edge-strong underline-offset-2 hover:text-teal">
            Investigations
          </Link>
          ,{" "}
          <Link href="/money" className="text-ink-soft underline decoration-edge-strong underline-offset-2 hover:text-teal">
            Money
          </Link>{" "}
          and{" "}
          <Link href="/funds" className="text-ink-soft underline decoration-edge-strong underline-offset-2 hover:text-teal">
            Wallet
          </Link>
          . Reliability and service status live at{" "}
          <Link href="/reliability" className="text-ink-soft underline decoration-edge-strong underline-offset-2 hover:text-teal">
            Reliability
          </Link>
          .
        </p>
      </section>
    </div>
  );
}
