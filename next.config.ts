import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  allowedDevOrigins: process.env.NEXT_ALLOWED_DEV_ORIGINS ? process.env.NEXT_ALLOWED_DEV_ORIGINS.split(",") : undefined,
  serverExternalPackages: ["@x402/evm", "@x402/fetch", "@x402/core", "@virtuals-protocol/acp-node-v2"],
  // Baseline security headers. Deliberately NOT a strict CSP: the wallet
  // connect stack (Privy) and inline bootstrap scripts need more allowance
  // than a first-pass policy can name safely — a broken CSP would break the
  // one flow every tester touches. Frame-busting, nosniff, and referrer
  // minimization carry no such risk.
  async headers() {
    return [
      // CORS for /api/miner/* is NOT set here: the static headers config cannot
      // exclude a subpath, and the rule must stay GET-only and skip the rescan
      // registry. It lives in src/proxy.ts instead.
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
    // Marks this upgrade as the response to the published Next.js security
    // advisory (16.4.3 → 16.5.3), so `next upgrade` treats it as done.
    agentUpgrade: "security",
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
      // Connect (MCP / API) is now a section of the Developers page.
      { source: "/connect", destination: "/developers", permanent: false },
      // The tab says Wallet; keep the old-ish path working for links and bookmarks.
      { source: "/wallet", destination: "/funds", permanent: false },
      // The primary tab is the Desk now (the old Investigations hub and Buyer
      // Desk merged); /work and /investigations were its old names and keep
      // landing there.
      { source: "/work", destination: "/desk", permanent: false },
      { source: "/investigations", destination: "/desk", permanent: false },
      // Counterparty intelligence became the first Mind; keep old links working.
      { source: "/counterparty", destination: "/minds/counterparty", permanent: false },
    ];
  },
};

export default nextConfig;
