import { NextRequest, NextResponse } from "next/server";
import { jsonHeaders, param } from "@/lib/minerx";
import { postToGet } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";
import dns from "node:dns";

/**
 * Track 1 specialist — serves the canonical intent EMAIL_SECURITY_GENERAL.
 *
 * "Is acme.com protected against email spoofing?" → the domain's published
 * mail-security posture, read live from public DNS through the system
 * recursive resolvers (node:dns, keyless, exactly like the dns miner):
 * MX (who receives mail), the apex TXT SPF record (+ its -all/~all/+all/?all
 * qualifier), the _dmarc TXT policy (reject/quarantine/none), and DKIM
 * presence across the common selector names. The scored fields carry each
 * fact (mx_present, spf_all_qualifier, dmarc_policy, dkim_selectors_found,
 * spoofable); `label` carries the posture: protected / partial / unprotected
 * / no_mail_records. A domain with no NS at all is answered
 * domain_not_resolving — an unregistered or parked name is a finding, not an
 * error. Nothing is guessed from a failed read: that is upstream_error.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

interface DnsClient {
  resolveNs(name: string): Promise<string[]>;
  resolveMx(name: string): Promise<Array<{ exchange: string; priority: number }>>;
  resolveTxt(name: string): Promise<string[][]>;
  resolve4?(name: string): Promise<string[]>;
  resolve6?(name: string): Promise<string[]>;
}

function defaultDnsClient(): DnsClient {
  const r = new dns.promises.Resolver({ timeout: 8000, tries: 3 });
  return {
    resolveNs: (n) => r.resolveNs(n),
    resolveMx: (n) => r.resolveMx(n),
    resolveTxt: (n) => r.resolveTxt(n),
    resolve4: (n) => r.resolve4(n),
    resolve6: (n) => r.resolve6(n),
  };
}

let dnsClient: DnsClient = defaultDnsClient();

/** Test hook — hermetic tests install a canned resolver; never set outside vitest. */
export function __setEmailsecDnsForTests(client: DnsClient | null): void {
  dnsClient = client ?? defaultDnsClient();
}

/** DKIM selectors probed by name: the deployed defaults of the major mail
 *  platforms plus the generic conventions (16 names). Presence of any is a
 *  finding; the absence of all is honest "none publicly discoverable" —
 *  absence is never proof of no DKIM, and the answer says so. */
const DKIM_SELECTORS = [
  "google", "default", "selector1", "selector2", "k1", "k2", "s1", "s2",
  "dkim", "mail", "smtp", "zoho", "mx", "dkim1", "dkim2", "m1",
];

const DOMAIN_RE = /\b[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)+\b/i;
const BAD_LABELS = new Set(["e", "g", "i", "png", "jpg", "jpeg", "gif", "css", "js", "html", "pdf", "svg", "webp", "json", "yml", "yaml", "md", "txt", "wikipedia", "example", "domain", "email"]);

function joinTxt(chunks: string[][]): string[] {
  return chunks.map((c) => c.join(""));
}

function domainFromQuestion(q: string | null): string | null {
  const text = (q ?? "").trim();
  if (!text) return null;
  const quoted = text.match(/["'\u201c\u201d\u2018\u2019]([^"'\u201c\u201d\u2018\u2019]{3,120})["'\u201c\u201d\u2018\u2019]/);
  const candidates: string[] = [];
  if (quoted?.[1]?.trim()) candidates.push(quoted[1].trim());
  candidates.push(text);
  for (const cand of candidates) {
    const m = cand.match(DOMAIN_RE);
    if (m) {
      const labels = m[0].toLowerCase().split(".");
      const tld = labels[labels.length - 1];
      if (tld.length >= 2 && !BAD_LABELS.has(tld)) return m[0].toLowerCase();
    }
  }
  return null;
}

interface EmailSecAnswer {
  available: boolean;
  verified: boolean;
  verdict: "assessed" | "domain_not_identified" | "domain_not_resolving" | "upstream_error";
  domain: string | null;
  record_type: string | null;
  lookup_ok: boolean | null;
  registered: boolean | null;
  mx_present: boolean | null;
  mx_hosts: string[] | null;
  spf_present: boolean | null;
  spf_record: string | null;
  spf_all_qualifier: string | null;
  dmarc_present: boolean | null;
  dmarc_policy: string | null;
  dmarc_record: string | null;
  dkim_selectors_found: string[] | null;
  spoofable: boolean | null;
  label: string | null;
  source: string;
  retrieved_at: string;
  as_of: string | null;
  summary: string | null;
  answer: string | null;
  confidence: number;
  reason: string;
}

function answer(partial: Partial<EmailSecAnswer> & Pick<EmailSecAnswer, "verdict" | "confidence" | "reason">): EmailSecAnswer {
  const out: EmailSecAnswer = {
    available: false,
    verified: false,
    domain: null,
    record_type: null,
    lookup_ok: null,
    registered: null,
    mx_present: null,
    mx_hosts: null,
    spf_present: null,
    spf_record: null,
    spf_all_qualifier: null,
    dmarc_present: null,
    dmarc_policy: null,
    dmarc_record: null,
    dkim_selectors_found: null,
    spoofable: null,
    label: null,
    source: "Public DNS via system recursive resolvers (node:dns, keyless)",
    retrieved_at: new Date().toISOString(),
    as_of: null,
    summary: null,
    answer: null,
    ...partial,
  };
  if (out.summary == null && out.reason) out.summary = out.reason;
  if (out.answer == null && out.reason) out.answer = out.reason;
  if (out.verified == null) out.verified = out.available;
  return out;
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const query = param(url, ["query", "q"]);
  const statedDomain = param(url, ["domain", "host", "site"]);
  const statedEmail = param(url, ["email", "address"]);
  const emailDomain = statedEmail?.includes("@") ? statedEmail.split("@").pop() : null;
  const domain = (emailDomain || statedDomain || domainFromQuestion(query) || "").toLowerCase().trim().replace(/\.+$/, "");
  // EMAIL_SECURITY_GENERAL's request builder sends the record type it wants
  // checked (e.g. MX or TXT). The scored field `lookup_ok` is true when that
  // specific DNS lookup answered with status 0 (NOERROR) and false otherwise —
  // the DNS status of the requested read, independent of the posture facts.
  const recordType = (param(url, ["record_type", "type", "rrtype", "record"]) || "").trim().toUpperCase();

  // Resolve the DNS query the intent's request builder names. Returns
  // { lookup_ok } — true only when the resolver answered NOERROR.
  const lookupRequested = async (): Promise<boolean> => {
    const type = recordType || "NS";
    // DNS status semantics: NOERROR with zero records (ENODATA in node:dns)
    // is a SUCCESSFUL lookup of status 0 — the name exists, the type simply
    // has no records. Only NXDOMAIN/ENOTFOUND, SERVFAIL and timeouts count as
    // a failed lookup. Grading lookup_ok against the DNS protocol status is
    // why this distinction exists (a gmail.com-style TXT miss is NOERROR).
    const one = (name: string, fn: () => Promise<unknown>) =>
      fn().then(
        () => true,
        (err: NodeJS.ErrnoException) => err?.code === "ENODATA",
      );
    if (type === "MX") return one(domain, () => dnsClient.resolveMx(domain));
    if (type === "DKIM" || type === "SPF") return one(domain, () => dnsClient.resolveTxt(domain));
    if (type === "DMARC") return one(`_dmarc.${domain}`, () => dnsClient.resolveTxt(`_dmarc.${domain}`));
    if (type === "A") return one(domain, () => (dnsClient.resolve4 ? dnsClient.resolve4(domain) : dnsClient.resolveNs(domain)));
    if (type === "AAAA") return one(domain, () => (dnsClient.resolve6 ? dnsClient.resolve6(domain) : dnsClient.resolveNs(domain)));
    if (type === "NS") return one(domain, () => dnsClient.resolveNs(domain));
    return one(domain, () => dnsClient.resolveTxt(domain));
  };

  if (!domain || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain)) {
    return NextResponse.json(
      answer({ verdict: "domain_not_identified", confidence: 0.01, reason: "No domain to assess in the request — nothing is looked up or guessed." }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  const settle = async <T>(p: Promise<T>): Promise<{ ok: boolean; value: T | null; code: string }> => {
    try {
      return { ok: true, value: await p, code: "" };
    } catch (err) {
      return { ok: false, value: null, code: (err as NodeJS.ErrnoException).code ?? "ERROR" };
    }
  };

  try {
    // Core wave first — the four posture facts. The 10 DKIM selector probes
    // run as a second wave: a 13-parallel burst made the heaviest read
    // (google.com's apex TXT) drop while small answers lived.
    const [nsR, mxR, txtR, dmarcR] = await Promise.all([
      settle(dnsClient.resolveNs(domain)),
      settle(dnsClient.resolveMx(domain)),
      settle(dnsClient.resolveTxt(domain)),
      settle(dnsClient.resolveTxt(`_dmarc.${domain}`)),
    ]);
    // DKIM selector probes run in waves of 8: a 13-parallel burst made the
    // heaviest read (google.com's apex TXT) drop while small answers lived,
    // and 16 parallel would be worse; two waves keep the burst small.
    let dkimR: Array<{ ok: boolean; value: string[][] | null; code: string }> = [];
    if ((mxR.value?.length ?? 0) > 0 || nsR.ok) {
      const probe = (sel: string) => settle(dnsClient.resolveTxt(`${sel}._domainkey.${domain}`));
      const wave1 = await Promise.all(DKIM_SELECTORS.slice(0, 8).map(probe));
      const wave2 = await Promise.all(DKIM_SELECTORS.slice(8).map(probe));
      dkimR = [...wave1, ...wave2];
    }

    // The intent's scored read: did the requested DNS lookup answer NOERROR?
    const lookupOk = await lookupRequested();

    const nsRecords = nsR.ok ? nsR.value : null;
    const mxRecords = mxR.ok ? mxR.value : null;
    const apexTxt = txtR.ok ? joinTxt(txtR.value ?? []) : null;
    const dmarcTxt = dmarcR.ok ? joinTxt(dmarcR.value ?? []) : null;

    // No NS and no MX and no apex TXT: the name does not exist publicly.
    if (!nsRecords?.length && !mxRecords?.length && !apexTxt?.length) {
      const unresolvable = nsR.code === "ENOTFOUND" || nsR.code === "NXDOMAIN";
      return NextResponse.json(
        answer({
          available: true,
          verified: true,
          verdict: unresolvable ? "domain_not_resolving" : "assessed",
          domain,
          record_type: recordType || null,
          lookup_ok: lookupOk,
          registered: false,
          mx_present: false,
          mx_hosts: [],
          spf_present: false,
          spf_record: null,
          spf_all_qualifier: null,
          dmarc_present: false,
          dmarc_policy: null,
          dmarc_record: null,
          dkim_selectors_found: [],
          spoofable: true,
          label: "no_mail_records",
          confidence: unresolvable ? 0.85 : 0.7,
          reason: unresolvable
            ? `"${domain}" does not resolve in public DNS (NS lookup ${nsR.code}) — unregistered or without nameservers; no mail-security records exist to read.`
            : `"${domain}" resolves but publishes no NS, MX or TXT records — no mail-security posture is announced.`,
        }),
        { headers: jsonHeaders(300, 3600) },
      );
    }

    const mxHosts = (mxRecords ?? []).map((m) => m.exchange).filter(Boolean);
    const mxPresent = mxHosts.length > 0;
    const spfRecord = (apexTxt ?? []).find((t) => t.toLowerCase().startsWith("v=spf1")) ?? null;
    // Qualifier must sit in all-mechanism position: start/space, then the
    // qualifier char, then "all", then whitespace/;/end. A bare \b before
    // "-"/"+" never fires (both non-word chars) — " -all" would not match.
    const ownSpfQualifier = spfRecord?.match(/(?:^|\s)([+~?-])all(?=[\s;]|$)/i)?.[1] ?? null;
    // RFC 7208 §6.1: a record without an all mechanism but with
    // redirect=<host> borrows the target record's evaluation, INCLUDING its
    // all qualifier. gmail.com publishes exactly this shape
    // ("v=spf1 redirect=_spf.google.com"), so reading the bare apex record
    // used to report "all-qualifier absent" and drive an honest domain
    // (gmail.com) into the unprotected bucket. include: does NOT borrow all
    // — its match scope ends inside the include — so only redirect is
    // followed, bounded at 3 hops / 6 lookups. (2026-12-29)
    let spfQualifier = ownSpfQualifier;
    let spfRedirectChain: string[] = [];
    if (spfRecord && !spfQualifier) {
      let current = spfRecord;
      for (let hop = 0, lookups = 0; hop < 3 && lookups < 6; hop += 1) {
        const redirect = current.match(/(?:^|\s)redirect=([a-z0-9._-]+)(?=[\s;]|$)/i)?.[1];
        if (!redirect) break;
        const hopSettle = await settle(dnsClient.resolveTxt(redirect));
        lookups += 1;
        const next = hopSettle.ok ? (joinTxt(hopSettle.value ?? []) ?? []).find((t) => t.toLowerCase().startsWith("v=spf1")) ?? null : null;
        spfRedirectChain.push(redirect);
        if (!next) break;
        const hopQualifier = next.match(/(?:^|\s)([+~?-])all(?=[\s;]|$)/i)?.[1] ?? null;
        if (hopQualifier) {
          spfQualifier = hopQualifier;
          break;
        }
        current = next;
      }
    }
    const spfStrict = spfQualifier === "-" || spfQualifier === "~";
    const dmarcRecord = (dmarcTxt ?? []).find((t) => t.toLowerCase().startsWith("v=dmarc1")) ?? null;
    const dmarcPolicy = dmarcRecord?.match(/\bp=([a-z]+)/i)?.[1]?.toLowerCase() ?? null;
    // DKIM "found" requires a REAL public key: a DKIM record whose p= tag is
    // empty means "no key / revoked" (RFC 6376 §3.6.1) — wildcard zones like
    // example.com answer every selector with "v=DKIM1; p=", and counting
    // those as published selectors would claim DKIM validity that does not
    // exist. Empty-key hits are reported honestly instead of counted.
    const hasDkimKey = (rec: string): boolean => {
      const p = rec.match(/\bp=\s*([^;]*)/i)?.[1]?.trim() ?? "";
      return p.length > 0;
    };
    const dkimRec = (r: { ok: boolean; value: string[][] | null } | undefined) =>
      r?.ok ? (r.value ?? []).map((chunks) => chunks.join("").toLowerCase()) : [];
    const dkimFound = DKIM_SELECTORS.filter((_, i) =>
      dkimRec(dkimR[i]).some((rec) => rec.startsWith("v=dkim1") && hasDkimKey(rec)),
    );
    const dkimEmptyKey = DKIM_SELECTORS.filter((_, i) =>
      dkimRec(dkimR[i]).some((rec) => rec.startsWith("v=dkim1") && !hasDkimKey(rec)),
    );

    const spoofable = !spfRecord || spfQualifier === "+" || spfQualifier === "?" || !dmarcRecord || dmarcPolicy === "none" || dmarcPolicy === null;
    // "protected" gates on the published policies alone (DMARC reject with a
    // strict SPF all-qualifier is spoof-resistant on its own — DMARC passes
    // on either aligned SPF or DKIM, and our selector probe only tries common
    // selector names, so a DKIM miss here is never evidence of absence).
    const label = !mxPresent && !spfRecord && !dmarcRecord
      ? "no_mail_records"
      : spoofable
        ? "unprotected"
        : dmarcPolicy === "reject" && spfStrict
          ? "protected"
          : "partial";

    const facts: string[] = [];
    facts.push(mxPresent ? `MX → ${mxHosts.slice(0, 3).join(", ")}` : "no MX records");
    facts.push(
      spfRecord
        ? `SPF present (all-qualifier ${spfQualifier ?? "absent"}${spfRedirectChain.length ? `, followed redirect ${spfRedirectChain.join(" → ")}` : ""})`
        : "no SPF record",
    );
    facts.push(dmarcRecord ? `DMARC p=${dmarcPolicy ?? "unspecified"}` : "no DMARC record");
    facts.push(dkimFound.length
      ? `DKIM selectors with published keys found: ${dkimFound.join(", ")}${dkimEmptyKey.length ? ` (plus ${dkimEmptyKey.length} selector name(s) answering with empty-key DKIM records — p= empty, no valid key)` : ""}`
      : dkimEmptyKey.length
        ? `no selector with a published DKIM key among the ${DKIM_SELECTORS.length} common names probed — the ${dkimEmptyKey.length} name(s) that answered carry empty-key DKIM records (p= empty, i.e. revoked/no key), so no valid DKIM is discoverable`
        : `no DKIM record publicly discoverable under the ${DKIM_SELECTORS.length} common selector names probed (DKIM may still exist on an unpublished selector — absence here is not proof of absence)`);
    const posture = label === "protected"
      ? "spoof-resistant posture"
      : label === "partial"
        ? "usable but not fully strict posture"
        : label === "no_mail_records"
          ? "no published mail role — spoofing is not meaningful for it, but the absence itself is the finding"
          : "spoofable posture";

    return NextResponse.json(
      answer({
        available: true,
        verified: true,
        verdict: "assessed",
        domain,
        record_type: recordType || null,
        lookup_ok: lookupOk,
        registered: Boolean(nsRecords?.length),
        mx_present: mxPresent,
        mx_hosts: mxHosts,
        spf_present: Boolean(spfRecord),
        spf_record: spfRecord,
        spf_all_qualifier: spfQualifier,
        dmarc_present: Boolean(dmarcRecord),
        dmarc_policy: dmarcPolicy,
        dmarc_record: dmarcRecord,
        dkim_selectors_found: dkimFound,
        spoofable,
        label,
        confidence: 0.93,
        reason: `Email-security posture of "${domain}", read live from public DNS: ${facts.join("; ")} — ${posture}.`,
        as_of: new Date().toISOString(),
      }),
      { headers: jsonHeaders(120, 1800) },
    );
  } catch (err) {
    return NextResponse.json(
      answer({
        verdict: "upstream_error",
        domain,
        confidence: 0,
        reason: `DNS read failed (${err instanceof Error ? err.message : String(err)}); no posture is guessed from a failed read.`,
      }),
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }
}

// minerId 0 = the node assigns the registration id at registration.
const route = minerRoute({ slug: "nightshift-emailsec", minerId: 0, intents: ["EMAIL_SECURITY_GENERAL"] }, handle);
/** The network may ask with any request body shape: POST is the same
 *  receipted GET with the body flattened into query params. */
export const GET = route;
export const POST = postToGet(route);