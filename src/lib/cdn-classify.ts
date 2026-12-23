/**
 * CDN/hosting classification for the infrastructure fingerprint's geo read.
 *
 * Two evidence tiers, in order of strength:
 *  1. "from CNAME" — the DNS answer itself points at a known CDN edge domain
 *     (www.example.com → d31xx.cloudfront.net → e1234.akamaiedge.net).
 *     Authoritative: the zone owner chose to serve through that edge.
 *  2. "inferred from IP range" — the first A record's ASN belongs to a CDN
 *     operator. Deliberately a heuristic: AS16509 hosts both CloudFront
 *     edges and EC2 origins, and Microsoft's AS8075 hosts both Azure Front
 *     Door edges and plain VMs — indistinguishable by ASN alone, so 8075 and
 *     Google's ASNs are kept out of the map (origin-leaning) and every
 *     inference is labeled as inferred, never confirmed.
 *
 * A CNAME that matches no pattern here (e.g. an alias to an origin's own
 * hostname) is indirection, not CDN evidence — the IP-range tier still
 * decides, and an IP outside the map reports as "origin".
 */

export interface EdgeClassification {
  geo_basis: "cdn_edge" | "origin" | null;
  provider: string | null;
  provider_source: "from CNAME" | "inferred from IP range" | null;
}

/** CNAME targets (any hop) that identify the serving edge by domain. */
const CDN_CNAME_SUFFIXES: ReadonlyArray<readonly [string, string]> = [
  ["cloudfront.net", "Amazon CloudFront"],
  ["amplifyapp.com", "AWS Amplify (CloudFront)"],
  ["edgekey.net", "Akamai"],
  ["edgesuite.net", "Akamai"],
  ["akamaiedge.net", "Akamai"],
  ["akamaized.net", "Akamai"],
  ["azureedge.net", "Microsoft Azure CDN"],
  ["azurefd.net", "Microsoft Azure Front Door"],
  ["fastly.net", "Fastly"],
  ["cloudflare.net", "Cloudflare"],
  ["pages.dev", "Cloudflare Pages"],
  ["vercel-dns.com", "Vercel"],
  ["vercel.app", "Vercel"],
  ["netlify.app", "Netlify"],
  ["cdn77.org", "CDN77"],
  ["impervadns.net", "Imperva"],
  ["incapdns.net", "Imperva"],
  ["stackpathcdn.com", "StackPath"],
  ["edgecastcdn.net", "Edgio (Edgecast)"],
];

/** ASNs that overwhelmingly front public websites from a CDN edge. AS8075
 *  (Microsoft) and Google's ASNs are intentionally absent: they host far too
 *  many plain origins to call an edge without CNAME evidence. */
const CDN_ASN_PROVIDERS: Readonly<Record<number, string>> = {
  16509: "Amazon CloudFront",
  13335: "Cloudflare",
  16625: "Akamai",
  20940: "Akamai",
  54113: "Fastly",
};

/**
 * Classify what actually serves the first A record. `cnameChain` is the
 * followed CNAME chain of the read host (may be empty), `asn`/`org` the
 * geolocated first A record's network. CNAME evidence wins over ASN
 * inference, and within a chain the DEEPEST match names the edge — a chain
 * like www → …edgekey.net → …akamaiedge.net is served by Akamai's edge, not
 * by whoever owned the first hop. Anything outside both maps is an origin,
 * labeled from the IP's registered organization (or bare ASN when no org is
 * known).
 */
export function classifyEdge(cnameChain: string[], asn: number | null, org: string | null): EdgeClassification {
  const hit = [...cnameChain].reverse().find((c) => CDN_CNAME_SUFFIXES.some(([suffix]) => c.toLowerCase().endsWith(suffix)));
  if (hit) {
    const provider = CDN_CNAME_SUFFIXES.find(([suffix]) => hit.toLowerCase().endsWith(suffix))![1];
    return { geo_basis: "cdn_edge", provider, provider_source: "from CNAME" };
  }
  if (asn !== null) {
    if (CDN_ASN_PROVIDERS[asn]) {
      return { geo_basis: "cdn_edge", provider: CDN_ASN_PROVIDERS[asn], provider_source: "inferred from IP range" };
    }
    return { geo_basis: "origin", provider: org ?? `AS${asn}`, provider_source: "inferred from IP range" };
  }
  if (org) {
    return { geo_basis: "origin", provider: org, provider_source: "inferred from IP range" };
  }
  return { geo_basis: null, provider: null, provider_source: null };
}
