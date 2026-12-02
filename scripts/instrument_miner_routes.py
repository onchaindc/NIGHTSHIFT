#!/usr/bin/env python3
"""Instrument every app-served miner route with the minerRoute recording
wrapper: rename `export async function GET` to an internal handler, append
the wrapped export. Idempotent (skips files already carrying the import)."""
import re
from pathlib import Path

ROUTES = {
    "crypto":    ("nightshift-crypto", 6236, ["CRYPTO_PRICE_USD"]),
    "cve":       ("nightshift-cve", 6227, ["CVE_LOOKUP_CVSS"]),
    "stock":     ("nightshift-stock", 6228, ["STOCK_PRICE_US_EQUITY"]),
    "fxconvert": ("nightshift-fx-convert", 6237, ["CURRENCY_EXCHANGE_CONVERT"]),
    "weather":   ("nightshift-weather", 6239, ["WEATHER_CHECK_TEMPERATURE"]),
    "ssl":       ("nightshift-ssl", 6241, ["SSL_VERIFICATION_CERT"]),
    "threat":    ("nightshift-threat", 6243, ["THREAT_INTELLIGENCE_INDICATOR"]),
    "sports":    ("nightshift-sports", 6244, ["SPORTS_SCORE_GENERAL", "GAME_RESULT_GENERAL"]),
    "ipgeo":     ("nightshift-ipgeo", 6246, ["IP_GEOLOCATION_GENERAL"]),
    "grammar":   ("nightshift-grammar", 6247, ["GRAMMAR_SPELL_CHECK_GENERAL"]),
    "academic":  ("nightshift-academic", 6248, ["ACADEMIC_SEARCH_GENERAL"]),
    "tvl":       ("nightshift-tvl", 6249, ["TVL_LOOKUP_GENERAL"]),
    "gas":       ("nightshift-gas", 6250, ["GAS_PRICE_GENERAL"]),
    "dns":       ("nightshift-dns", 6253, ["DNS_RECORD_LOOKUP_GENERAL"]),
}

BASE = Path("src/app/api/miner")
GET_LINE = "export async function GET(req: NextRequest): Promise<NextResponse> {"
NEW_LINE = "async function handle(req: NextRequest): Promise<NextResponse> {"

for name, (slug, miner_id, intents) in ROUTES.items():
    path = BASE / name / "route.ts"
    src = path.read_text()
    if "minerRoute" in src:
        print("skip (already instrumented):", path)
        continue
    if src.count(GET_LINE) != 1:
        raise SystemExit(f"FATAL: expected exactly one GET export in {path}, found {src.count(GET_LINE)}")
    src = src.replace(GET_LINE, NEW_LINE, 1)
    intents_src = "[" + ", ".join(f'"{i}"' for i in intents) + "]"
    src = src.rstrip("\n") + (
        f"\n\n// Every execution is recorded in the miner activity log; the response the\n"
        f"// network sees is unchanged whether recording succeeds or fails.\n"
        f"export const GET = minerRoute({{ slug: \"{slug}\", minerId: {miner_id}, intents: {intents_src} }}, handle);\n"
    )
    # add the import after the last existing import line
    lines = src.split("\n")
    last_import = max(i for i, l in enumerate(lines) if l.startswith("import "))
    lines.insert(last_import + 1, 'import { minerRoute } from "@/lib/miner-activity";')
    path.write_text("\n".join(lines))
    print("instrumented:", path, f"({slug} {miner_id})")
