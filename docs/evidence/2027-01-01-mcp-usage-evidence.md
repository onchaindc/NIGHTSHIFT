# NIGHTSHIFT — MCP usage evidence (evidence pack for Anjoman submission)

Captured: 2027-01-01 20:23 UTC (all timestamps UTC; transcripts saved alongside this record).

| Item | Value |
| --- | --- |
| Endpoint | `https://nightshift-telegraph.vercel.app/api/mcp` |
| Transport | JSON-RPC 2.0 over HTTP (Streamable-HTTP-style POST; responses are plain JSON, no session id issued) |
| MCP protocol version | `2025-03-26` (negotiated in initialize) |
| Client | `nightshift-evidence-probe/1.0.0` — scripted JSON-RPC client (curl + Python), run from a Linux sandbox over the public internet |
| Server | `nightshift` v1.0.0 (Vercel deployment; `server: Vercel` header) |
| Network | Public internet → Vercel (sydney→iad edge hops per `x-vercel-id: hkg1::iad1::…`). The miners behind this MCP server are registered on the live Telegraph node (`devnode.telegraphprotocol.com`), registered on-chain (Sepolia testnet `registerMiner`, $1 test-USDC bond per intent) |
| Secrets | None. All reads are keyless; no wallet keys, API keys or confidential prompts are involved anywhere in this record |
| Cost of this run | $0.00 — the specialist ask and discovery calls are free/keyless; no payment was signed |

## Step 1 — initialize

Request:

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "initialize",
  "params": {
    "protocolVersion": "2025-03-26",
    "capabilities": {},
    "clientInfo": {
      "name": "nightshift-evidence-probe",
      "version": "1.0.0"
    }
  }
}
```

Response: HTTP/2 200 · 329 ms · x-vercel-id `hkg1::iad1::k6vrb-1798834820425-68ee1ff2eaae` · Fri, 01 Jan 2027 20:20:20 GMT

```json
{
  "result": {
    "protocolVersion": "2025-03-26",
    "capabilities": {
      "tools": {
        "listChanged": true
      }
    },
    "serverInfo": {
      "name": "nightshift",
      "version": "1.0.0"
    }
  },
  "jsonrpc": "2.0",
  "id": 1
}
```

## Step 2 — notifications/initialized

Response: HTTP/2 202 · 278 ms · x-vercel-id `hkg1::iad1::zwr7d-1798834820756-db17d452b70f` · Fri, 01 Jan 2027 20:20:20 GMT (HTTP 202, empty body — server accepted the session)

## Step 3 — tools/list

Response: HTTP/2 200 · 265 ms · x-vercel-id `hkg1::iad1::hg5sp-1798834821028-566416281ca1` · Fri, 01 Jan 2027 20:20:21 GMT

**16 tools** advertised: `telegraph_list_intents`, `telegraph_list_miners`, `nightshift_list_minds`, `nightshift_get_mind_coverage`, `nightshift_create_free_investigation`, `nightshift_request_intelligence`, `nightshift_get_task`, `nightshift_get_task_evidence`, `nightshift_verify_task`, `nightshift_ask_specialist`, `nightshift_scan_dependencies`, `nightshift_compare_specialists`, `cascade_get_incidents`, `cascade_get_discoveries`, `cascade_run_discovery`, `cascade_followup_engine`.

## Step 4 — meaningful mission-related request (the evidence)

Mission: **Mining and Power** — the registered miner `nightshift-hashprice` (Reg 6544, intent `MINING_HASHPRICE_VERIFY_GENERAL`) answers live Bitcoin mining-economics questions from mempool.space.

`tools/call nightshift_ask_specialist` with `{"slug": "hashprice", "query": "What is the current Bitcoin mining hashprice in USD per PH per day?"}`

Response: HTTP/2 200 · 4103 ms · x-vercel-id `hkg1::iad1::k5tg6-1798834823128-e691f0bee40d` · Fri, 01 Jan 2027 20:20:27 GMT

Returned receipt envelope (verbatim, unredacted — nothing sensitive present):

```json
{
  "slug": "hashprice",
  "latency_ms": 3831,
  "receipt": {
    "available": true,
    "block_height": 982662,
    "asked_block_height": null,
    "hashrate_eh_s": 906.740023,
    "network_difficulty": 126670117964737.34,
    "avg_block_reward_sats": 312500000,
    "daily_network_reward_sats": 45000000000,
    "hashprice_sats_per_ph_day": 49628.337604,
    "hashprice_sats_per_th_day": 49.628338,
    "hashprice_usd_per_ph_day": 24.319871,
    "btc_price_usd": 49004,
    "source": "mempool.space block difficulty + rewards (keyless)",
    "retrieved_at": "2027-01-01T20:20:27.051Z",
    "answer": "At block 982662, one PH/s of Bitcoin hashrate earned about 49,628 sats per day (≈ $24.32 at BTC $49,004) — 144 × 312,500,000 sats daily reward spread over the 906.7 EH/s hashrate implied by that block's difficulty.",
    "verdict": "ok",
    "confidence": 0.96,
    "reason": "Hashprice at block 982662: 49,628 sats per PH/s per day (≈ $24.32 at BTC $49,004) — 144 blocks/day × 312,500,000 sats per block (total reward (subsidy + fees) of block 982662) ÷ implied hashrate 906.7 EH/s (difficulty 126,670,117,964,737 × 2^32 / 600)."
  }
}
```

Reading of the receipt:

- `verdict: ok`, `confidence: 0.96`, `available: true`
- At block **982662**, 1 PH/s earns **49,628.337604 sats/day ≈ $24.32/PH/day** at BTC $49,004
- Network hashrate 906.740023 EH/s implied by difficulty 126,670,117,964,737; daily network reward 45.0 BTC
- Source: `mempool.space block difficulty + rewards (keyless)` — keyless live read at `retrieved_at: 2027-01-01T20:20:27.051Z`
- Server-measured latency 3831 ms; client round-trip 4103 ms

This is the same receipt envelope every NIGHTSHIFT specialist answer carries (`verdict`, `confidence`, `reason`, `source`, `retrieved_at`) — the accounting artifact per ask.

## Step 5 — actual network state over the same endpoint

`tools/call telegraph_list_intents` → HTTP/2 200 · 1830 ms · x-vercel-id `hkg1::iad1::96l4h-1798834821294-b3de8444c1ea` · Fri, 01 Jan 2027 20:20:22 GMT: **145 intents live** on the Telegraph node (totalAvailable 145), each with its live miner_count.

`tools/call telegraph_list_miners` → HTTP/2 200 · 3337 ms · x-vercel-id `hkg1::iad1::4g9zg-1798834827229-41207332a52d` · Fri, 01 Jan 2027 20:20:29 GMT: **45 miners listed** on the node, with `min_price_usdc` advertised. First three (id / slug / name / min price):

```json
[
  {
    "id": "6255",
    "slug": "a1-preflight",
    "kind": "miner",
    "name": "PREFLIGHT Infrastructure Signals",
    "min_price_usdc": 10000
  },
  {
    "id": "6121",
    "slug": "txlens",
    "kind": "miner",
    "name": "TxLens",
    "min_price_usdc": 10000
  },
  {
    "id": "6204",
    "slug": "chainsight-oracle",
    "kind": "miner",
    "name": "ChainSight \u2014 Universal Intelligence & Data Oracle",
    "min_price_usdc": 10000
  }
]
```

## Accounting / receipt evidence

- Per-ask receipt envelope (above) — `verdict` / `confidence` / `reason` / `source` / `retrieved_at` — attached to every specialist answer, free and paid alike.
- HTTP request ids for this run: `hkg1::iad1::k6vrb-1798834820425-68ee1ff2eaae` (01-initialize), `hkg1::iad1::96l4h-1798834821294-b3de8444c1ea` (04-list-intents), `hkg1::iad1::k5tg6-1798834823128-e691f0bee40d` (05-ask-hashprice), `hkg1::iad1::4g9zg-1798834827229-41207332a52d` (06-list-miners-hashprice) — traceable in Vercel logs.
- On the paid path, `nightshift_get_task_evidence` returns the spend ledger, signal hashes and on-chain settlement receipts per task; `nightshift_verify_task` re-checks them independently. This run needed none: all calls were free/keyless.

## Reproduce it (no keys needed)

```bash
# 1) handshake
curl -sS -X POST https://nightshift-telegraph.vercel.app/api/mcp \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"your-client","version":"1.0.0"}}}'
# 2) the evidence ask
curl -sS -X POST https://nightshift-telegraph.vercel.app/api/mcp \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"nightshift_ask_specialist","arguments":{"slug":"hashprice","query":"What is the current Bitcoin mining hashprice in USD per PH per day?"}}}'
# 3) plain HTTP equivalent
curl -sS https://nightshift-telegraph.vercel.app/api/miner/hashprice
```

Fresh HTTP spot-checks of the same fleet, run with this record:

| Endpoint | Result |
| --- | --- |
| `https://nightshift-telegraph.vercel.app/api/miner/hashprice` | HTTP 200 in 157 ms |
| `https://nightshift-telegraph.vercel.app/api/miner/counterparty?company=Inghams%20Group` | HTTP 200 in 100 ms |
| `https://nightshift-telegraph.vercel.app/api/miner/weather?location=Sydney` | HTTP 200 in 102 ms |

## Transcript files

- `00-summary.json`
- `01-initialize.json`
- `02-initialized.json`
- `03-tools-list.json`
- `04-list-intents.json`
- `05-ask-hashprice.json`
- `06-list-miners-hashprice.json`

No secrets to redact: the run used zero keys, zero payment, and contains only public live data.
