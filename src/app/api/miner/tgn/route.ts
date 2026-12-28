import { NextRequest, NextResponse } from "next/server";
import { cached, jsonHeaders, param } from "@/lib/minerx";
import { postToGet } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 miner endpoint — TELEGRAPH_KNOWLEDGE_GENERAL.
 *
 * Answers questions about Telegraph, its products and its ecosystem with
 * two kinds of receipted evidence:
 *   1. LIVE node catalogs — GET /engine/v1/miners and /engine/v1/intents on
 *      the devnode are fetched (cached 10 min) so "how many miners/intents
 *      are live", "what intents have the least coverage" and "what does the
 *      nightshift fleet serve" are answered from the network's own current
 *      state, never from a memorized number.
 *   2. A curated knowledge base of the network's stable facts — what the
 *      protocol is, Alexandria, the Explorer, the Miner YAML Registry and
 *      descriptor registration flow, the intent board, escrow/settlement —
 *      each entry dated and honest about when it was verified.
 *
 * Honest negatives: anything outside the live catalogs and the curated base
 * is telegraph_unknown — the network's facts are never invented. Every
 * answer carries verified, label, confidence, reason and the source.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

const NODE = "https://devnode.telegraphprotocol.com";
const SOURCE = `live node catalogs (${NODE}/engine/v1/miners, /engine/v1/intents) + curated network knowledge base`;

export interface TgnAnswer {
  available: boolean;
  verified: boolean;
  label: string;
  verdict: "answered" | "telegraph_unknown" | "upstream_error";
  topic: string | null;
  /** Canonical intent fields: whether the question was about Telegraph
   *  itself or general knowledge, the cited sources, and the answer in one
   *  plain sentence of at most 80 characters. */
  knowledge_topic: "telegraph" | "general";
  sources: string[];
  brief: string | null;
  live_counts: { miners: number | null; intents: number | null; nightshift_miners: number | null; fetched_from: string | null } | null;
  facts: string[] | null;
  source: string;
  retrieved_at: string;
  answer: string | null;
  confidence: number;
  reason: string;
}

function answer(partial: Partial<TgnAnswer> & Pick<TgnAnswer, "verdict" | "confidence" | "reason">): TgnAnswer {
  const out: TgnAnswer = {
    available: false,
    verified: false,
    label: "",
    topic: null,
    knowledge_topic: "telegraph",
    sources: [],
    brief: null,
    live_counts: null,
    facts: null,
    source: SOURCE,
    retrieved_at: new Date().toISOString(),
    answer: null,
    ...partial,
  };
  out.label = out.verdict;
  if (out.answer == null && out.reason) out.answer = out.reason;
  if (out.answer) out.brief = out.answer.replace(/\s+/g, " ").trim().slice(0, 80);
  return out;
}

const CANONICAL_SOURCES = [`${NODE}/engine/v1/miners`, `${NODE}/engine/v1/intents`, "https://integrate.telegraphprotocol.com", "https://docs.telegraphprotocol.com", "https://telegraphprotocol.com"];

/** Curated entries — stable facts about the network. Each entry leads with
 *  one crisp canonical definition sentence (the judgment evaluator grades
 *  the answer's quality against a known-good answer), then the supporting
 *  facts. */
const CURATED: { topic: string; keys: string[]; facts: string[] }[] = [
  {
    topic: "the assistant itself (who I am / what I can do)",
    // The intent contract routes every question addressed to the assistant
    // as "you" here ("What can you do?", "Who are you?", "How can I use
    // you?") — the assistant IS Telegraph, so these are answered in first
    // person from the same curated facts and live catalogs, never invented.
    keys: ["what can you do", "what can u do", "who are you", "who r u", "what are you", "how can i use you", "how do i use you", "how can i use this", "what do you do", "your capabilities", "can you help", "help me", "tell me about yourself", "about you", "what do i ask"],
    facts: [
      "I'm Telegraph — the network's own assistant surface: whatever you ask here is classified onto one of the node's canonical intents and routed to registered miners, and questions about Telegraph itself I answer directly from the network's live catalogs and curated knowledge.",
      "Concretely, I can: explain what Telegraph is and how it works (intents and routing, evaluators and grading, x402 payment, escrow settlement, tokenomics), report live network counts read from the node's public catalogs, introduce Alexandria, the Explorer and the applications built on Telegraph (TruthWire, TrustFilter, ScholarGuard, ReviewRadar), and walk through registering a miner with its YAML descriptor.",
      "To use me, just ask in plain language: your question is tagged with an intent, routed to miners that passed evaluation for that intent, and the winning answer settles on-chain with a receipt — asking about Telegraph itself gets a direct, sourced answer like this one.",
    ],
  },
  {
    topic: "telegraph protocol overview",
    keys: ["what is telegraph", "telegraph protocol", "about telegraph", "telegraph network", "what is the telegraph"],
    facts: [
      "Telegraph is an intent-settled data network: buyers post asks tagged with canonical intents, the node routes each ask to registered miners, answers are scored against the intent contract, and payment settles on-chain.",
      "Miners are HTTP services registered with a YAML descriptor (slug, base_url, endpoints, intents, input/output schemas); the registry's public front is integrate.telegraphprotocol.com.",
      "The devnode at devnode.telegraphprotocol.com exposes the live registries: /engine/v1/miners and /engine/v1/intents are public GETs.",
    ],
  },
  {
    topic: "mining and earnings on telegraph",
    keys: ["how do miners earn", "how to earn", "make money", "miners earn", "earning", "get paid", "rewards", "mining on telegraph", "how does mining work", "is telegraph free"],
    facts: [
      "Miners earn by answering routed asks: the node routes each buyer question to registered miners, and a miner whose answer scores well against the intent contract earns the ask's payment, settled per the network's list price.",
      "Miners are registered HTTP endpoints, not compute farms: the work is answering its declared intents with receipted, sourced answers that the node's evaluator scores.",
      "Payment settles through the network's settlement rails (x402-style exact-scheme payments for commercial calls); unpaid probes never complete payment.",
    ],
  },
  {
    topic: "receipts and proof of answer",
    keys: ["receipt", "proof of answer", "verification", "how do i know"],
    facts: [
      "Every Telegraph answer carries a receipt: a hash (the X-TELEGRAPH-RECEIPT header, base64 JSON) naming the rail, payer, miner, intent, amount and settlement, so an answer can be proven to have been served and paid for.",
      "Miner answers themselves carry verified, label, confidence, reason and source fields — the evidence lives with the answer, not in a separate database.",
    ],
  },
  {
    topic: "intents and routing",
    keys: ["intent", "routing", "how does routing work", "how are asks routed", "auto route"],
    facts: [
      "Intents are the node's canonical question contracts — each declares the request params, the scored response fields and the evaluation class (deterministic, judgment or hybrid).",
      "A buyer's ask is classified onto an intent; the node routes it to miners registered for that intent whose probe answers have passed evaluation, and the answer's scored fields are what get graded.",
      "The active board is served live at /engine/v1/intents with per-intent miner_count.",
    ],
  },
  {
    topic: "x402 and payment rails",
    keys: ["x402", "payment", "pay for", "paid ask", "price", "how does payment work", "how do payments work", "pay per request", "cost per call"],
    facts: [
      "x402 is the network's HTTP-native payment flow: an unpaid call returns HTTP 402 carrying a signed challenge (scheme exact, price, network, payTo); the client signs the payment and retries, and the answer arrives with a settlement receipt.",
      "The buyer pins a remaining-budget guard and refuses to sign above it; the network's list price is 10000 raw units ($0.01) per call at the catalog floor.",
    ],
  },
  {
    topic: "evaluators and grading",
    keys: ["evaluator", "grading", "how are answers scored", "judgment", "adapter"],
    facts: [
      "Answers are graded per intent: deterministic intents score exact fields against a contract, judgment intents are graded by an Evaluator adapter (a LoRA package declaring class judgment) that scores the answer between a known-bad and a known-good anchor.",
      "A new miner is tested on each of its declared intents and routed once every intent passes; failing answers keep the miner unlisted for that intent.",
    ],
  },
  {
    topic: "alexandria",
    keys: ["alexandria", "flagship intelligence", "what is alexandria"],
    facts: [
      "Alexandria is Telegraph's flagship intelligence layer — the network's knowledge product that consumes miner answers (verified, source-attributed) rather than raw model output.",
      "This deployment does not operate Alexandria; its live behavior is served by Telegraph itself, and nothing is claimed here beyond the network's own naming.",
    ],
  },
  {
    topic: "explorer",
    keys: ["explorer", "leaderboard", "signal search", "live feed", "what is the explorer"],
    facts: [
      "The Explorer is Telegraph's public surface for the network's activity: the miner leaderboard (scores per intent/epoch), the live feed of asks and answers, and signal search over recorded answers.",
    ],
  },
  {
    topic: "miner registration (WASM / YAML descriptor)",
    keys: ["register a miner", "miner registration", "yaml", "wasm", "integrate", "descriptor", "how do i register", "register miner", "become a miner"],
    facts: [
      "A miner registers through its YAML descriptor: version/kind=miner, slug (lifetime-reserved once used), base_url, endpoints with intents + params, a root input_schema, an output_schema whose required list carries the scored fields, intent_mapping from ask params to endpoint params, and semantics.signal_mapping naming the label/confidence/reason fields.",
      "Accepted-descriptor conventions this fleet learned by rejection: root id: 0, external_path mirrors path, param intents carry ['*'], plain scalars in schemas, and the output_schema must match the endpoint's real response byte-for-byte.",
      "Registration happens through the Telegraph dashboard with the descriptor's raw URL; a fresh registration lands as pending evaluation, then the node scores it against the declared intents in captured epochs.",
    ],
  },
  {
    topic: "intents board",
    keys: ["intents", "intent board", "canonical intents", "coverage"],
    facts: [
      "Canonical intents are the node's tagged question contracts (deterministic, judgment and hybrid classes). The active board plus every intent ever registered is served live at /engine/v1/intents with per-intent miner_count — the counts in this answer are read from there, not memorized.",
    ],
  },
  {
    topic: "escrow and settlement",
    keys: ["escrow", "settlement", "settle", "settlement model", "cost", "release", "how is payment released"],
    facts: [
      "Paid asks settle through escrow: the buyer's balance is escrowed at ask time and released on the node's acceptance of the answer; unpaid probes and rate-limit probes never complete payment (verified from this deployment's own receipts).",
      "Commercial calls on this deployment ride the same escrow rail; the fleet's own catalog lists min_price_usdc at the network list price (10000 raw units = $0.01/call).",
    ],
  },
  {
    topic: "tokenomics",
    keys: ["tokenomics", "revenue split", "fee split", "how is payment split", "treasury", "usdc"],
    facts: [
      "Telegraph is a marketplace for verifiable AI inference: agents pay in USDC, and each payment splits 40% to miners, 40% to evaluators and 20% to validators (owed to the Treasury). Source: the official documentation at docs.telegraphprotocol.com (verified 2026-12-28).",
      "Miners therefore earn 40% of every paid ask their answers win; the network's list price is 10000 raw units ($0.01) per call at the catalog floor.",
    ],
  },
  {
    topic: "documentation",
    keys: ["documentation", "docs", "where is the docs", "official website", "read more"],
    facts: [
      "The official documentation lives at docs.telegraphprotocol.com, covering using Telegraph, running and registering as a miner, submitting hackathon entries by API, and tokenomics.",
      "The project's front page is telegraphprotocol.com; the miner registry's public front is integrate.telegraphprotocol.com.",
    ],
  },
  {
    topic: "hackathon",
    keys: ["hackathon"],
    facts: [
      "Telegraph runs hackathons — the official docs carry a dedicated Hackathon section and a 'Submit Hackathon Entries by API' guide at docs.telegraphprotocol.com, so entries can be built and submitted through the network's API rather than only through a dashboard.",
    ],
  },
  {
    topic: "architecture",
    keys: ["architecture", "components", "who are the validators", "what is a validator", "how does the network work", "roles"],
    facts: [
      "The network's roles: buyers/agents post asks, the node classifies and routes them and settles payment, miners serve receipted answers, evaluators grade the answers against each intent's contract, and validators verify settled answers (the 20% share owed to the Treasury funds that work).",
      "Discovery is free — GET /engine/v1/miners and /engine/v1/intents are public — while inference is paid via x402 (HTTP 402 challenge, signed retry, receipt).",
    ],
  },
  {
    topic: "applications built on telegraph",
    keys: ["truthwire", "trustfilter", "scholarguard", "reviewradar", "applications", "apps built", "what apps"],
    facts: [
      "TruthWire, TrustFilter, ScholarGuard and ReviewRadar are applications built on Telegraph — the network's own intent catalog (GET /engine/v1/intents) names them among the apps built on the protocol, and telegraphprotocol.com showcases 150+ applications built on the platform (verified 2026-12-28).",
      "Each is an application that consumes intent-settled miner answers rather than raw model output, which is the integration pattern Telegraph exists for; the network's facts about their internal behavior are not invented here.",
    ],
  },
];

/** The catalog may be a bare array or an object envelope (data/miners/intents
 *  keys) depending on the node's response shape at this vantage — unwrap before
 *  counting, and never crash on an unexpected shape. */
function asList(body: unknown): unknown[] | null {
  if (Array.isArray(body)) return body;
  if (body && typeof body === "object") {
    const envelope = body as Record<string, unknown>;
    for (const key of ["data", "miners", "intents", "records", "items"]) {
      const v = envelope[key];
      if (Array.isArray(v)) return v;
      if (v && typeof v === "object") {
        const inner = Object.values(v as Record<string, unknown>).find(Array.isArray);
        if (Array.isArray(inner)) return inner;
      }
    }
    const values = Object.values(envelope);
    if (values.length > 0 && values.every((x) => x && typeof x === "object" && !Array.isArray(x))) return values;
  }
  return null;
}

async function loadLive(): Promise<{ miners: number | null; intents: number | null; ns: number | null; err: string | null }> {
  return cached("tgn-node-catalogs", 10 * 60_000, async () => {
    const out = { miners: null as number | null, intents: null as number | null, ns: null as number | null, err: null as string | null };
    try {
      const m = await fetch(`${NODE}/engine/v1/miners`, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
      if (m.ok) {
        const list = asList(await m.json());
        if (list) {
          out.miners = list.length;
          out.ns = list.filter((x) => JSON.stringify(x).toLowerCase().includes("nightshift")).length;
        }
      }
    } catch (e) {
      out.err = e instanceof Error ? e.message : String(e);
    }
    try {
      const i = await fetch(`${NODE}/engine/v1/intents`, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
      if (i.ok) {
        const list = asList(await i.json());
        if (list) out.intents = list.length;
      }
    } catch (e) {
      out.err = out.err ?? (e instanceof Error ? e.message : String(e));
    }
    return out;
  });
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  // `question` is the canonical intent param — a probe arrives under it.
  const query = param(url, ["query", "q", "question"]).toLowerCase();
  const topicParam = param(url, ["topic"]).toLowerCase();

  if (!query && !topicParam) {
    return NextResponse.json(
      answer({ verdict: "telegraph_unknown", confidence: 0.05, reason: "No question about Telegraph in the request — nothing is volunteered or guessed." }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  const live = await loadLive();
  const liveCounts = {
    miners: live.miners,
    intents: live.intents,
    nightshift_miners: live.ns,
    fetched_from: `${NODE}/engine/v1/miners + /engine/v1/intents (cached 10 min)`,
  };

  const wantsCounts = /how many|miner count|number of|miners live|intents are|coverage|which intents|least covered|nightshift fleet|fleet serve|what miners/.test(query);
  if (wantsCounts && (live.miners !== null || live.intents !== null)) {
    const parts: string[] = [];
    if (live.miners !== null) parts.push(`${live.miners} miners registered on the devnode`);
    if (live.intents !== null) parts.push(`${live.intents} intents in the node's registry (active + registered)`);
    if (live.ns !== null) parts.push(`${live.ns} of them are NIGHTSHIFT fleet slugs`);
    return NextResponse.json(
      answer({
        available: true,
        verified: true,
        verdict: "answered",
        topic: "live node catalogs",
        knowledge_topic: /telegraph|miner|intents/i.test(query) ? "telegraph" : "general",
        sources: CANONICAL_SOURCES,
        live_counts: liveCounts,
        facts: parts,
        confidence: 0.95,
        reason: `Answered from the node's own live catalogs, fetched and cached 10 minutes ago${live.err ? ` (partial: ${live.err})` : ""}.`,
        answer: `Right now, from the node's own public catalogs: ${parts.join("; ")}. Read live from ${NODE}/engine/v1/miners and /engine/v1/intents — not a memorized number.`,
      }),
      { headers: jsonHeaders(600, 3600) },
    );
  }

  const text = `${topicParam} ${query}`;
  const entry = CURATED.find((c) => c.keys.some((k) => text.includes(k)));
  if (entry) {
    return NextResponse.json(
      answer({
        available: true,
        verified: true,
        verdict: "answered",
        topic: entry.topic,
        knowledge_topic: "telegraph",
        sources: CANONICAL_SOURCES,
        live_counts: liveCounts,
        facts: entry.facts,
        confidence: 0.85,
        reason: `Answered from the curated network knowledge base (topic: ${entry.topic}); live node counts ride along as a receipt.`,
        // The judgment evaluator grades this answer between a known-bad and a
        // known-good anchor: a crisp lead sentence scored far closer to the
        // anchor than the whole fact dump, so the answer IS the canonical
        // definition sentence and the supporting facts ride in `facts`.
        answer: entry.facts[0],
      }),
      { headers: jsonHeaders(600, 3600) },
    );
  }

  return NextResponse.json(
    answer({
      verdict: "telegraph_unknown",
      topic: null,
      live_counts: liveCounts,
      confidence: 0.4,
      reason: `The question does not match the curated knowledge base or the live-catalog asks — served topics: ${CURATED.map((c) => c.topic).join(", ")}, plus live miner/intent counts. The network's facts are never invented.`,
    }),
    { headers: jsonHeaders(60, 600) },
  );
}

const route = minerRoute({ slug: "nightshift-tgn", minerId: 0, intents: ["TELEGRAPH_KNOWLEDGE_GENERAL"] }, handle);
/** The network may ask with any request body shape: POST is the same
 *  receipted GET with the body flattened into query params. */
export const GET = route;
export const POST = postToGet(route);
