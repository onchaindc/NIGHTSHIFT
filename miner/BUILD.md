# Registration runbook — Telegraph Miner Track (Season II)

Season II closes **1 Dec, 23:59 UTC**. Everything below is the exact
click-path; total time ~10 minutes for all three miners. Registration is
on-chain and effectively uneditable later (changes go through `updateMiner`,
which re-registers and resets any age advantage) — so run the two pre-flight
checks first and only register when everything is green.

## 0. Pre-flight (2 minutes)

```bash
python3 miner/tools/validate_yaml.py miner/miners/*/miner.yaml          # static, must print OK
python3 miner/tools/verify_upstream.py miner/miners/*/miner.yaml        # live, every endpoint HTTP 200
```

Also sanity-check the deployed endpoints directly:

```bash
curl -s "https://nightshift-telegraph.vercel.app/api/miner/cve?cve_id=CVE-2021-44228" | head -c 400
curl -s "https://nightshift-telegraph.vercel.app/api/miner/stock?symbol=AAPL" | head -c 400
```

## 1. Wallet + network

- Any EVM wallet — registration runs on **Base Sepolia** (testnet). No bond
  risk: the bond is refundable and tiny ($1 first intent, $0.10 each after,
  $0.07 past nine). Our three registrations declare 5 intents total →
  **~$1.40 of bond** + gas.
- Keep the payout address = the registering wallet's address (USDC
  settlements always go to the payout address).

## 2. Register each miner (wizard)

Open **https://integrate.telegraphprotocol.com/register?mode=hash** and for
each YAML in `miner/miners/<slug>/miner.yaml`:

| step | what to enter |
|---|---|
| YAML | paste the file (or give the wizard its raw GitHub URL) |
| id / slug | already in the YAML: `914001 nightshift-fx`, `914002 nightshift-cve`, `914003 nightshift-stock` (verified unused against `/api/miners` on 29 Nov) |
| min price (USDC) | **0.01** — matches every competitor on these intents |
| sandbox test | the wizard tests each endpoint against the live upstream — expect green: FX forwards to Frankfurter; CVE/stock hit our deployed routes |
| pin + register | wizard pins the YAML to IPFS and submits `registerMiner(...)`; sign in the wallet |

If the wizard offers intent-level confirmation, confirm exactly:
`FX_NOW_EUR, FX_NOW_CAD, FX_NOW_SEK` (fx), `CVE_LOOKUP_CVSS` (cve),
`STOCK_PRICE_US_EQUITY` (stock) — exact ids only, never prefixes.

## 3. Join the hackathon Discord

Participation is a stated rule — join **discord.gg/telegraphprotocol** and
say hi in the miner channel with the three slugs. Keep the account active
through the end of the app-track window.

## 4. Post-registration checks (same hour)

```bash
# our miners appear in the public catalog
curl -s https://devnode.telegraphprotocol.com/api/miners | python3 -c "
import json,sys
for m in json.load(sys.stdin):
    if str(m.get('slug','')).startswith('nightshift-'):
        print(m['slug'], '| id', m['id'], '|', m['activation_status'], '|', m.get('min_price_usdc'))"
```

Expect `nightshift-fx`, `nightshift-cve`, `nightshift-stock` listed with
their intents. Then check scoring: `scores` populate after the node's first
spot-check cycle (~hourly per intent) and the next epoch tournament.

## 5. Stay live (rule, not advice)

- The resolver endpoints ride the NIGHTSHIFT production deployment — already
  multi-region Vercel, no extra ops. Uptime obligation lasts through the app
  track window.
- Spot checks run ~hourly per intent; missing consecutive ones revokes the
  intent from routing until the next epoch. The routes' edge caching
  (s-maxage 600 CVE / 15 stock) keeps upstream rate limits far away.
- If a mapping underperforms after the first real epoch, `updateMiner` the
  YAML — cheap and immediate. Watch the per-intent `rank`/`score` fields in
  `/api/miners`.
- Never inflate metrics; disqualification risk isn't worth it and we don't
  need it — the intents were chosen where honest exact answers win.

## 6. If something breaks

| symptom | fix |
|---|---|
| wizard sandbox fails on CVE/stock endpoint | check the deployment is the latest main; re-run the curl in step 0 |
| FX sandbox fails | Frankfurter is the upstream — retry; it answers 200 continuously |
| score ~0.17 on CVE after a full epoch | the evaluator didn't find the number — check `/api/miners` shows our `score` field; consider `updateMiner` with output alias tweaks |
| stock drift vs ground truth | compare our `price` vs the evaluator's source on a spot-check miss; Yahoo vs incumbent source is the likeliest delta |
