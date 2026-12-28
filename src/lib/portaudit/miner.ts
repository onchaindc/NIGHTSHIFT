/**
 * PORT_SCAN_AUDIT_GENERAL — the honesty model.
 *
 * What this miner answers: which public services a named host exposes, as
 * observable WITHOUT an active port scan:
 *
 *   1. The host's own public web endpoints — a standard HTTP client
 *      request to 443 (TLS details, certificate, Server banner, status)
 *      and to 80 (status, redirect target, banner). This is exactly the
 *      traffic any browser generates; nothing beyond it.
 *   2. DNS-published service evidence — Mail eXchange, SRV daemon
 *      records, NS, and notable TXT records, via the public DoH resolver
 *      (dns.google, keyless).
 *   3. Certificate-transparency disclosure — hostnames disclosed for the
 *      domain in the public CT log index (crt.sh, keyless).
 *
 * What this miner does NOT do: active port scanning. Ports beyond 80/443
 * are never probed; the answer says so. An internal/private address is
 * refused outright (SSRF guard) — the audit runs against public targets
 * only.
 *
 * A host that does not resolve is host_unresolvable; a host that resolves
 * but answers nothing on 80/443 is host_unreachable (a finding — the web
 * endpoints are closed — with the DNS evidence still served); a read
 * failure that leaves nothing observable is upstream_error.
 */

import { assertPublicTarget, isNotPublicIp } from "@/lib/watch/ssrf";

export interface ServiceFinding {
  port: number;
  protocol: string;
  state: "open" | "closed_or_unreachable";
  status: number | null;
  server_banner: string | null;
  redirect_to: string | null;
  tls_protocol: string | null;
  cert_issuer_org: string | null;
  cert_subject_cn: string | null;
  cert_san_count: number | null;
  cert_expires_at: string | null;
  cert_days_to_expiry: number | null;
  detail: string | null;
}

export interface DohRecord {
  name: string;
  type: number;
  data: string;
}

export interface PortAuditAnswer {
  available: boolean;
  verified: boolean;
  verdict: "audit_complete" | "host_unresolvable" | "host_unreachable" | "upstream_error";
  label: string | null;
  host: string | null;
  resolved_ip: string | null;
  services: ServiceFinding[] | null;
  mail_exchangers: { priority: number; exchange: string }[] | null;
  txt_notables: { dmarc_record: boolean; spf_record: boolean; verification_tokens: number } | null;
  srv_daemons: { service: string; target: string; port: number }[] | null;
  nameservers: string[] | null;
  ct_hostnames: { count: number; sample: string[] } | null;
  scan_mode: "passive";
  passive_note: string;
  summary: string | null;
  answer: string | null;
  sources: string[];
  as_of: string;
  confidence: number;
  reason: string;
}

const PASSIVE_NOTE =
  "passive audit — only the host's public web endpoints (80/443), DNS-published records and certificate-transparency disclosure were observed; no ports beyond those were probed and no packets were sent to closed ports";

/** SRV daemon names checked for DNS-published listeners. Bounded by design:
 *  these are published records, not probes. */
export const SRV_DAEMON_NAMES = [
  "_sip._tcp",
  "_sips._tcp",
  "_xmpp-client._tcp",
  "_xmpp-server._tcp",
  "_matrix._tcp",
  "_imap._tcp",
  "_submission._tcp",
  "_minecraft._tcp",
];

const DOH_URL = "https://dns.google/resolve";
const CRTSH_URL = "https://crt.sh/?output=json";

/** Normalize a raw host parameter: strip scheme, credentials, path, port
 *  and trailing dot; validate shape. Returns null when nothing sane
 *  remains. */
export function normalizeHost(raw: string): string | null {
  let h = raw.trim().toLowerCase();
  h = h.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  h = h.split("/")[0].split("?")[0].split("#")[0];
  h = h.replace(/^[^@]*@/, "");
  h = h.replace(/:\d{1,5}$/, "");
  h = h.replace(/\.+$/, "");
  if (!h || h.length > 253) return null;
  // IPv4 literal
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) return h;
  // IPv6 literal (bare, no brackets — brackets were stripped with the scheme)
  if (/^[0-9a-f:]+:[0-9a-f:]*$/i.test(h) && h.includes(":")) return h;
  // Domain: labels of letters/digits/hyphens, at least one dot, no underscores
  if (/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(h)) return h;
  return null;
}

/** The host must be a PUBLIC target: private, loopback and link-local
 *  ranges are refused before any socket opens. Returns the pinned IP.
 *  The literal check applies only when the host IS an IP literal — for a
 *  hostname the resolver's own addresses are what get judged. */
export async function assertPublicHost(host: string): Promise<{ ip: string }> {
  const isIpLiteral = /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":");
  if (isIpLiteral && isNotPublicIp(host)) {
    throw new Error(`refused: "${host}" is not a public address`);
  }
  const { ip } = await assertPublicTarget(`https://${host}/`);
  return { ip };
}

export interface WebProbe {
  ok: boolean;
  status: number | null;
  serverHeader: string | null;
  location: string | null;
  tlsProtocol: string | null;
  cert: {
    issuerOrg: string | null;
    subjectCN: string | null;
    sanCount: number | null;
    notAfter: string | null;
  } | null;
  error: string | null;
}

/** Probe injection for hermetic tests. */
export interface ProbeFns {
  https: (host: string, ip: string) => Promise<WebProbe>;
  http: (host: string, ip: string) => Promise<WebProbe>;
  doh: (host: string, type: string) => Promise<{ status: number; data?: { Answer?: DohRecord[] } } | null>;
  crtsh: (host: string) => Promise<{ status: number; data?: unknown } | null>;
}

let probes: ProbeFns | null = null;
export function __setPortAuditProbesForTests(fn: ProbeFns | null): void {
  probes = fn;
}

const CONNECT_TIMEOUT = 7_000;

async function nodeHttpsProbe(host: string, ip: string): Promise<WebProbe> {
  const https = (await import("node:https")) as typeof import("node:https");
  return new Promise<WebProbe>((resolveProbe) => {
    let settled = false;
    const done = (r: WebProbe) => {
      if (!settled) {
        settled = true;
        resolveProbe(r);
      }
    };
    try {
      const req = https.request(
        {
          host: ip,
          port: 443,
          servername: host,
          method: "GET",
          path: "/",
          headers: { Host: host, "User-Agent": "NIGHTSHIFT-PortAudit/1.0 (passive web-endpoint audit)" },
          timeout: CONNECT_TIMEOUT,
          rejectUnauthorized: false, // the audit reports the certificate, whatever it is
        },
        (res) => {
          const certInfo = ((): WebProbe["cert"] => {
            try {
              const sock = res.socket as import("node:tls").TLSSocket | null;
              const cert = sock?.getPeerCertificate(false);
              if (!cert || !Object.keys(cert).length) return null;
              const issuerOrg =
                typeof cert.issuer === "object" && cert.issuer && "O" in cert.issuer
                  ? String((cert.issuer as Record<string, string>).O)
                  : null;
              const subjectCN =
                typeof cert.subject === "object" && cert.subject && "CN" in cert.subject
                  ? String((cert.subject as Record<string, string>).CN)
                  : null;
              const san = typeof cert.subjectaltname === "string" ? cert.subjectaltname : "";
              const sanCount = san ? san.split(",").filter((s) => s.trim().startsWith("DNS:")).length : null;
              return {
                issuerOrg,
                subjectCN,
                sanCount,
                notAfter: typeof cert.valid_to === "string" ? cert.valid_to : null,
              };
            } catch {
              return null;
            }
          })();
          void res.resume();
          done({
            ok: true,
            status: res.statusCode ?? null,
            serverHeader: typeof res.headers.server === "string" ? res.headers.server : null,
            location: typeof res.headers.location === "string" ? res.headers.location : null,
            tlsProtocol: res.socket && "getProtocol" in res.socket ? (res.socket as import("node:tls").TLSSocket).getProtocol() : null,
            cert: certInfo,
            error: null,
          });
          res.destroy();
          req.destroy();
        },
      );
      req.on("timeout", () => {
        req.destroy();
        done({ ok: false, status: null, serverHeader: null, location: null, tlsProtocol: null, cert: null, error: "timeout" });
      });
      req.on("error", (err: Error) => {
        done({ ok: false, status: null, serverHeader: null, location: null, tlsProtocol: null, cert: null, error: err.message });
      });
      req.end();
    } catch (err) {
      done({ ok: false, status: null, serverHeader: null, location: null, tlsProtocol: null, cert: null, error: err instanceof Error ? err.message : String(err) });
    }
  });
}

async function nodeHttpProbe(host: string, ip: string): Promise<WebProbe> {
  const http = (await import("node:http")) as typeof import("node:http");
  return new Promise<WebProbe>((resolveProbe) => {
    let settled = false;
    const done = (r: WebProbe) => {
      if (!settled) {
        settled = true;
        resolveProbe(r);
      }
    };
    try {
      const req = http.request(
        {
          host: ip,
          port: 80,
          method: "GET",
          path: "/",
          headers: { Host: host, "User-Agent": "NIGHTSHIFT-PortAudit/1.0 (passive web-endpoint audit)" },
          timeout: 5_000,
        },
        (res) => {
          void res.resume();
          done({
            ok: true,
            status: res.statusCode ?? null,
            serverHeader: typeof res.headers.server === "string" ? res.headers.server : null,
            location: typeof res.headers.location === "string" ? res.headers.location : null,
            tlsProtocol: null,
            cert: null,
            error: null,
          });
          res.destroy();
          req.destroy();
        },
      );
      req.on("timeout", () => {
        req.destroy();
        done({ ok: false, status: null, serverHeader: null, location: null, tlsProtocol: null, cert: null, error: "timeout" });
      });
      req.on("error", (err: Error) => {
        done({ ok: false, status: null, serverHeader: null, location: null, tlsProtocol: null, cert: null, error: err.message });
      });
      req.end();
    } catch (err) {
      done({ ok: false, status: null, serverHeader: null, location: null, tlsProtocol: null, cert: null, error: err instanceof Error ? err.message : String(err) });
    }
  });
}

async function dohQuery(host: string, type: string): Promise<{ status: number; data?: { Answer?: DohRecord[] } } | null> {
  if (probes) return probes.doh(host, type);
  const { getJson } = await import("@/lib/minerx");
  try {
    const data = await getJson<{ Status: number; Answer?: DohRecord[] }>(`${DOH_URL}?name=${encodeURIComponent(host)}&type=${type}`, 5_000);
    return { status: 200, data };
  } catch {
    return null;
  }
}

async function crtshQuery(host: string): Promise<{ status: number; data?: unknown } | null> {
  if (probes) return probes.crtsh(host);
  const { getJson } = await import("@/lib/minerx");
  try {
    const data = await getJson<unknown>(`${CRTSH_URL}&q=%25.${encodeURIComponent(host)}`, 9_000);
    return { status: 200, data };
  } catch {
    return null;
  }
}

/** Distinct DNS names for the domain disclosed in the CT log index. */
export function extractCtHostnames(data: unknown, host: string): string[] | null {
  if (!Array.isArray(data)) return null;
  const suffix = `.${host}`;
  const names = new Set<string>();
  for (const row of data) {
    if (!row || typeof row !== "object") continue;
    const nv = (row as { name_value?: unknown }).name_value;
    if (typeof nv !== "string") continue;
    for (const piece of nv.split(/\n/)) {
      const n = piece.trim().toLowerCase().replace(/^\*\./, "");
      if (n === host || n.endsWith(suffix)) names.add(n);
    }
  }
  return names.size ? [...names].sort() : null;
}

function daysTo(notAfter: string | null): number | null {
  if (!notAfter) return null;
  const ms = Date.parse(notAfter);
  if (!Number.isFinite(ms)) return null;
  return Math.round((ms - Date.now()) / 86_400_000);
}

function serviceFrom443(p: WebProbe, host: string): ServiceFinding {
  if (!p.ok) {
    return {
      port: 443, protocol: "https", state: "closed_or_unreachable", status: null, server_banner: null,
      redirect_to: null, tls_protocol: null, cert_issuer_org: null, cert_subject_cn: null, cert_san_count: null,
      cert_expires_at: null, cert_days_to_expiry: null, detail: `no answer: ${p.error ?? "connection failed"}`,
    };
  }
  const expDays = daysTo(p.cert?.notAfter ?? null);
  const certBits: string[] = [];
  if (p.cert?.issuerOrg) certBits.push(`certificate issued by ${p.cert.issuerOrg}`);
  if (p.cert?.subjectCN) certBits.push(`for ${p.cert.subjectCN}`);
  if (typeof p.cert?.sanCount === "number") certBits.push(`${p.cert.sanCount} SAN name(s)`);
  if (typeof expDays === "number") certBits.push(expDays >= 0 ? `expires in ${expDays} day(s)` : `EXPIRED ${-expDays} day(s) ago`);
  const tls = p.tlsProtocol ?? "unknown TLS";
  return {
    port: 443,
    protocol: "https",
    state: "open",
    status: p.status,
    server_banner: p.serverHeader,
    redirect_to: p.location,
    tls_protocol: p.tlsProtocol,
    cert_issuer_org: p.cert?.issuerOrg ?? null,
    cert_subject_cn: p.cert?.subjectCN ?? null,
    cert_san_count: p.cert?.sanCount ?? null,
    cert_expires_at: p.cert?.notAfter ?? null,
    cert_days_to_expiry: expDays,
    detail: `HTTPS answered HTTP ${p.status ?? "?"} over ${tls}${p.serverHeader ? `, Server banner "${p.serverHeader}"` : ""}${p.location ? `, redirects to ${p.location}` : ""}${certBits.length ? `; ${certBits.join(", ")}` : ""} (probe of ${host}:443)`,
  };
}

function serviceFrom80(p: WebProbe): ServiceFinding {
  if (!p.ok) {
    return {
      port: 80, protocol: "http", state: "closed_or_unreachable", status: null, server_banner: null,
      redirect_to: null, tls_protocol: null, cert_issuer_org: null, cert_subject_cn: null, cert_san_count: null,
      cert_expires_at: null, cert_days_to_expiry: null, detail: `no answer: ${p.error ?? "connection failed"}`,
    };
  }
  return {
    port: 80,
    protocol: "http",
    state: "open",
    status: p.status,
    server_banner: p.serverHeader,
    redirect_to: p.location,
    tls_protocol: null,
    cert_issuer_org: null,
    cert_subject_cn: null,
    cert_san_count: null,
    cert_expires_at: null,
    cert_days_to_expiry: null,
    detail: `HTTP answered ${p.status ?? "?"}${p.location ? ` redirecting to ${p.location}` : ""}${p.serverHeader ? `, Server banner "${p.serverHeader}"` : ""}`,
  };
}

function blankAnswer(asOf: string): PortAuditAnswer {
  return {
    available: true, verified: false, verdict: "upstream_error", label: null, host: null, resolved_ip: null,
    services: null, mail_exchangers: null, txt_notables: null, srv_daemons: null, nameservers: null, ct_hostnames: null,
    scan_mode: "passive", passive_note: PASSIVE_NOTE, summary: null, answer: null, sources: [], as_of: asOf,
    confidence: 0.2, reason: "",
  };
}

export async function answerPortAudit(input: { host?: string; query?: string }): Promise<PortAuditAnswer> {
  const asOf = new Date().toISOString();

  const rawHost = (input.host ?? input.query ?? "").trim();
  if (!rawHost) {
    const a = blankAnswer(asOf);
    a.verdict = "host_unresolvable";
    a.label = "host_unresolvable";
    a.confidence = 0.4;
    a.reason = "No host was supplied — supply ?host= (a public hostname or address to audit). Nothing is guessed.";
    return a;
  }

  const host = normalizeHost(rawHost);
  if (!host) {
    const a = blankAnswer(asOf);
    a.verdict = "host_unresolvable";
    a.label = "host_unresolvable";
    a.confidence = 0.35;
    a.reason = `"${rawHost.slice(0, 120)}" is not a valid public hostname or address to audit; nothing is guessed.`;
    return a;
  }

  // SSRF gate: refuse non-public targets before any socket opens.
  let ip: string;
  try {
    ({ ip } = await assertPublicHost(host));
  } catch (err) {
    const a = blankAnswer(asOf);
    a.host = host;
    a.verdict = "host_unresolvable";
    a.label = "host_unresolvable";
    a.confidence = 0.4;
    a.reason = `"${host}" does not resolve to a public address (or is refused as a private target: ${err instanceof Error ? err.message : String(err)}) — nothing is audited and nothing is guessed.`;
    return a;
  }

  // Passive reads, bounded and independent — every read runs in parallel.
  const httpsProbe = probes ? probes.https(host, ip) : nodeHttpsProbe(host, ip);
  const httpProbe = probes ? probes.http(host, ip) : nodeHttpProbe(host, ip);
  const [mx, txt, dmarc, ns, ct, ...srv] = await Promise.all([
    dohQuery(host, "MX"),
    dohQuery(host, "TXT"),
    dohQuery(`_dmarc.${host}`, "TXT"),
    dohQuery(host, "NS"),
    crtshQuery(host),
    ...SRV_DAEMON_NAMES.map((svc) => dohQuery(`${svc}.${host}`, "SRV")),
  ]);
  const httpsRes = await httpsProbe;
  const httpRes = await httpProbe;

  const services: ServiceFinding[] = [serviceFrom443(httpsRes, host), serviceFrom80(httpRes)];
  const webOpen = services.some((s) => s.state === "open");

  const mxRecords = mx?.data?.Answer?.filter((r) => r.type === 15) ?? [];
  // RFC 7505 null MX: a single MX pointing at "." declares the domain
  // accepts NO mail — that is a finding, not a mail exchanger with an
  // empty name.
  const nullMx = mxRecords.some((r) => {
    const parts = r.data.trim().split(/\s+/);
    return parts.length === 2 && parts[1] === ".";
  });
  const mailExchangers = mxRecords
    .map((r) => {
      const m = /^(\d+)\s+(.+)$/.exec(r.data.trim());
      // Keep the target's trailing dot on a bare "." — stripping it would
      // erase the RFC 7505 null-MX marker this code filters on.
      const exchange = m ? (m[2].length > 1 ? m[2].replace(/\.$/, "") : m[2]) : null;
      return m && exchange !== null ? { priority: Number(m[1]), exchange } : null;
    })
    .filter((x): x is { priority: number; exchange: string } => x !== null && x.exchange !== ".")
    .sort((a, b) => a.priority - b.priority);
  const mxNote = nullMx && mailExchangers.length === 0 ? "a null MX (RFC 7505) — the domain accepts no mail" : null;

  const txtRecords = (txt?.data?.Answer ?? []).map((r) => r.data).filter((d) => typeof d === "string");
  const dmarcRecords = (dmarc?.data?.Answer ?? []).map((r) => String(r.data));
  const hasSpf = txtRecords.some((d) => /v=spf1/i.test(d));
  const hasDmarc = dmarcRecords.some((d) => /v=DMARC1/i.test(d));
  const verificationTokens = txtRecords.filter((d) => /(site-verification|verification=|_domainkey|domainkey)/i.test(d)).length;
  const txtNotables = txtRecords.length || dmarcRecords.length ? { dmarc_record: hasDmarc, spf_record: hasSpf, verification_tokens: verificationTokens } : null;

  const nsRecords = ns?.data?.Answer?.filter((r) => r.type === 2).map((r) => r.data.replace(/\.$/, "")) ?? [];
  const nameservers = nsRecords.length ? nsRecords : null;

  const srvDaemons: { service: string; target: string; port: number }[] = [];
  srv.forEach((res, i) => {
    const answer = res?.data?.Answer?.find((r) => r.type === 33);
    if (!answer) return;
    const m = /^(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/.exec(answer.data.trim());
    if (m) srvDaemons.push({ service: SRV_DAEMON_NAMES[i], target: m[4].replace(/\.$/, ""), port: Number(m[3]) });
  });

  const ctNames = extractCtHostnames(ct?.data, host);
  const ctHostnames = ctNames ? { count: ctNames.length, sample: ctNames.slice(0, 8) } : null;

  const dnsEvidence =
    mailExchangers.length > 0 || mxNote !== null || srvDaemons.length > 0 || nameservers !== null || txtNotables !== null || ctHostnames !== null;

  if (!webOpen && !dnsEvidence) {
    const a = blankAnswer(asOf);
    a.host = host;
    a.resolved_ip = ip;
    a.verdict = "host_unreachable";
    a.label = "host_unreachable";
    a.confidence = 0.45;
    a.services = services;
    a.summary = `${host}: no public web endpoint answered on 80 or 443 and no DNS-published service records were found (${PASSIVE_NOTE}).`;
    a.answer = a.summary;
    a.sources = [`${DOH_URL}?name=${host}&type=MX`, `${DOH_URL}?name=${host}&type=NS`];
    a.reason = `${host} resolved to ${ip} but neither web endpoint answered (443: ${services[0].detail}; 80: ${services[1].detail}) and DNS returned no MX/SRV/NS/TXT evidence. A host answering nothing is a finding, not an error; deeper ports were not probed (${PASSIVE_NOTE}).`;
    return a;
  }

  const sources = [
    `https://${host}/ (the host's own 443 endpoint, probed as a normal web client)`,
    `http://${host}/ (the host's own 80 endpoint, probed as a normal web client)`,
    `${DOH_URL}?name=${host}&type=MX`,
    `${DOH_URL}?name=${host}&type=NS`,
    `${DOH_URL}?name=_dmarc.${host}&type=TXT`,
    ...(ctNames ? [`https://crt.sh/?q=%25.${host}&output=json (certificate-transparency disclosure)`] : []),
  ].filter(Boolean);

  const s443 = services[0];
  const s80 = services[1];
  const parts: string[] = [];
  parts.push(
    s443.state === "open"
      ? `443 open (HTTPS${s443.tls_protocol ? `, ${s443.tls_protocol}` : ""}${s443.server_banner ? `, Server: ${s443.server_banner}` : ""}${s443.cert_issuer_org ? `; certificate by ${s443.cert_issuer_org}` : ""}${typeof s443.cert_days_to_expiry === "number" ? `, expires in ${s443.cert_days_to_expiry} day(s)` : ""})`
      : "443 not answering",
  );
  parts.push(
    s80.state === "open"
      ? `80 open (HTTP ${s80.status ?? "?"}${s80.redirect_to ? `, redirects to ${s80.redirect_to}` : ""}${s80.server_banner ? `, Server: ${s80.server_banner}` : ""})`
      : "80 not answering",
  );
  if (mailExchangers.length) parts.push(`${mailExchangers.length} mail exchanger(s) in DNS (lowest priority: ${mailExchangers[0].exchange})`);
  else if (mxNote) parts.push(mxNote);
  if (srvDaemons.length) parts.push(`${srvDaemons.length} SRV daemon record(s): ${srvDaemons.map((d) => d.service).join(", ")}`);
  if (ctHostnames) parts.push(`${ctHostnames.count} hostname(s) disclosed in certificate transparency`);

  const webOpenCount = services.filter((s) => s.state === "open").length;
  const summary = `${host}: ${parts.join("; ")} — ${PASSIVE_NOTE}.`;

  return {
    available: true,
    verified: webOpenCount > 0,
    verdict: "audit_complete",
    label: "audit_reported",
    host,
    resolved_ip: ip,
    services,
    mail_exchangers: mailExchangers.length ? mailExchangers : null,
    txt_notables: txtNotables,
    srv_daemons: srvDaemons.length ? srvDaemons : null,
    nameservers,
    ct_hostnames: ctHostnames,
    scan_mode: "passive",
    passive_note: PASSIVE_NOTE,
    summary,
    answer: summary,
    sources,
    as_of: asOf,
    confidence: webOpen ? 0.85 : 0.6,
    reason: `Passive reads at answer time: 443 probe — ${s443.detail}; 80 probe — ${s80.detail}; DNS via ${DOH_URL} (keyless) supplied ${mailExchangers.length} MX${mxNote ? ` (${mxNote})` : ""}, ${srvDaemons.length} SRV, ${nameservers?.length ?? 0} NS record(s)${txtNotables ? (txtNotables.dmarc_record ? "; DMARC present" : txtNotables.spf_record ? "; SPF present" : "") : "; no notable TXT"}${ctHostnames ? `; crt.sh disclosed ${ctHostnames.count} name(s)` : "; the crt.sh read failed and stays null"}. ${PASSIVE_NOTE}.`,
  };
}
