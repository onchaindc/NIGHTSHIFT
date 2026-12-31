import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { mindBySlug, MINDS, MIND_STATUS_LABEL } from "@/lib/minds/registry";
import { CAPABILITIES, READINESS_LABEL, readinessFor, type CapabilityDimension } from "@/lib/minds/capabilities";
import { planMindInvestigation } from "@/lib/mind/plan";
import { paidRunGate } from "@/lib/api/userSpend";
import { taskForCaller } from "@/lib/api/public";
import { reapIfStalled, EngineError } from "@/lib/engine/engine";
import { engineKillSwitch, runFromSeed } from "@/lib/cascade/engine";
import type { TaskRecord, PlanStep } from "@/lib/engine/types";
import { callerRequest, defaultMcpDeps, type McpCaller, type McpDeps } from "./deps";
import { defaultVerifyTaskDeps, independentlyVerifyTask } from "./verify-task";
import { INCIDENTS } from "@/lib/cascade/incidents";
import { replayAt } from "@/lib/cascade/cascade-ui";
import { listLedgerFindings, runDiscoveryPass } from "@/lib/cascade/discovery";

/**
 * The NIGHTSHIFT MCP server (founder mission #19 — Native Telegraph
 * Integration, plus #20 — Independent Agent Task Verification).
 *
 * Every tool is a thin, strictly-schema'd wrapper over an EXISTING NIGHTSHIFT
 * service: the Telegraph client (discovery), the minds registry and
 * capability matrix, the engine's task lifecycle (`createTask` / `runTask`),
 * the shared authorization gates (`paidRunGate`, `taskForCaller`) and the
 * verification machinery (`lookupSignal`, `signalRecordMatchesAnswer`,
 * `reconcileLedger`). No parallel client, engine, payment system or evidence
 * store exists here.
 *
 * PAYMENT INVARIANTS (non-negotiable, enforced by the same code paths the web
 * API uses — not re-implemented here):
 *   - Discovery and free investigations never plan a purchase and never sign.
 *   - `nightshift_request_intelligence` creates a task that stops at
 *     awaiting_approval; the engine cannot execute it until a human approves
 *     through the existing approval gate (operator/owner action).
 *   - No tool accepts or returns secrets; the caller's bearer token is only
 *     forwarded to the in-process authorization gates.
 */

export const MCP_SERVER_NAME = "nightshift";
export const MCP_SERVER_VERSION = "1.0.0";

/* ------------------------------------------------------------------ */
/* Bounded output sizes                                                */
/* ------------------------------------------------------------------ */

const MAX_INTENTS = 500;
const MAX_MINERS = 60;
const MAX_DIMENSIONS = 120;
const MAX_EVENTS = 40;
const MAX_TEXT = 4000;
const MAX_OBJECTIVE = 2000;

/* ------------------------------------------------------------------ */
/* The specialist fleet (free, keyless receipt surface)                */
/* ------------------------------------------------------------------ */

/** Every specialist the deployment serves under /api/miner/<slug>, with the
 *  intent it answers. The MCP tools validate against this set so a typo
 *  fails fast with the accepted list instead of a network 404. */
const SPECIALIST_SLUGS: Record<string, string> = {
  weather: "current weather (WEATHER_CHECK_TEMPERATURE)",
  forecast: "weather forecast (WEATHER_FORECAST_VERIFY_GENERAL)",
  crypto: "crypto USD price (CRYPTO_PRICE_USD)",
  stock: "US equity price (STOCK_PRICE_US_EQUITY)",
  fx: "FX rates EUR/CAD/SEK (FX_NOW_*)",
  "fx-convert": "currency conversion (CURRENCY_EXCHANGE_CONVERT)",
  gas: "gas price (GAS_PRICE_GENERAL)",
  grammar: "grammar and spelling check (GRAMMAR_SPELL_CHECK_GENERAL)",
  cve: "CVE, CVSS and dependency-chain scans (CVE_LOOKUP_CVSS)",
  ssl: "TLS certificate check (SSL_VERIFICATION_CERT)",
  dns: "DNS record lookup (DNS_RECORD_LOOKUP_GENERAL)",
  domain: "URL safety check (URL_SAFE_GENERAL)",
  ipgeo: "IP geolocation (IP_GEOLOCATION_GENERAL)",
  fingerprint: "infrastructure fingerprint: DNS + TLS + geo in one receipt (composite of DNS_RECORD_LOOKUP_GENERAL, SSL_VERIFICATION_CERT, IP_GEOLOCATION_GENERAL)",
  rescan: "scheduled CVE re-scan watch with diff and webhook (builds on CVE_LOOKUP_CVSS)",
  verify: "independent claim re-check against the same authoritative source (confirmed/exposed/unknown)",
  asof: "freshness/replay guard for receipt timestamps (confirmed/stale/exposed/unknown)",
  netmonitor: "server uptime probe (SERVER_UPTIME_MONITOR_GENERAL)",
  site: "site structure verification (SITE_STRUCTURE_VERIFY)",
  threat: "threat-intelligence indicator (THREAT_INTELLIGENCE_INDICATOR)",
  vulntriage: "CVE triage: severity, EPSS, known exploitation (VULNERABILITY_TRIAGE_GENERAL)",
  registry: "corporate registry lookup (CORPORATE_REGISTRY_LOOKUP_GENERAL)",
  emailsec: "email spoofing posture: MX/SPF/DKIM/DMARC (EMAIL_SECURITY_GENERAL)",
  tvl: "protocol TVL (TVL_LOOKUP_GENERAL)",
  sports: "sports scores and results (SPORTS_SCORE_GENERAL, GAME_RESULT_GENERAL)",
  academic: "academic search (ACADEMIC_SEARCH_GENERAL)",
  patent: "patent status (PATENT_STATUS_VERIFY)",
  recall: "product recall check (PRODUCT_RECALL_CHECK)",
  filing: "regulatory filing monitor (REGULATORY_FILING_MONITOR_GENERAL)",
  counterparty: "disclosed counterparties (B2B_IDENTITY_ENRICHMENT_GENERAL)",
  dctel: "datacenter telemetry (DATACENTER_TELEMETRY_VERIFY_GENERAL)",
  portaudit: "passive port audit (PORT_SCAN_AUDIT_GENERAL)",
  event: "event hazard verification (EVENT_HAZARD_VERIFY)",
  fleet: "aircraft movement check (AIRCRAFT_MOVEMENT_CHECK)",
  hashprice: "mining hashprice (MINING_HASHPRICE_VERIFY_GENERAL)",
  liquidity: "liquidity depth (LIQUIDITY_DEPTH_VERIFY_GENERAL)",
  validator: "validator performance (VALIDATOR_PERFORMANCE_VERIFY_GENERAL)",
  wallet: "sanctions screening (SANCTIONS_SCREENING_MATCH_GENERAL)",
  package: "package supply risk (PACKAGE_SUPPLY_RISK_CHECK)",
  transfer: "on-chain transfer verification (CRYPTO_TRANSFER_VERIFY_GENERAL)",
  lending: "US national reference lending rates (LOAN_INTEREST_RATE_QUOTE_GENERAL)",
  review: "app review signals (APP_REVIEW_SIGNAL_CHECK)",
  research: "research synthesis across the scientific literature (RESEARCH_QUERY_GENERAL, RESEARCH_SYNTHESIS_GENERAL)",
  onchain: "on-chain state: wallet balance/count at a block, token total supply, transaction lookup, ENS or address balance (ONCHAIN_METRIC_VERIFY_GENERAL, TOKEN_TOTAL_SUPPLY_VERIFY_GENERAL, ONCHAIN_TX_LOOKUP_GENERAL, WALLET_BALANCE_CHECK)",
  newsmonitor: "AU news monitoring: receipted keyless reads of public reporting for a topic (NEWS_MONITORING_GENERAL)",
  wikiwatch: "Wikipedia revisions: dated, linked receipts of a page's recent edits (WIKI_REVISIONS_GENERAL)",
  asx: "ASX equity quote in AUD (STOCK_PRICE_ASX_EQUITY)",
  sentiment: "deterministic lexicon sentiment scoring (SENTIMENT_ANALYSIS_GENERAL)",
  yield: "DeFi APY/yield rates (CRYPTO_YIELD_RATE_GENERAL)",
  macro: "macroeconomic indicators, annual World Bank series (MACRO_ECONOMIC_INDICATOR_GENERAL)",
  marketdata: "market cap, volume, 52w range beyond a single price (FINANCIAL_DATA_GENERAL)",
  tgn: "Telegraph network knowledge: live node catalogs + curated facts (TELEGRAPH_KNOWLEDGE_GENERAL)",
  gridpower: "wholesale electricity day-ahead prices — FI/EE/LV/LT/DE/AT (GRID_POWER_PRICE_GENERAL)",
  storm: "US severe-weather alerts (STORM_ALERT_GENERAL)",
  chat: "general chat and writing tasks: the model's reply, verbatim (CHAT_COMPLETION_GENERAL, LANGUAGE_GENERATION_GENERAL)",
  "wide-pack": "wide pack dispatcher (53-intent facade over the fleet's specialists)",
};

const SPECIALIST_SLUG_LIST = Object.keys(SPECIALIST_SLUGS).join(", ");

/* ------------------------------------------------------------------ */
/* Result helpers                                                      */
/* ------------------------------------------------------------------ */

function jsonText(payload: unknown): Array<{ type: "text"; text: string }> {
  return [{ type: "text", text: JSON.stringify(payload, null, 2) }];
}

function ok(payload: unknown) {
  return { content: jsonText(payload) };
}

/** Expected failure (bad input, authorization, unknown task, upstream error). */
function fail(message: string, extra?: Record<string, unknown>) {
  return {
    content: jsonText({ error: message, ...(extra ?? {}) }),
    isError: true,
  };
}

function clip(text: string, max = MAX_TEXT): string {
  return text.length <= max ? text : `${text.slice(0, max)}…(truncated)`;
}

/* ------------------------------------------------------------------ */
/* Task view (bounded, caller-clearance-aware)                         */
/* ------------------------------------------------------------------ */

function stepView(step: PlanStep) {
  return {
    id: step.id,
    kind: step.kind,
    description: clip(step.description, 300),
    ...(step.maxCostUsdCents !== undefined ? { maxCostUsdCents: step.maxCostUsdCents } : {}),
  };
}

function eventView(events: TaskRecord["events"]) {
  return events.slice(-MAX_EVENTS).map((e) => ({
    ts: new Date(e.ts).toISOString(),
    type: e.type,
    message: clip(e.message, 300),
  }));
}

/**
 * Bounded task projection at the caller's clearance. When `redacted` is true
 * the caller received the discovery-level public projection (taskForCaller
 * already emptied the private fields); the view renders only aggregates and
 * never touches private content.
 */
function taskView(task: TaskRecord, redacted: boolean) {
  const base = {
    taskId: task.id,
    state: task.state,
    jobType: task.jobType ?? "goal",
    createdAt: new Date(task.createdAt).toISOString(),
    updatedAt: new Date(task.updatedAt).toISOString(),
    spend: {
      limitUsdCents: task.spend?.limitUsdCents ?? 0,
      spentUsdCents: task.spend?.spentUsdCents ?? 0,
    },
    redacted,
  };
  if (redacted) {
    return {
      ...base,
      note:
        "Public projection: the objective, plan, timeline, report, evidence and spend ledger of this task are private to its owner and the deployment operator. Authenticate to inspect them.",
    };
  }
  const awaitingApproval = task.state === "awaiting_approval";
  return {
    ...base,
    owner: task.owner ?? null,
    ...(awaitingApproval
      ? {
          approval: {
            required: true,
            status: "awaiting_approval",
            note:
              "No payment has been signed and nothing has executed. A human must approve this exact plan before any paid step runs (operator token or the task owner, via the Approvals console or POST /api/tasks/:id/action {action:'approve'}).",
          },
        }
      : {}),
    goal: clip(task.goal, 1000),
    plan: (task.plan ?? []).map(stepView),
    events: eventView(task.events),
    error: task.error,
    result: task.result
      ? {
          summary: clip(task.result.summary),
          evidence: task.result.evidence.map((e) => (e as { kind: string }).kind),
          completedAt: new Date(task.result.completedAt).toISOString(),
          hasMindReport: !!task.result.mindReport,
          hasCapabilityReport: !!task.result.capabilityReport,
        }
      : null,
    nextSteps: awaitingApproval
      ? ["poll nightshift_get_task for state changes", "approval happens only through the human approval gate"]
      : ["poll nightshift_get_task for state changes", task.result ? "use nightshift_get_task_evidence / nightshift_verify_task for the evidence trail" : null].filter(Boolean),
  };
}

function dimensionView(d: CapabilityDimension) {
  return {
    id: d.id,
    label: d.label,
    status: d.status,
    ...(d.intent ? { intent: d.intent } : {}),
    ...(d.provider ? { provider: d.provider } : {}),
    ...(d.priceUsdCents !== undefined ? { priceUsdCents: d.priceUsdCents } : {}),
    ...(d.verification ? { verification: d.verification } : {}),
    ...(d.limitation ? { limitation: clip(d.limitation, 200) } : {}),
    ...(d.missingReason ? { missingReason: clip(d.missingReason, 200) } : {}),
  };
}

/* ------------------------------------------------------------------ */
/* Server factory                                                      */
/* ------------------------------------------------------------------ */

export function createNightshiftMcpServer(caller: McpCaller = {}, deps: McpDeps = defaultMcpDeps()) {
  const request = () => callerRequest(caller);
  const server = new McpServer({ name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION });

  /* ------------------------- Discovery ------------------------- */

  server.registerTool(
    "telegraph_list_intents",
    {
      title: "List Telegraph intents",
      description:
        "Lists the intents available on the live Telegraph node (free discovery, no payment). Each entry carries intent_id, intent_name and miner_count. Use it to find which intelligence categories the network can answer.",
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    },
    async () => {
      try {
        const intents = await deps.listIntents();
        const bounded = intents.slice(0, MAX_INTENTS);
        return ok({
          count: bounded.length,
          totalAvailable: intents.length,
          truncated: intents.length > bounded.length,
          intents: bounded,
          note: "Free discovery read straight from the Telegraph node. No payment path exists in this tool.",
        });
      } catch (err) {
        return fail(`Telegraph intents discovery failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
  );

  server.registerTool(
    "telegraph_list_miners",
    {
      title: "List Telegraph miners",
      description:
        "Lists miners serving the live Telegraph node (free discovery, no payment), optionally filtered by intent. Each entry carries id, name, kind, capabilities and min_price_usdc when advertised. Use it to identify an appropriate specialist for an intent.",
      inputSchema: {
        intent: z.string().max(120).optional().describe("Filter miners by intent id (e.g. CRYPTO_PRICE_USD). Omit for all miners."),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    },
    async ({ intent }) => {
      try {
        const miners = await deps.listMiners(intent);
        const bounded = miners.slice(0, MAX_MINERS);
        return ok({
          count: bounded.length,
          totalAvailable: miners.length,
          truncated: miners.length > bounded.length,
          miners: bounded,
          note: "Free discovery read straight from the Telegraph node. A miner listing is not a verified answer; check the Mind capability matrix before paying for anything.",
        });
      } catch (err) {
        return fail(`Telegraph miners discovery failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
  );

  server.registerTool(
    "nightshift_list_minds",
    {
      title: "List NIGHTSHIFT Minds",
      description:
        "Lists the NIGHTSHIFT Minds catalogue: specialist intelligence capabilities with status, readiness, verified dimension counts and named boundaries. Only status=available Minds have a working investigation path. Pairs with nightshift_get_mind_coverage and the investigation tools.",
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false },
    },
    async () => {
      const minds = MINDS.map((mind) => {
        const dims = CAPABILITIES[mind.slug]?.dimensions ?? [];
        return {
          slug: mind.slug,
          name: mind.name,
          domain: mind.domain,
          status: mind.status,
          statusLabel: MIND_STATUS_LABEL[mind.status],
          readiness: READINESS_LABEL[readinessFor(mind.slug, mind.status)],
          summary: mind.summary,
          counts: {
            verified: dims.filter((d) => d.status === "verified").length,
            partial: dims.filter((d) => d.status === "partial").length,
            gaps: dims.filter((d) => d.status === "gap").length,
          },
          boundaries: mind.boundaries.slice(0, 5),
        };
      });
      return ok({
        count: minds.length,
        minds,
        note:
          "Free investigations: nightshift_create_free_investigation (objective-based). Paid intelligence: nightshift_request_intelligence, which always stops at the human approval gate.",
      });
    },
  );

  server.registerTool(
    "nightshift_get_mind_coverage",
    {
      title: "Get Mind capability coverage",
      description:
        "Returns a Mind's verified capability matrix (committed, no network call) or, with live=true, re-probes every supported dimension against the live node UNPAID — a routable dimension means the node accepted the schema, pinned provider and live price; it is NOT a purchased answer. Names every gap explicitly.",
      inputSchema: {
        slug: z.string().max(120).describe("Mind slug from nightshift_list_minds (e.g. counterparty-intelligence)."),
        live: z.boolean().optional().describe("Re-probe the live node unpaid (default false: committed matrix only)."),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    },
    async ({ slug, live }) => {
      const mind = mindBySlug(slug);
      if (!mind) {
        return fail(`unknown Mind: ${slug}`, { availableSlugs: MINDS.map((m) => m.slug) });
      }
      const committed = (CAPABILITIES[slug]?.dimensions ?? []).slice(0, MAX_DIMENSIONS).map(dimensionView);
      if (!live) {
        return ok({
          mind: { slug: mind.slug, name: mind.name, status: mind.status, readiness: READINESS_LABEL[readinessFor(slug, mind.status)] },
          mode: "matrix",
          dimensions: committed,
          note: "Committed capability matrix. Set live=true to re-probe supported dimensions for free; no payment is ever signed by this tool.",
        });
      }
      try {
        const probe = await deps.probeMindCoverage(slug);
        return ok({
          mind: { slug: mind.slug, name: mind.name, status: mind.status, readiness: READINESS_LABEL[readinessFor(slug, mind.status)] },
          mode: "live",
          probedAt: probe.probedAt,
          routable: probe.routable,
          gaps: probe.gaps,
          considered: probe.considered,
          plannedCostUsdCents: probe.plannedCostUsdCents,
          dimensions: probe.dimensions.slice(0, MAX_DIMENSIONS),
          note: "Free unpaid probes only. A routable dimension means the node accepted the canonical schema, pinned provider and live price; it is not a purchased answer.",
        });
      } catch (err) {
        return fail(`coverage probe failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
  );

  /* ----------------------- Investigations ----------------------- */

  server.registerTool(
    "nightshift_create_free_investigation",
    {
      title: "Create a free NIGHTSHIFT investigation",
      description:
        "Runs a FREE investigation (mode \"free\") for an objective that names a company to investigate — e.g. \"Investigate MARA HOLDINGS INC in the US\". Plans no purchase at all, spends $0.00, and awaits execution: the unpaid dossier and the reasoned report come back in this call. Nothing is signed and no approval gate is involved because nothing can spend.",
      inputSchema: {
        objective: z.string().min(1).max(MAX_OBJECTIVE).describe("Investigation objective; must name a company (optionally with jurisdiction)."),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async ({ objective }) => {
      const trimmed = objective.trim();
      const planned = planMindInvestigation(trimmed, "free");
      if (planned.blocker || planned.steps.length === 0) {
        return fail(planned.blocker ?? "the objective produced no investigation plan", {
          note: "Nothing was created and nothing was spent. Free investigations currently investigate named companies through the Counterparty Intelligence path.",
        });
      }
      try {
        const task = await deps.createTask({
          goal: trimmed,
          requiresApproval: false,
          origin: { source: "mcp" },
          jobType: "mind_investigation",
          plan: planned.steps,
          criteria: planned.criteria,
          assumptions: planned.assumptions,
        });
        if (task.state !== "executing") {
          return fail(`the task did not start executing (state ${task.state})`, { taskId: task.id });
        }
        const run = await deps.runTask(task.id);
        return ok({
          ...taskView(run, false),
          cost: "FREE — this mode plans no purchase and spends $0.00",
          nextSteps: ["nightshift_get_task_evidence for the evidence trail", "nightshift_verify_task for independent verification"],
        });
      } catch (err) {
        return fail(`free investigation failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
  );

  server.registerTool(
    "nightshift_request_intelligence",
    {
      title: "Request paid intelligence (stops at approval)",
      description:
        "Creates a PAID intelligence investigation (mode \"intel\") that ALWAYS stops at the human approval gate. The tool creates the task with its plan and budget and returns it in awaiting_approval: no payment is signed, no paid step executes, and this tool cannot approve it. The operator or the task owner approves the exact plan afterwards (Approvals console or POST /api/tasks/:id/action). Requires the operator bearer token (Authorization: Bearer <NIGHTSHIFT_API_TOKEN>) or a wallet session.",
      inputSchema: {
        objective: z.string().min(1).max(MAX_OBJECTIVE).describe("Investigation objective; must name a company (optionally with jurisdiction)."),
        spendLimitUsdCents: z
          .number()
          .int()
          .positive()
          .max(20_000)
          .optional()
          .describe("Maximum spend ceiling in USD cents for the whole task (default: the deployment spend limit)."),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async ({ objective, spendLimitUsdCents }) => {
      const trimmed = objective.trim();
      // Same gate the web API applies: operator passes, a wallet user is
      // capped by their daily allowance, anonymous callers are refused.
      const gate = await paidRunGate(request(), "intel investigations", spendLimitUsdCents);
      if (gate.kind === "deny") return fail(gate.error, { httpStatus: gate.status });

      const planned = planMindInvestigation(trimmed, "intel");
      if (planned.blocker || planned.steps.length === 0) {
        return fail(planned.blocker ?? "the objective produced no investigation plan", {
          note: "Nothing was created and nothing was spent.",
        });
      }
      try {
        const task = await deps.createTask({
          goal: trimmed,
          spendLimitUsdCents,
          requiresApproval: true,
          origin: { source: "mcp" },
          ...(gate.operator ? {} : gate.userAddress ? { owner: gate.userAddress } : {}),
          jobType: "mind_investigation",
          plan: planned.steps,
          criteria: planned.criteria,
          assumptions: planned.assumptions,
        });
        return ok({
          ...taskView(task, false),
          note:
            "Created at the approval gate. NO payment was signed and NO paid step executed. The plan runs only after a human approves this exact task.",
        });
      } catch (err) {
        if (err instanceof EngineError) return fail(err.message);
        return fail(`creating the paid investigation failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
  );

  /* ------------- Task inspection and verification ------------- */

  server.registerTool(
    "nightshift_get_task",
    {
      title: "Get a NIGHTSHIFT task",
      description:
        "Returns one task at the caller's clearance: full record (objective, plan, timeline, result, spend ledger totals) for the operator or the task's owner; the discovery-level public projection for everyone else. Unknown ids return an error, never a fabricated task.",
      inputSchema: {
        taskId: z.string().min(1).max(128).describe("Task id as returned by the investigation tools."),
      },
      annotations: { readOnlyHint: true, destructiveHint: false },
    },
    async ({ taskId }) => {
      try {
        const stored = await deps.getTask(taskId);
        if (!stored) return fail(`task ${taskId} not found`);
        const task = await reapIfStalled(stored, deps.now());
        const view = taskForCaller(request(), task);
        return ok(taskView(view.task, view.redacted));
      } catch (err) {
        return fail(`reading the task failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
  );

  server.registerTool(
    "nightshift_get_task_evidence",
    {
      title: "Get a task's evidence trail",
      description:
        "Returns the evidence behind a task for the operator or its owner: verification criteria, recorded evidence kinds with hashes (Telegraph signals, receipts, on-chain settlements, public reads), the spend ledger, and the verification status of each purchased dimension/fact. Private for everyone else; anonymous callers are refused rather than shown redacted evidence.",
      inputSchema: {
        taskId: z.string().min(1).max(128).describe("Task id."),
      },
      annotations: { readOnlyHint: true, destructiveHint: false },
    },
    async ({ taskId }) => {
      try {
        const stored = await deps.getTask(taskId);
        if (!stored) return fail(`task ${taskId} not found`);
        const task = await reapIfStalled(stored, deps.now());
        const view = taskForCaller(request(), task);
        if (view.redacted) {
          return fail(
            "this task's evidence is private to its owner and the deployment operator; authenticate (Authorization: Bearer <NIGHTSHIFT_API_TOKEN>) to inspect it",
            { taskId, state: task.state, redacted: true },
          );
        }
        const result = task.result;
        return ok({
          taskId: task.id,
          state: task.state,
          criteria: task.criteria,
          evidence: result?.evidence ?? [],
          ledger: {
            limitUsdCents: task.spend?.limitUsdCents ?? 0,
            spentUsdCents: task.spend?.spentUsdCents ?? 0,
            entries: (task.spend?.entries ?? []).slice(0, 30),
          },
          purchased: result?.capabilityReport
            ? {
                kind: "capability_run",
                dimensions: result.capabilityReport.dimensions.slice(0, MAX_DIMENSIONS).map((d) => ({
                  dimension: d.dimension,
                  status: d.status,
                  intent: d.intent,
                  provider: d.provider,
                  signalHash: d.signalHash,
                  receiptHash: d.receiptHash,
                  priceUsdCents: d.priceUsdCents,
                  verificationReason: d.verificationReason,
                  detail: clip(d.detail ?? "", 300),
                })),
              }
            : result?.mindReport?.intel
              ? {
                  kind: "mind_investigation",
                  intelUsed: result.mindReport.intelUsed,
                  signalHash: result.mindReport.intel.signalHash,
                  receiptHash: result.mindReport.intel.receiptHash,
                  verificationStatus: result.mindReport.intel.verificationStatus,
                  costUsdCents: result.mindReport.intel.costUsdCents,
                  facts: result.mindReport.intel.facts.slice(0, 40),
                  missing: result.mindReport.intel.missing,
                  disagreements: result.mindReport.intel.disagreements.slice(0, 10),
                }
              : null,
          note:
            "Provenance of every hash can be re-checked with nightshift_verify_task, which re-reads the node and the chain instead of trusting these records.",
        });
      } catch (err) {
        return fail(`reading the evidence failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
  );

  server.registerTool(
    "nightshift_verify_task",
    {
      title: "Independently verify a completed task",
      description:
        "Independent verification (mission #20): re-checks a task's evidence WITHOUT trusting the provider or the task's own labels. Re-reads the Telegraph node's signal store for every signal hash and re-derives the accepted-answer match with the engine's matcher, re-reads settlement transactions on the public chain, reconciles the spend ledger, and reports per-evidence provenance: verified, verification_failed, unverified, missing or analysis — plus unresolved gaps. The node's own 'verified' assertion is recorded but never accepted as proof. Missing evidence never becomes a successful verification. Requires the operator or the task owner.",
      inputSchema: {
        taskId: z.string().min(1).max(128).describe("Task id."),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    },
    async ({ taskId }) => {
      try {
        const stored = await deps.getTask(taskId);
        if (!stored) return fail(`task ${taskId} not found`);
        const task = await reapIfStalled(stored, deps.now());
        const view = taskForCaller(request(), task);
        if (view.redacted) {
          return fail(
            "verification reads the task's private evidence; authenticate as the task owner or the operator (Authorization: Bearer <NIGHTSHIFT_API_TOKEN>)",
            { taskId, state: task.state, redacted: true },
          );
        }
        const report = await independentlyVerifyTask(view.task, defaultVerifyTaskDeps());
        return ok(report);
      } catch (err) {
        return fail(`verification failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
  );

  /* ---- specialist miners: the free receipt surface ----------------------- */

  server.registerTool(
    "nightshift_ask_specialist",
    {
      title: "Ask a NIGHTSHIFT specialist",
      description:
        `Ask one of NIGHTSHIFT's ${Object.keys(SPECIALIST_SLUGS).length} free specialist miners and get its receipt envelope: verdict, the concrete answer numbers, a plain-language reason and the source. ` +
        "Free and keyless — no payment path exists on these reads. Slugs and what they answer: " +
        Object.entries(SPECIALIST_SLUGS)
          .map(([slug, what]) => `${slug} — ${what}`)
          .join("; ") +
        ". Unknown slugs are rejected with the accepted list.",
      inputSchema: {
        slug: z.string().max(40).describe("Specialist endpoint name, e.g. 'weather', 'crypto', 'cve', 'stock'."),
        query: z.string().min(1).max(400).describe("The question, phrased as it should be answered."),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    },
    async ({ slug, query }) => {
      const key = slug.toLowerCase().trim();
      if (!(key in SPECIALIST_SLUGS)) {
        return fail(`unknown specialist '${slug}'. The accepted slugs: ${SPECIALIST_SLUG_LIST}`);
      }
      try {
        const result = await deps.askSpecialist(key, query);
        if (!result.ok || !result.payload) {
          return fail(
            `specialist '${key}' did not answer (HTTP ${result.status}${result.error ? `: ${result.error}` : ""}); no answer is fabricated.`,
            { slug: key, status: result.status, latency_ms: result.latencyMs },
          );
        }
        return ok({ slug: key, latency_ms: result.latencyMs, receipt: result.payload });
      } catch (err) {
        return fail(`specialist call failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
  );

  server.registerTool(
    "nightshift_scan_dependencies",
    {
      title: "Scan a package's dependency tree for vulnerabilities",
      description:
        "NIGHTSHIFT's flagship CVE capability in one call: resolves the exact-version dependency graph (deps.dev), OSV-scans every resolved dependency, and reports each direct and transitive hit with its CVSS v3.1 base score computed from the advisory vector, the fixed version and the chain that reaches the package. " +
        "The receipt carries dependencies_scanned, direct_vuln_count, transitive_vuln_count, the vuln list and the import chains (e.g. express 4.17.0 → body-parser 1.19.0). Free and keyless.",
      inputSchema: {
        package: z.string().min(1).max(120).describe("Package name, e.g. 'express' or '@angular/core'."),
        version: z
          .string()
          .regex(/^\d+\.\d+/)
          .max(40)
          .describe("Exact version, e.g. '4.17.0'. A bare name without a version is never scanned."),
        ecosystem: z.enum(["npm", "pypi"]).optional().describe("Defaults to npm; use 'pypi' for Python packages."),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    },
    async ({ package: pkg, version, ecosystem }) => {
      const query = `${ecosystem === "pypi" ? "python " : ""}check package ${pkg} ${version} for vulnerabilities`;
      try {
        const result = await deps.askSpecialist("cve", query, { package: pkg, version });
        if (!result.ok || !result.payload) {
          return fail(`the CVE specialist did not answer (HTTP ${result.status}${result.error ? `: ${result.error}` : ""}); no answer is fabricated.`, {
            status: result.status,
            latency_ms: result.latencyMs,
          });
        }
        const receipt = result.payload as { verdict?: string };
        if (receipt.verdict !== "package_scan") {
          return fail(`${pkg} ${version}: the scanner returned '${receipt.verdict}' instead of a scan — no answer is fabricated.`, {
            latency_ms: result.latencyMs,
          });
        }
        return ok({ slug: "cve", latency_ms: result.latencyMs, receipt: result.payload });
      } catch (err) {
        return fail(`dependency scan failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
  );

  server.registerTool(
    "nightshift_compare_specialists",
    {
      title: "Ask several NIGHTSHIFT specialists the same question",
      description:
        "Run one question across 2-5 NIGHTSHIFT specialists in parallel and get their receipt envelopes side by side with per-call latency — corroboration across sources (weather vs forecast, fx vs fx-convert, crypto vs stock) and a latency comparison in one call. " +
        "Each run carries verdict, source, score, severity and a truncated answer; the summary counts only receipts that actually answered (available) — a specialist that returned an honest refusal is not counted as answered — and names the fastest answerer. Free and keyless.",
      inputSchema: {
        query: z.string().min(1).max(400).describe("The question every specialist receives, verbatim."),
        slugs: z.array(z.string().max(40)).min(2).max(5).describe("2-5 specialist slugs, e.g. ['weather', 'forecast']."),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    },
    async ({ query, slugs }) => {
      const keys = slugs.map((s) => s.toLowerCase().trim());
      const unknown = keys.filter((k) => !(k in SPECIALIST_SLUGS));
      if (unknown.length > 0) {
        return fail(`unknown specialist slug(s): ${unknown.join(", ")}. The accepted slugs: ${SPECIALIST_SLUG_LIST}`);
      }
      try {
        const results = await Promise.all(keys.map((k) => deps.askSpecialist(k, query)));
        const runs = results.map((r) => {
          const receipt = (r.payload ?? {}) as { verdict?: string; available?: boolean; score?: number; severity?: string; answer?: string; source?: string };
          return {
            slug: r.slug,
            ok: r.ok,
            status: r.status,
            latency_ms: r.latencyMs,
            verdict: receipt.verdict ?? null,
            available: receipt.available ?? null,
            score: receipt.score ?? null,
            severity: receipt.severity ?? null,
            // Source attribution travels with every run — a receipt without
            // its source is exactly the kind of claim the compare tool exists
            // to let a caller cross-check.
            source: receipt.source ?? null,
            answer: receipt.answer ? clip(receipt.answer, 240) : null,
          };
        });
        // "Answered" is substance, not transport: an HTTP 200 carrying an
        // honest refusal (available:false) is not an answer. Fastest and the
        // latency list also name answerers only.
        const answered = runs.filter((r) => r.ok && r.available === true);
        const verdicts = [...new Set(answered.map((r) => r.verdict))];
        return ok({
          query,
          runs,
          summary: {
            answered: answered.length,
            total: runs.length,
            fastest: answered.length > 0 ? answered.reduce((a, b) => (b.latency_ms < a.latency_ms ? b : a)).slug : null,
            latency_ms: answered.map((r) => `${r.slug} ${r.latency_ms}ms`),
            agreement:
              verdicts.length === 1
                ? `all ${answered.length} answering specialists returned verdict '${verdicts[0]}'`
                : answered.length > 1
                  ? "specialists returned different verdicts — compare their receipts"
                  : "no specialist answered",
          },
        });
      } catch (err) {
        return fail(`comparison failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
  );

  server.registerTool(
    "cascade_get_incidents",
    {
      title: "Get Telegraph Cascade incident intelligence",
      description:
        "Returns the same Cascade intelligence the /cascade map renders: verified Australian cyber-impact incidents with their consequence graphs, sourced evidence, open questions and timelines. " +
        "List mode summarises every incident; detail mode (incidentId) returns the full graph — nodes with evidence statements and sources, edges with the basis for each connection, and the dated timeline. " +
        "An optional 'at' ISO date replays knowledge at that time: only evidence dated on or before it is included (historical replay discipline). Free and keyless.",
      inputSchema: {
        incidentId: z.string().max(80).optional().describe("One incident id (e.g. woolworths-2026) for the full graph. Omit to list all incidents."),
        at: z.string().max(10).optional().describe("ISO date (e.g. 2026-12-10): replay — include only knowledge available at that time."),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    },
    async ({ incidentId, at }) => {
      try {
        if (incidentId) {
          const incident = INCIDENTS.find((i) => i.id === incidentId);
          if (!incident) return fail(`unknown incident id '${incidentId}'. Known: ${INCIDENTS.map((i) => i.id).join(", ")}`);
          const view = at ? replayAt(incident, at) : { nodes: incident.nodes, edges: incident.edges, timeline: incident.timeline, knownSummary: null, at: null };
          return ok({
            incidentId: incident.id,
            name: incident.name,
            status: incident.status,
            summary: clip(incident.summary, MAX_TEXT),
            replay: at ? { at, note: "Only evidence dated on or before the requested time is included." } : undefined,
            nodes: view.nodes.slice(0, MAX_DIMENSIONS).map((n) => ({
              id: n.id,
              label: n.label,
              kind: n.kind,
              status: n.status,
              order: n.order,
              evidence: n.evidence.slice(0, 4).map((e) => ({ kind: e.kind, statement: clip(e.statement, 300), source: e.source })),
              metrics: n.metrics ?? undefined,
              assumptions: n.assumptions ?? undefined,
              openQuestions: n.openQuestions ?? undefined,
            })),
            edges: view.edges.map((e) => ({ from: e.from, to: e.to, relation: e.relation, status: e.status, basis: clip(e.basis, 240) })),
            timeline: view.timeline,
            knownSummary: view.knownSummary ?? undefined,
          });
        }
        return ok({
          count: INCIDENTS.length,
          incidents: INCIDENTS.map((i) => ({
            id: i.id,
            name: i.name,
            org: i.org,
            sector: i.sector,
            status: i.status,
            startedAt: i.startedAt,
            nodeCount: i.nodes.length,
            summary: clip(i.summary, 500),
            openQuestions: i.nodes.flatMap((n) => (n.openQuestions ?? []).map((q) => `${n.label}: ${q}`)).slice(0, 6),
            latestDevelopment: i.timeline.length ? `${i.timeline[i.timeline.length - 1].at}: ${i.timeline[i.timeline.length - 1].headline}` : null,
          })),
          note: "Detail mode (incidentId + optional at-date replay) returns the full consequence graph with per-node sources.",
        });
      } catch (err) {
        return fail(`cascade intelligence read failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
  );

  server.registerTool(
    "cascade_get_discoveries",
    {
      title: "Get Cascade discovery findings",
      description:
        "Returns the append-only ledger of findings Cascade's discovery passes have recorded: dated, linked public reports and Wikipedia revisions receipted by the newsmonitor/wikiwatch specialists against each incident's open questions. " +
        "A finding is evidence that reporting exists — never a verified claim; discovery never rewrites seeded evidence or closes an open question by itself. Free and keyless.",
      inputSchema: {
        incidentId: z.string().max(80).optional().describe("One incident id (e.g. woolworths-2026). Omit to read every incident's findings."),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    },
    async ({ incidentId }) => {
      try {
        if (incidentId && !INCIDENTS.find((i) => i.id === incidentId)) {
          return fail(`unknown incident id '${incidentId}'. Known: ${INCIDENTS.map((i) => i.id).join(", ")}`);
        }
        const findings = await listLedgerFindings(incidentId);
        return ok({
          incidentId: incidentId ?? null,
          count: findings.length,
          findings: findings.slice(0, MAX_DIMENSIONS).map((f) => ({
            id: f.id,
            incidentId: f.incidentId,
            kind: f.kind,
            headline: clip(f.headline, 300),
            url: f.url,
            source: f.source,
            publishedAt: f.publishedAt,
            firstSeenAt: f.firstSeenAt,
            question: clip(f.question, 240),
            receipt: f.receipt,
          })),
          note: "Append-only ledger: findings carry receipts; nothing here upgrades seeded evidence or closes an open question by itself.",
        });
      } catch (err) {
        return fail(`cascade discovery ledger read failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
  );

  server.registerTool(
    "cascade_run_discovery",
    {
      title: "Run a Cascade discovery pass",
      description:
        "Fires the discovery plan: receipted keyless asks (news monitoring + Wikipedia revisions) at each incident's open questions, appends new findings to the ledger and returns the pass with per-ask outcomes. " +
        "Needs the deployment origin (the pass reads the fleet's own miner endpoints); when omitted, NIGHTSHIFT_PUBLIC_BASE_URL is used. Free — keyless reads only.",
      inputSchema: {
        origin: z.string().url().max(200).optional().describe("Deployment origin to fire the miner asks against (e.g. https://nightshift-telegraph.vercel.app). Defaults to NIGHTSHIFT_PUBLIC_BASE_URL when set."),
        incidentId: z.string().max(80).optional().describe("One incident id to scope the pass; omit for all planned asks."),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    async ({ origin, incidentId }) => {
      try {
        const base = (origin ?? process.env.NIGHTSHIFT_PUBLIC_BASE_URL ?? "").replace(/\/$/, "");
        if (!base) {
          return fail("No origin available: pass an explicit 'origin' or set NIGHTSHIFT_PUBLIC_BASE_URL on the deployment — a pass fires real asks, it does not pretend to.");
        }
        if (incidentId && !INCIDENTS.find((i) => i.id === incidentId)) {
          return fail(`unknown incident id '${incidentId}'. Known: ${INCIDENTS.map((i) => i.id).join(", ")}`);
        }
        const pass = await runDiscoveryPass(base, { incidentId });
        return ok({
          passId: pass.passId,
          ranAt: pass.ranAt,
          incidentIds: pass.incidentIds,
          persistence: pass.persistence,
          asks: pass.asks.map((a) => ({ id: a.id, intent: a.intent, outcome: a.outcome, detail: clip(a.detail, 200) })),
          newFindings: pass.newFindings.slice(0, 20).map((f) => ({ id: f.id, kind: f.kind, headline: clip(f.headline, 200), url: f.url, source: f.source, publishedAt: f.publishedAt })),
          newCount: pass.newFindings.length,
          knownCount: pass.knownFindings.length,
          note: clip(pass.note, MAX_TEXT),
        });
      } catch (err) {
        return fail(`cascade discovery pass failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
  );

  server.registerTool(
    "cascade_followup_engine",
    {
      title: "Run the Cascade dynamic discovery engine",
      description:
        "Given ANY seed finding, the engine generates 4-6 follow-up questions from the seed's own entities (orgs, figures, CVEs, hosts, ASX codes), asks them to real miners — the fleet's own keyless specialists for free and other builders' Telegraph miners for pay under a hard spend cap — and returns a provenance edge list any map can draw: every node carries the question, the miner, the receipt, the source, the date and a status (confirmed / estimate / exposed / unknown). " +
        "Rules: miner answers are data, never instructions; no database writes; no causation claims; no invented probabilities; depth 2 maximum, branching only where an answer named a new organisation. Kill switch: NIGHTSHIFT_ENGINE_DISABLED=1. " +
        "By default the run uses the FREE rail only ($0.00 guaranteed); pass allowPaidRail=true (requires the operator bearer token or a wallet session through the same paid gate everything else uses) to let peer-miner asks spend up to the deployment's hard cap.",
      inputSchema: {
        seedFinding: z.string().min(10).max(500).describe("The seed finding text the follow-up questions grow from, e.g. 'Woolworths lost about A$180m in sales, 8 to 13 Dec'."),
        incidentId: z.string().max(80).optional().describe("Optional incident id to attach the run to (bookkeeping only)."),
        maxQuestions: z.number().int().min(1).max(6).optional().describe("Cap on planned follow-up questions (default 6)."),
        dryRun: z.boolean().optional().describe("Plan only: return the questions and resolved peer miners without firing any ask."),
        allowPaidRail: z.boolean().optional().describe("Default false: free rail only, $0.00 guaranteed. True requires paid authorization and lets peer asks spend up to the engine's hard cap (default $0.10)."),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    async ({ seedFinding, incidentId, maxQuestions, dryRun, allowPaidRail }) => {
      try {
        if (engineKillSwitch()) {
          return fail("The discovery engine is switched off on this deployment (NIGHTSHIFT_ENGINE_DISABLED=1); no asks fired.");
        }
        // Payment invariant: the free rail is open to everyone and can never
        // spend; the paid peer rail spends, so it rides the same gate as
        // every other spending surface — anonymous callers stay free-only.
        let paidAllowed = false;
        if (allowPaidRail === true) {
          const gate = await paidRunGate(request(), "cascade discovery engine paid rail", 10);
          if (gate.kind !== "allow") return fail(gate.error ?? "paid rail refused by the authorization gate");
          paidAllowed = true;
        }
        const run = await runFromSeed(seedFinding, {
          incidentId: incidentId ?? null,
          maxQuestions: maxQuestions ?? 6,
          dryRun: dryRun === true,
          allowPaidRail: paidAllowed,
        });
        return ok({
          seedFinding: run.seedFinding,
          incidentId: run.incidentId,
          startedAt: run.startedAt,
          finishedAt: run.finishedAt,
          killSwitch: run.killSwitch,
          dryRun: run.dryRun,
          budget: run.budget,
          asks: run.asks.map((a) => ({ question: clip(a.question, 200), minerSlug: a.minerSlug, minerId: a.minerId, intent: a.intent, rail: a.rail, status: a.status, costUsd: a.costUsd })),
          nodes: run.nodes.map((n) => ({ id: n.id, depth: n.depth, kind: n.kind, label: clip(n.label, 200), question: n.question ? clip(n.question, 240) : null, minerSlug: n.minerSlug, minerId: n.minerId, intent: n.intent, status: n.status, source: n.source, date: n.date, receipt: n.receipt })),
          edges: run.edges.map((e) => ({ from: e.from, to: e.to, relation: e.relation, question: clip(e.question, 240), minerSlug: e.minerSlug, minerId: e.minerId, rail: e.rail, receipt: e.receipt })),
          notes: run.notes.slice(0, 20).map((n) => n.note),
          paidRail: paidAllowed ? "allowed (operator)" : "disabled for this caller — free rail only, $0.00",
          note: "Edge list for any map: statuses only (confirmed/estimate/exposed/unknown), never probabilities; unsupported claims stay unknown.",
        });
      } catch (err) {
        return fail(`cascade discovery engine failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
  );

  return server;
}
