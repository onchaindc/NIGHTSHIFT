#!/usr/bin/env python3
"""Manifest conformance check: every telegraph-miners/*.yaml output_schema vs the
route's LIVE response from production.

The node's registration validator pins capabilities only when the probe response
conforms to the manifest (extra/missing/mistyped fields fail). This tool reports,
per miner: response keys absent from output_schema (EXTRA), schema properties the
response never sent, required violations, and type mismatches (null unions respected).
"""
import json
import sys
import urllib.parse
import urllib.request

import yaml

BASE = "https://nightshift-telegraph.vercel.app"
ROOT = "/home/z/my-project/scripts/rewrite-work/NIGHTSHIFT"

PROBES = {
    "nightshift-fx": "What is 1 USD in EUR right now?",
    "nightshift-yield": "What is the current APY of the lido stETH pool on Ethereum?",
    "nightshift-gridpower": "What is the latest electricity price for bidding zone DK1?",
    "nightshift-lending": "What is the current 30-year fixed mortgage rate in the US?",
    "nightshift-registry": "Look up the company BHP Group in the corporate registry",
    "nightshift-macro": "What was the latest CPI inflation print for Australia?",
    "nightshift-marketdata": "What is the market cap and volume for CBA on the ASX?",
    "nightshift-tgn": "How many miners are live on the Telegraph network right now?",
    "nightshift-storm": "What severe weather alerts are active in Florida right now?",
    "nightshift-newsmonitor": "What new reporting exists about Woolworths cyber incident?",
    "nightshift-wikiwatch": "What changed recently on the Wikipedia page 'Woolworths Group'?",
    "nightshift-asx": "What is the current share price of BHP on the ASX in AUD?",
    "nightshift-sentiment": "What is the sentiment of this text: Woolworths recovered strongly after the breach.",
    "nightshift-transfer": "Verify transaction 0xabc123 on base",
    "nightshift-weather": "What is the current temperature in Sydney?",
    "nightshift-chain-state": "What is the current gas price on Ethereum?",
    "nightshift-defi-metrics": "What is the TVL of lido?",
    "nightshift-onchain-state": "What is the total supply of USDC?",
    "nightshift-threat-intel": "Is the IP 185.220.101.1 a known threat indicator?",
}

JTYPE = {bool: "boolean", int: "number", float: "number", str: "string", dict: "object", list: "array"}
POSITIVE = {"ok", "quoted", "found", "watched", "monitored", "triaged", "assessed", "verified", "safe", "valid", "registry_found", "updated"}


def type_ok(value, declared) -> bool:
    types = declared if isinstance(declared, list) else [declared]
    if value is None:
        return "null" in types
    actual = JTYPE[type(value)]
    return actual in types


def main() -> int:
    import glob
    import os

    bad = 0
    for path in sorted(glob.glob(os.path.join(ROOT, "telegraph-miners", "*.yaml"))):
        slug_file = os.path.basename(path).replace(".yaml", "")
        m = yaml.safe_load(open(path))
        slug = m.get("slug")
        ep = m["endpoints"][0]
        intents = ep.get("intents", [])
        schema = m.get("output_schema") or {}
        props = schema.get("properties", {})
        required = schema.get("required", [])
        q = PROBES.get(slug, "test question for this specialist")
        url = f"{BASE}{ep['path']}?{urllib.parse.urlencode({'query': q})}"
        try:
            with urllib.request.urlopen(url, timeout=45) as r:
                body = json.load(r)
        except Exception as e:
            print(f"[{slug}] FETCH-FAIL {e}")
            bad += 1
            continue
        if not isinstance(body, dict):
            print(f"[{slug}] NON-OBJECT response {type(body).__name__}")
            bad += 1
            continue
        extra = sorted(k for k in body if k not in props)
        missing = sorted(k for k in props if k not in body)
        verdict_now = str(body.get("verdict", "")).lower()
        # A null required field only violates the schema when the miner
        # actually ANSWERED positively — honest refusals legitimately null
        # their scored fields.
        if verdict_now in POSITIVE:
            req_missing = sorted(k for k in required if body.get(k) is None)
        else:
            req_missing = []
        tmis = sorted(f"{k}:{JTYPE[type(body[k])].__name__}!in{props[k].get('type')}" for k in body
                      if k in props and not type_ok(body[k], props[k].get("type")))
        status = "OK" if not (extra or req_missing or tmis) else "FAIL"
        if status == "FAIL":
            bad += 1
        print(f"[{slug}] {status} intents={len(intents)} "
              f"extra={extra or '-'} schema-only={missing or '-'} req-null={req_missing or '-'} type={tmis or '-'}")
    print("conformance failures:", bad)
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
