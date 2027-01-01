# NIGHTSHIFT — MCP usage evidence (Telegraph Season II Part 2)

Captured: 2027-01-01, 20:05–20:06 UTC (timestamps inside the payloads are server-side UTC).
Endpoint: `https://nightshift-telegraph.vercel.app/api/mcp` (MCP Streamable HTTP, JSON-RPC POST).
Client: `nightshift-evidence-client/1.0.0` — a scripted JSON-RPC client (Python stdlib urllib), no API keys, no wallet keys, nothing confidential involved.
Server: `nightshift` v1.0.0 — negotiated MCP protocol version `2025-06-18`.

## Client configuration (works in any MCP client — Claude Desktop, Cursor, etc.)

```json
{
  "mcpServers": {
    "nightshift": {
      "url": "https://nightshift-telegraph.vercel.app/api/mcp"
    }
  }
}
```

## Step 1 — initialize (HTTP 200, 3093 ms)

Request: `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"nightshift-evidence-client","version":"1.0.0"}}}`

Response `result`:

```json
{
  "protocolVersion": "2025-06-18",
  "capabilities": {
    "tools": {
      "listChanged": true
    }
  },
  "serverInfo": {
    "name": "nightshift",
    "version": "1.0.0"
  }
}
```

`notifications/initialized` acknowledged with HTTP 202.

## Step 2 — tools/list (HTTP 200)

16 tools advertised, including `telegraph_list_intents` (free discovery), `telegraph_list_miners` (free discovery), `nightshift_ask_specialist` (free specialist ask returning a receipt envelope), `nightshift_scan_dependencies` (flagship CVE capability), `nightshift_compare_specialists`, and the Cascade investigation tools (`cascade_get_incidents`, `cascade_get_discoveries`, `cascade_run_discovery`, `cascade_followup_engine`).

## Step 3 — meaningful mission-related request: live mining economics (mission: Mining and Power)

`tools/call nightshift_ask_specialist` with `{"slug": "hashprice", "query": "What is the current bitcoin mining hashprice in USD per PH/s per day?"}`
HTTP 200 in 5477 ms. Returned receipt envelope (verbatim):

```json
{
  "slug": "hashprice",
  "latency_ms": 5223,
  "receipt": {
    "available": true,
    "block_height": 982659,
    "asked_block_height": null,
    "hashrate_eh_s": 906.740023,
    "network_difficulty": 126670117964737.34,
    "avg_block_reward_sats": 312500000,
    "daily_network_reward_sats": 45000000000,
    "hashprice_sats_per_ph_day": 49628.337604,
    "hashprice_sats_per_th_day": 49.628338,
    "hashprice_usd_per_ph_day": 24.345677,
    "btc_price_usd": 49056,
    "source": "mempool.space block difficulty + rewards (keyless)",
    "retrieved_at": "2027-01-01T20:06:29.151Z",
    "answer": "At block 982659, one PH/s of Bitcoin hashrate earned about 49,628 sats per day (\u2248 $24.35 at BTC $49,056) \u2014 144 \u00d7 312,500,000 sats daily reward spread over the 906.7 EH/s hashrate implied by that block's difficulty.",
    "verdict": "ok",
    "confidence": 0.96,
    "reason": "Hashprice at block 982659: 49,628 sats per PH/s per day (\u2248 $24.35 at BTC $49,056) \u2014 144 blocks/day \u00d7 312,500,000 sats per block (total reward (subsidy + fees) of block 982659) \u00f7 implied hashrate 906.7 EH/s (difficulty 126,670,117,964,737 \u00d7 2^32 / 600)."
  }
}
```

Reading of the receipt: verdict `ok`, confidence 0.96; at block 982659 one PH/s earns ≈ 49,628 sats/day ≈ **$24.35/PH/day** at BTC $49,056; network hashrate 906.74 EH/s implied by difficulty 126,670,117,964,737; source `mempool.space block difficulty + rewards (keyless)`; `retrieved_at` `2027-01-01T20:06:29.151Z`; measured latency 5,223 ms round-trip. No payment was required for this keyless ask; no keys of any kind are present in the transcript.

## Step 4 — network discovery over the same MCP session (free)

- `tools/call telegraph_list_intents` → HTTP 200, `145` live intents on the node (free discovery, no payment). Full JSON in the transcript.
- `tools/call telegraph_list_miners` → HTTP 200, 45 miners listed (free discovery).

## Accounting evidence

- The specialist ask returned a **receipt envelope** (`receipt` object above: verdict, confidence, reason, source, retrieved_at, latency) — this is the per-ask receipt the fleet attaches to every answer, quoted per ask on the paid path (no silent multi-miner fan-out).
- This run was a keyless read: cost 0 upstream; the platform's paid path would quote the ask before any charge. No receipts with personal/accounting identifiers exist for a free keyless read; the redacted record above is the complete exchange.

## Related HTTP-level verification (same window, 2027-01-01 20:06–20:10 UTC)

All 30 NIGHTSHIFT fleet miner endpoints were re-verified live with real inputs and positive answers (hashprice, liquidity, forecast, lending, CVE triage, registry, emailsec, FX, gas, weather, threat intel, TVL, on-chain state, transfer verify, sentiment, news, ASX, yield, macro, market data, TGN knowledge, grid power, storm alerts, wikiwatch, preflight/netmonitor, markets pack, intel pack, chain pack, counterparty, datacenter telemetry). Details are in the submission's Reproduction section.
