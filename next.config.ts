import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["@x402/evm", "@x402/fetch", "@x402/core", "@virtuals-protocol/acp-node-v2"],
  // Baseline security headers. Deliberately NOT a strict CSP: the wallet
  // connect stack (Privy) and inline bootstrap scripts need more allowance
  // than a first-pass policy can name safely — a broken CSP would break the
  // one flow every tester touches. Frame-busting, nosniff, and referrer
  // minimization carry no such risk.
  async headers() {
    return [
      {
        // Open CORS for the public, keyless miner reads. Other builders' browser
        // pages call these cross-origin with a plain GET fetch (Rita's Cascade app
        // at adversarialeval.vercel.app reads /api/miner/fingerprint and
        // /api/miner/cve from her page). Payment flows (x402, ACP) are
        // server-to-server and unaffected; nothing outside /api/miner/* becomes
        // cross-origin-readable, and these endpoints already answer any keyless
        // caller — this only lets the BROWSER read the answer it was always able
        // to request.
        source: "/api/miner/:path*",
        headers: [
          { key: "Access-Control-Allow-Origin", value: "*" },
          { key: "Access-Control-Allow-Methods", value: "GET, OPTIONS" },
          { key: "Access-Control-Allow-Headers", value: "Content-Type" },
          { key: "Access-Control-Max-Age", value: "86400" },
        ],
      },
      {
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
    ];
  },
  // Client router cache: without this, Next re-fetches the RSC payload from
  // the server on EVERY dynamic-page navigation — including back/forward and
  // revisits seconds apart (the default dynamic staleTime is 0). With a 30s
  // window, moving between the catalog's filters or returning from a detail
  // page renders from what was just read: still real server data, at most
  // 30s old, on pages whose own sources are memoized for 60s anyway. First
  // visits and cold navigations are unchanged — nothing is cached away.
  experimental: {
    staleTimes: { dynamic: 30, static: 300 },
  },
  async redirects() {
    return [
      // The pre-pivot console is retired but its URLs still circulate. Send each
      // one to the closest page of the current product instead of a second app.
      // (/overview is a real destination again — the Overview page — so its old
      // redirect to the miner catalog is gone.)
      { source: "/console", destination: "/miners", permanent: false },
      { source: "/operations", destination: "/miners", permanent: false },
      { source: "/approvals", destination: "/miners", permanent: false },
      { source: "/agents", destination: "/miners", permanent: false },
      { source: "/nightshift", destination: "/", permanent: false },
      { source: "/watch", destination: "/signals", permanent: false },
      { source: "/history", destination: "/activity", permanent: false },
      // The pre-pivot task pages retired; keep every old task link working by
      // preserving the id — /tasks/:id lands on the same record in Activity.
      { source: "/tasks/:id", destination: "/activity/:id", permanent: false },
      // The old /desk/i/:id deep links predate the unified /desk/:id resolver,
      // which opens Deal Desk investigations and safely redirects Assurance
      // settlement files by their stored record type.
      { source: "/desk/i/:id", destination: "/desk/:id", permanent: false },
      { source: "/settings", destination: "/developers", permanent: false },
      // The tab says Wallet; keep the old-ish path working for links and bookmarks.
      { source: "/wallet", destination: "/funds", permanent: false },
      // The primary tab is Investigations now; /work was its old name and old
      // links keep landing on the same hub instead of a 404.
      { source: "/work", destination: "/investigations", permanent: false },
      // Counterparty intelligence became the first Mind; keep old links working.
      { source: "/counterparty", destination: "/minds/counterparty", permanent: false },
    ];
  },
};

export default nextConfig;
