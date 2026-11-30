#!/usr/bin/env python3
"""
Live verification of every endpoint a miner YAML declares: call the endpoint
exactly the way the node's request builder would, save the raw response into
fixtures/ as evidence, and assert the output paths the YAML documents hold
real values. A field path that resolves to nothing here would score ~0 under
the deterministic evaluators — this script is the pre-registration gate.

Usage:
  python3 tools/verify_upstream.py miner/miners/<slug>/miner.yaml

For each endpoint the script builds a sample call from the declared params:
  - params named query get the intent's canonical example question;
  - other string params get their documented example (from the description)
    or a safe default; number/integer get 1; the path is either
    base_url + external_path (proxy miners) or base_url + path (self-hosted
    miners whose external_path is their own route).
Saved evidence: fixtures/<slug>__<endpoint>__<n>.json plus the HTTP status.
"""

from __future__ import annotations

import json
import re
import sys
import time
from pathlib import Path
from urllib import error, parse, request

import yaml

EXAMPLES = {
    # (intent, param) -> value used when the YAML description carries no example
    "query": {
        "CVE_LOOKUP_CVSS": "What is the CVSS score of CVE-2021-44228?",
        "STOCK_PRICE_US_EQUITY": "What is the current share price of Apple (AAPL)?",
        "FX_NOW_EUR": "What is the current EUR/USD mid-market rate?",
        "FX_NOW_CAD": "What is the current USD/CAD mid-market rate?",
        "FX_NOW_SEK": "What is the current USD/SEK mid-market rate?",
        "CRYPTO_PRICE_USD": "What is the current price of Bitcoin in USD?",
        "CURRENCY_EXCHANGE_CONVERT": "Convert 100 USD to EUR",
        "WEATHER_CHECK_TEMPERATURE": "What is the current temperature in Tokyo?",
        "SSL_VERIFICATION_CERT": "Is the certificate on github.com valid?",
        "THREAT_INTELLIGENCE_INDICATOR": "Is 8.8.8.8 a threat?",
        "SPORTS_SCORE_GENERAL": "What is the NFL score right now?",
        "GAME_RESULT_GENERAL": "Who won the NBA game last night?",
        "IP_GEOLOCATION_GENERAL": "Where is 8.8.8.8 located?",
        "GRAMMAR_SPELL_CHECK_GENERAL": "Check this sentence: I has went to the store.",
        "ACADEMIC_SEARCH_GENERAL": "Find papers on CRISPR gene editing",
        "TVL_LOOKUP_GENERAL": "What is the TVL of Aave?",
        "GAS_PRICE_GENERAL": "What is the gas price on Base right now?",
        "DNS_RECORD_LOOKUP_GENERAL": "What are the DNS records for gmail.com?",
    },
    "base": "USD",
    "symbols": "EUR",
    "cve_id": "CVE-2021-44228",
    "symbol": "AAPL",
    "ticker": "AAPL",
}

VALUE_IN_DESC = re.compile(r"(?:e\.g\.|for example|example[ :])\s*\"?([A-Za-z0-9:\-\.]{2,40})\"?")


def sample_value(param: dict, intent: str, declared_examples: set[str]) -> str | None:
    name = str(param.get("name"))
    if name == "query" and intent in EXAMPLES["query"]:
        return EXAMPLES["query"][intent]
    if name in EXAMPLES and isinstance(EXAMPLES[name], str):
        return EXAMPLES[name]
    desc = str(param.get("description") or "")
    match = VALUE_IN_DESC.search(desc)
    if match and match.group(1).upper() not in declared_examples:
        return match.group(1)
    return None


def build_call(doc: dict, ep: dict, intent: str, declared: set[str]) -> tuple[str, dict | None]:
    """Return (url, json_body|None) for one sample call against this endpoint."""
    base = str(doc["base_url"]).rstrip("/")
    method = str(ep.get("method", "GET")).upper()
    external = str(ep.get("external_path") or ep.get("path") or "")
    # Proxy miners: external_path lives on the upstream (base_url IS the API).
    # Self-hosted miners: base_url is our own app and path == external_path.
    url = base + (external if external != ep.get("path") else str(ep.get("path")))
    params = ep.get("params") or {}
    query_bits: list[tuple[str, str]] = []
    body: dict = {}
    for group, groups in params.items():
        if not isinstance(groups, dict):
            continue
        for slot in ("required", "optional"):
            for p in groups.get(slot) or []:
                value = sample_value(p, intent, declared)
                if value is None:
                    continue
                if method == "GET" and group in {"query", "path"}:
                    query_bits.append((str(p["name"]), value))
                elif method in {"POST", "PUT", "PATCH"} and group in {"body", "multipart"}:
                    body[str(p["name"])] = value
    if query_bits:
        url += ("&" if "?" in url else "?") + parse.urlencode(query_bits)
    return url, (body or None)


def resolve(doc: dict, path: str, payload: dict):
    """Minimal dot-path resolver: a.b, [n] indexing, * wildcard over arrays."""
    cur = payload
    for part in path.split("."):
        if cur is None:
            return None
        m = re.fullmatch(r"([A-Za-z0-9_{}]+)\[(\d+|\*)\]", part)
        if m:
            key, idx = m.group(1), m.group(2)
            cur = cur.get(key) if isinstance(cur, dict) else None
            if isinstance(cur, list):
                if idx == "*":
                    cur = cur[0] if cur else None
                else:
                    cur = cur[int(idx)] if int(idx) < len(cur) else None
            continue
        cur = cur.get(part) if isinstance(cur, dict) else None
    return cur


def http_get(url: str, timeout: float = 30.0) -> tuple[int, str]:
    req = request.Request(url, headers={"User-Agent": "nightshift-miner-verify/1.0", "Accept": "application/json"})
    try:
        with request.urlopen(req, timeout=timeout) as res:
            return res.status, res.read().decode("utf-8", "replace")
    except error.HTTPError as e:
        return e.code, e.read().decode("utf-8", "replace")


def main() -> int:
    targets = sys.argv[1:]
    if not targets:
        print("usage: verify_upstream.py <miner.yaml> [more...]")
        return 1
    fixtures_dir = Path("miner/fixtures")
    fixtures_dir.mkdir(parents=True, exist_ok=True)
    failures = 0

    for target in targets:
        path = Path(target)
        doc = yaml.safe_load(path.read_text())
        slug = doc["slug"]
        declared_examples = {str(v) for v in EXAMPLES.values() for v in (v if isinstance(v, dict) else [v])}
        print(f"== {slug} ({doc['base_url']}) ==")
        for i, ep in enumerate(doc.get("endpoints") or []):
            intents = ep.get("intents") or []
            intent = intents[0] if intents else ""
            url, body = build_call(doc, ep, intent, declared_examples)
            print(f"  endpoint {ep.get('path')} [{intent}] -> GET {url}")
            status, text = http_get(url)
            fixture = fixtures_dir / f"{slug}__{re.sub(r'[^a-zA-Z0-9]+', '_', ep.get('path'))}__{i}.json"
            evidence = {"url": url, "status": status, "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
            try:
                payload = json.loads(text)
                evidence["response"] = payload
                parsed = True
            except json.JSONDecodeError:
                evidence["response_text"] = text[:2000]
                parsed = False
            fixture.write_text(json.dumps(evidence, indent=1)[:200_000])
            print(f"    HTTP {status} ({'json' if parsed else 'text'}) -> {fixture}")
            if status != 200:
                print(f"    PROBLEM: non-200 status — the node's sandbox test would flag this endpoint")
                failures += 1
                continue
            # Assert the documented output paths resolve.
            om = (doc.get("intent_mapping") or {}).get(intent) or {}
            for field, spec in (om.get("output") or {}).items():
                got = resolve(doc, spec.get("path", ""), payload)
                ok = got is not None
                print(f"    output.{field} <- {spec.get('path')} => {str(got)[:60]} {'OK' if ok else 'EMPTY'}")
                if not ok:
                    failures += 1
            if not parsed and (om.get("output") or {}):
                print("    PROBLEM: response is not JSON but output paths were declared")
                failures += 1
    print(f"\n{'ALL VERIFIED' if failures == 0 else str(failures) + ' PROBLEM(S) — fix before registering'}")
    return 0 if failures == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
