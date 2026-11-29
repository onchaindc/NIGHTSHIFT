# X engagement drafts — Miner Track's 25 transparency points

Rule-of-thumb from Season I: judging gives 25/100 for public, tagged updates.
Post from the project account, tag **@Telegraphprotoc**, keep numbers honest
and verifiable (screenshots of `/api/miners` scores beat claims). Three posts
are drafted below — edit freely, but keep the @tag and the verifiable framing.

---

**Post 1 — launch (post right after registering):**

Telegraph Hackathon Season II, Miner Track 🛠️

We registered 3 deterministic miners for @Telegraphprotoc:

▪ nightshift-fx — EUR/CAD/SEK mid-market FX, mapped to the exact ECB source the top miners already score ~1.0 on
▪ nightshift-cve — CVSS scores straight from NVD. 26 miners on this intent, best honest score: 0.75. We're going for rank 1
▪ nightshift-stock — US equity quotes from Yahoo Finance

Every answer sourced, cached, and honest "not found" when there's nothing. Same deployment powers our Track 3 app. YAMLs + verify tooling: github.com/onchaindc/NIGHTSHIFT/tree/main/miner

---

**Post 2 — first epoch scores (post when /api/miners shows our rows):**

First epoch spot-checks are in for our @Telegraphprotoc miners 📊

nightshift-fx serving FX_NOW_EUR/CAD/SEK — [score]
nightshift-cve on CVE_LOOKUP_CVSS — [score] (intent's previous best: 0.75)
nightshift-stock on STOCK_PRICE_US_EQUITY — [score]

Mapping quality is the whole game: exact field paths, zero guessed numbers. Evidence fixtures in the repo.

---

**Post 3 — the synergy post (when NIGHTSHIFT the app routes paid asks on our intents):**

One deployment, both tracks: our @Telegraphprotoc Track 3 app generates real paid demand for intents our Track 1 miners serve — FX, CVE scores, equity quotes.

Demand-funded by design, no emissions, no metric inflation. Verifiable end to end: app asks → miner answers → signal on-chain.

---

**Cadence:** launch post at registration; post 2 after the first scored
epoch; post 3 when the app's traffic is visible in the intent's request
count. Reply to the hackathon announcement thread with post 1 as well.
