import { NextRequest, NextResponse } from "next/server";
import { getAllow404, jsonHeaders, param, postJson, roundNum } from "@/lib/minerx";
import { postToGet } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 specialist — PACKAGE_SUPPLY_RISK_CHECK.
 *
 * "Is some-package safe to depend on?" — answered from the registries
 * themselves, keyless: the npm/PyPI registry returns existence, latest
 * version, maintainers, last publish and dependency count, and OSV.dev
 * returns the known-vulnerability set. The scored field is latest_version
 * (mirrored under version), with known_vulnerabilities carrying the OSV
 * count. A package that does not exist is package_not_found — never a
 * guessed verdict.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

const MAX_QUERY = 300;

interface RegistryAnswer {
  available: boolean;
  verdict: "ok" | "package_not_found" | "package_not_identified" | "ecosystem_unsupported" | "upstream_error";
  package: string | null;
  ecosystem: string | null;
  latest_version: string | null;
  version: string | null;
  maintainers: number | null;
  last_published_at: string | null;
  dependency_count: number | null;
  known_vulnerabilities: number | null;
  vulnerability_ids: string[] | null;
  risk_notes: string[] | null;
  source: string;
  retrieved_at: string;
  answer: string | null;
  confidence: number;
  reason: string;
}

function answer(partial: Partial<RegistryAnswer> & Pick<RegistryAnswer, "verdict" | "confidence" | "reason">): RegistryAnswer {
  const out: RegistryAnswer = {
    available: false,
    package: null,
    ecosystem: null,
    latest_version: null,
    version: null,
    maintainers: null,
    last_published_at: null,
    dependency_count: null,
    known_vulnerabilities: null,
    vulnerability_ids: null,
    risk_notes: null,
    source: "npm registry / PyPI + OSV.dev (keyless)",
    retrieved_at: new Date().toISOString(),
    answer: null,
    ...partial,

  };
  if (out.answer == null && out.reason) out.answer = out.reason;
  return out;
}

interface NpmPackument {
  "dist-tags"?: { latest?: string };
  time?: Record<string, string>;
  maintainers?: unknown[];
  versions?: Record<string, { dependencies?: Record<string, string> }>;
}

interface PyPIRelease {
  info?: { version?: string; requires_dist?: string[] };
  releases?: Record<string, { upload_time?: string }[]>;
}

interface OsvResponse {
  vulns?: { id?: string }[];
}

/** Registry facts for one ecosystem. Everything here is a registry fact,
 *  not a judgment; risk_notes are the measurable flags only. */
async function registryFacts(name: string, ecosystem: string) {
  if (ecosystem === "npm") {
    const { status, body } = await getAllow404<NpmPackument>(`https://registry.npmjs.org/${encodeURIComponent(name)}`, 15_000);
    if (status === 404 || !body || typeof body !== "object") return { found: false as const };
    const latest = body["dist-tags"]?.latest ?? null;
    const publishTimes = body.time ?? {};
    const lastPublished = latest ? (publishTimes[latest] ?? null) : null;
    const latestDeps = latest ? (body.versions?.[latest]?.dependencies ?? {}) : {};
    return {
      found: true as const,
      latestVersion: latest,
      lastPublishedAt: lastPublished,
      maintainers: body.maintainers?.length ?? null,
      dependencyCount: Object.keys(latestDeps).length,
    };
  }
  if (ecosystem === "pypi") {
    const { status, body } = await getAllow404<PyPIRelease>(`https://pypi.org/pypi/${encodeURIComponent(name)}/json`, 15_000);
    if (status === 404 || !body || typeof body !== "object") return { found: false as const };
    const uploadTimes = Object.values(body.releases ?? {})
      .flat()
      .map((f) => f.upload_time)
      .filter((t): t is string => typeof t === "string")
      .sort();
    return {
      found: true as const,
      latestVersion: body.info?.version ?? null,
      lastPublishedAt: uploadTimes.at(-1) ?? null,
      maintainers: null,
      dependencyCount: body.info?.requires_dist?.length ?? null,
    };
  }
  return { found: false as const, unsupported: true as const };
}

async function osvVulns(name: string, ecosystem: string): Promise<{ count: number; ids: string[] }> {
  const eco = ecosystem === "pypi" ? "PyPI" : "npm";
  try {
    const body = await postJson<OsvResponse>("https://api.osv.dev/v1/query", { package: { name, ecosystem: eco } }, 15_000);
    const ids = (body.vulns ?? []).map((v) => v.id ?? "").filter(Boolean);
    return { count: ids.length, ids: ids.slice(0, 10) };
  } catch {
    // OSV read failed: the vulnerability dimension is unavailable, not zero.
    return { count: -1, ids: [] };
  }
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const query = param(url, ["query", "q"]);
  const stated = param(url, ["package", "name"]);
  const ecoParam = (param(url, ["ecosystem"]) || "").toLowerCase();
  const source = (stated || query || "").trim().slice(0, MAX_QUERY);

  if (!source) {
    return NextResponse.json(
      answer({ verdict: "package_not_identified", confidence: 0.01, reason: "No package name in the request — nothing is guessed." }),
      { headers: jsonHeaders(60, 600) },
    );
  }
  // npm names: scoped packages (@scope/pkg). Extraction order: stated param,
  // quoted name, an explicit "… (npm|pip|pypi) package X" / "package X"
  // phrase, "install X", then a bare token like "express 4.17.0". Prose with
  // no recognizable package never falls through to the first word — that
  // once scanned a package literally named "What".
  const quoted = source.match(/["'`]([^"'`]{1,214})["'`]/);
  const pkgPhrase =
    source.match(/\b(?:npm|pip|pypi)\s+package\s+([@A-Za-z0-9._/-]+)/i) ??
    source.match(/\bpackage\s+([@A-Za-z0-9._/-]+)/i);
  const installVerb = source.match(/\b(?:install|add)\s+([@A-Za-z0-9._/-]+)/i);
  const bare = /^[\w.@/-]+$/.test(source) ? source : "";
  const name = (stated || quoted?.[1] || pkgPhrase?.[1] || installVerb?.[1] || bare || "")
    .replace(/@[\^~<>=\d].*$/, "")
    .replace(/^install\s+/i, "")
    .trim();
  if (!name || name.length > 214) {
    return NextResponse.json(
      answer({ verdict: "package_not_identified", package: source, confidence: 0.01, reason: `No package name could be recovered from "${source}".` }),
      { headers: jsonHeaders(60, 600) },
    );
  }
  const ecosystem = ["npm", "pypi"].includes(ecoParam)
    ? ecoParam
    : /\.(whl|tar\.gz)$/i.test(name) || /^pip\s/i.test(source)
      ? "pypi"
      : "npm";

  try {
    const facts = await registryFacts(name, ecosystem);
    if ("unsupported" in facts) {
      return NextResponse.json(
        answer({ verdict: "ecosystem_unsupported", package: name, ecosystem, confidence: 0.9, reason: `Ecosystem "${ecosystem}" is not supported; npm and PyPI are.` }),
        { headers: jsonHeaders(300, 3600) },
      );
    }
    if (!facts.found) {
      return NextResponse.json(
        answer({ verdict: "package_not_found", package: name, ecosystem, confidence: 0.85, reason: `"${name}" does not exist in the ${ecosystem} registry.` }),
        { headers: jsonHeaders(300, 3600) },
      );
    }

    const vulns = await osvVulns(name, ecosystem);
    const notes: string[] = [];
    if (facts.maintainers === 1) notes.push("single maintainer — bus-factor risk");
    if (facts.lastPublishedAt) {
      const ageDays = Math.round((Date.now() - new Date(facts.lastPublishedAt).getTime()) / 86_400_000);
      if (ageDays > 365) notes.push(`unpublished for ${ageDays} days`);
    }
    if (vulns.count > 0) notes.push(`${vulns.count} known vulnerabilities`);
    if (vulns.count === -1) notes.push("vulnerability feed unavailable");

    return NextResponse.json(
      answer({
        available: true,
        verdict: "ok",
        package: name,
        ecosystem,
        latest_version: facts.latestVersion,
        version: facts.latestVersion,
        maintainers: facts.maintainers,
        last_published_at: facts.lastPublishedAt,
        dependency_count: facts.dependencyCount,
        known_vulnerabilities: vulns.count === -1 ? null : roundNum(vulns.count),
        vulnerability_ids: vulns.count > 0 ? vulns.ids : [],
        risk_notes: notes,
        confidence: vulns.count === -1 ? 0.8 : 0.95,
        reason:
          `${name}@${facts.latestVersion ?? "?"} read live from the ${ecosystem} registry` +
          (vulns.count === -1
            ? "; OSV.dev was unreachable, so the vulnerability dimension is unavailable rather than zero."
            : `; OSV.dev lists ${vulns.count} known vulnerabilit${vulns.count === 1 ? "y" : "ies"}.`),
        answer:
          `${name} is at ${facts.latestVersion ?? "an unknown version"} on ${ecosystem === "npm" ? "npm" : "PyPI"}` +
          (vulns.count > 0
            ? `, with ${vulns.count} known vulnerabilities (OSV.dev).`
            : vulns.count === 0
              ? ", with no known vulnerabilities (OSV.dev)."
              : "."),
      }),
      { headers: jsonHeaders(120, 900) },
    );
  } catch (err) {
    return NextResponse.json(
      answer({
        verdict: "upstream_error",
        package: name,
        ecosystem,
        confidence: 0,
        reason: `Registry read failed (${err instanceof Error ? err.message : String(err)}); no verdict is guessed.`,
      }),
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }
}

// Every execution is recorded in the miner activity log; the response the
// network sees is unchanged whether recording succeeds or fails.
// minerId 0 = the node assigns the registration id when this specialist is
// registered; the roster entry lands then.
const route = minerRoute({ slug: "nightshift-package", minerId: 0, intents: ["PACKAGE_SUPPLY_RISK_CHECK"] }, handle);
/** The network may ask with any request body shape: POST is the same
 *  receipted GET with the body flattened into query params. */
export const GET = route;
export const POST = postToGet(route);