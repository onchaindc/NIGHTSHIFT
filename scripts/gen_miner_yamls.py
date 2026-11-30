#!/usr/bin/env python3
"""Generate all NIGHTSHIFT miner.yaml files (12 miners / 13 intents).

House pattern mirrors nightshift-fx/nightshift-cve: self-hosted endpoint on the
production app, verbatim `query` param plus intent-specific optional params,
signal_mapping on verdict/confidence/reason, honest limitations.
Usage: python3 scripts/gen_miner_yamls.py   (run from repo root)
"""
from __future__ import annotations

import io
from pathlib import Path

import yaml

BASE = "https://nightshift-telegraph.vercel.app"
REPO = "https://github.com/onchaindc/NIGHTSHIFT/tree/main/miner"
OUT = Path("miner/miners")


def ep(name: str, description: str, intents: list[str], extra_params: list[dict] | None = None) -> dict:
    required = [
        {
            "name": "query",
            "type": "string",
            "intents": ["*"],
            "description": "The full question in plain language, kept verbatim. "
            + description.split("\n")[0].strip(),
        }
    ]
    params: dict = {"query": {"required": required}}
    if extra_params:
        params["query"]["optional"] = extra_params
    return {
        "path": f"/api/miner/{name}",
        "external_path": f"/api/miner/{name}",
        "method": "GET",
        "description": description,
        "intents": intents,
        "params": params,
    }


def limitations(params: list[tuple[str, str, int]], rates: tuple[int, int] = (300, 8)) -> list[dict]:
    """(param, message, max_len) triples + the shared rate-limit block."""
    out = []
    for param, message, max_len in params:
        out.append(
            {
                "code": "MAX_PARAM_VALUE",
                "message": message,
                "param": param,
                "property": "length",
                "operator": "lte",
                "value_num": max_len,
            }
        )
    out.append(
        {
            "code": "RATE_LIMIT",
            "message": "Keep under the stated requests per second per client; the resolver caches at the edge.",
            "property": "rate",
            "operator": "lte",
            "value_num": rates[1],
            "window_seconds": 1,
        }
    )
    return out


def miner(
    id_: int,
    slug: str,
    name: str,
    description: str,
    endpoint: dict,
    intents: list[str],
    schema_props: dict,
    limits: list[dict],
    cache_ttl: int = 60,
) -> dict:
    return {
        "version": "1",
        "kind": "miner",
        "id": id_,
        "slug": slug,
        "protocol": "generic",
        "name": name,
        "description": description,
        "base_url": BASE,
        "docs": {"website": BASE, "repository": REPO},
        "endpoints": [endpoint],
        "semantics": {
            "signal_mapping": {
                "confidence_field": "confidence",
                "label_field": "verdict",
                "reason_field": "reason",
            },
            "supported_intents": intents,
        },
        "output_schema": {
            "type": "object",
            "required": ["verdict", "confidence", "reason", "source"],
            "properties": schema_props,
        },
        "limitations": limits,
        "cache_ttl_sec": cache_ttl,
        "rate_limit_per_sec": 8,
        "circuit_threshold": 5,
        "circuit_cooldown_seconds": 30,
    }


def p(name: str, desc: str, type_: str = "string") -> dict:
    return {"name": name, "type": type_, "intents": ["*"], "description": desc}


def s(t: str, desc: str, nullable: bool = True) -> dict:
    out: dict = {"description": desc}
    out["type"] = [t, "null"] if nullable else t
    return out


MINERS: list[dict] = [
    # ------------------------------------------------------------------ 914004
    miner(
        914004,
        "nightshift-crypto",
        "Nightshift Crypto Price (Yahoo + Coinbase + Binance.US)",
        "Spot USD price for any crypto asset, read live at question time from "
        "Yahoo Finance's keyless chart API, with Coinbase spot and Binance.US "
        "ticker as fallbacks. The scored field is price_usd, mirrored under "
        "usd_price, price, current_price and last_price. The asset is recovered "
        "from the question verbatim (symbol, $TICKER or well-known name); "
        "unknown names are answered as symbol_not_identified, never a guessed price.",
        ep(
            "crypto",
            "CRYPTO_PRICE_USD: current USD price of a crypto asset, for example "
            '"What is the current price of BTC in dollars?" or "ethereum price". '
            "The answer number is at price_usd (usd_price/price/current_price/"
            "last_price carry the same value); available is true only when a live "
            "quote was read, and verdict distinguishes quoted, "
            "symbol_not_identified, not_found_on_yahoo and upstream_error.",
            ["CRYPTO_PRICE_USD"],
            [p("symbol", "Bare asset ticker, for example \"BTC\".", )],
        ),
        ["CRYPTO_PRICE_USD"],
        {
            "available": s("boolean", "True only when a live quote was read."),
            "verdict": s("string", "quoted | symbol_not_identified | not_found_on_yahoo | upstream_error"),
            "symbol": s("string", "The resolved trading pair, e.g. BTC-USD."),
            "price_usd": s("number", "SCORED FIELD: current USD spot price."),
            "usd_price": s("number", "Same value as price_usd."),
            "price": s("number", "Same value as price_usd."),
            "current_price": s("number", "Same value as price_usd."),
            "last_price": s("number", "Same value as price_usd."),
            "currency": s("string", "Always USD when quoted."),
            "market_time": s("string", "Quote time, ISO 8601, when the source reports it."),
            "answer": s("string", "One-sentence natural-language answer."),
        },
        limitations([("query", "The verbatim question; over 500 characters is rejected.", 500)]),
        cache_ttl=15,
    ),
    # ------------------------------------------------------------------ 914005
    miner(
        914005,
        "nightshift-fx-convert",
        "Nightshift FX Convert (Frankfurter ECB)",
        "Amount-preserving currency conversion (CURRENCY_EXCHANGE_CONVERT) from "
        "the ECB-referenced Frankfurter service, read live at question time: "
        "\"convert 100 USD to EUR\" returns the exact converted amount in the "
        "scored field converted_amount (mirrored under result and "
        "converted_value), plus the mid-market rate used and the inverse rate. "
        "Unsupported currencies or malformed amounts are answered honestly as "
        "not convertible, never guessed.",
        ep(
            "fxconvert",
            "CURRENCY_EXCHANGE_CONVERT: convert an amount between two fiat "
            'currencies, for example "Convert 100 USD to EUR". The converted '
            "number is at converted_amount (result/converted_value carry the "
            "same value); rate holds the mid-market rate used (quote per base) "
            "and inverse_rate its reciprocal; available is true only when the "
            "conversion succeeded; verdict distinguishes converted, "
            "unsupported_currency, no_pairs_identified and upstream_error.",
            ["CURRENCY_EXCHANGE_CONVERT"],
            [
                p("base", "Base currency code, for example \"USD\"."),
                p("symbols", "Quote currency code, for example \"EUR\"."),
            ],
        ),
        ["CURRENCY_EXCHANGE_CONVERT"],
        {
            "available": s("boolean", "True only when a conversion was computed."),
            "verdict": s("string", "converted | unsupported_currency | no_pairs_identified | upstream_error"),
            "base": s("string", "Base currency code."),
            "quote": s("string", "Quote currency code."),
            "amount": s("number", "The input amount."),
            "converted_amount": s("number", "SCORED FIELD: amount expressed in the quote currency."),
            "result": s("number", "Same value as converted_amount."),
            "converted_value": s("number", "Same value as converted_amount."),
            "rate": s("number", "Mid-market rate used (quote units per 1 base)."),
            "inverse_rate": s("number", "Base units per 1 quote."),
            "date": s("string", "ECB reference date of the rate, ISO YYYY-MM-DD."),
            "answer": s("string", "One-sentence natural-language answer."),
        },
        limitations([("query", "The verbatim question; over 300 characters is rejected.", 300)]),
        cache_ttl=300,
    ),
    # ------------------------------------------------------------------ 914006
    miner(
        914006,
        "nightshift-weather",
        "Nightshift Weather (Open-Meteo)",
        "Current observed temperature for any named place, read live from "
        "Open-Meteo's keyless APIs: geocoding resolves the place (Open-Meteo "
        "geocoder with Nominatim and Photon fallbacks), then the forecast API "
        "returns the station-observed temperature. The scored field is "
        "temperature_c, mirrored under current_temperature_c, temp_c and "
        "temperature, with the Fahrenheit conversion alongside. Unknown places "
        "are location_not_found, never a guessed temperature.",
        ep(
            "weather",
            "WEATHER_CHECK_TEMPERATURE: current temperature at a place, for "
            'example "What is the current temperature in Tokyo?". The answer '
            "number in Celsius is at temperature_c (current_temperature_c/"
            "temp_c/temperature carry the same value) and temperature_f holds "
            "the Fahrenheit conversion; observed_at is the observation time. "
            "verdict distinguishes ok, location_not_identified, "
            "location_not_found and upstream_error.",
            ["WEATHER_CHECK_TEMPERATURE"],
            [p("location", "Place or city name, for example \"Tokyo\".")],
        ),
        ["WEATHER_CHECK_TEMPERATURE"],
        {
            "available": s("boolean", "True only when a live observation was read."),
            "verdict": s("string", "ok | location_not_identified | location_not_found | upstream_error"),
            "location": s("string", "Resolved place, as city, region, country."),
            "country": s("string", "Country of the resolved place."),
            "temperature_c": s("number", "SCORED FIELD: current temperature in degrees Celsius."),
            "current_temperature_c": s("number", "Same value as temperature_c."),
            "temp_c": s("number", "Same value as temperature_c."),
            "temperature": s("number", "Same value as temperature_c."),
            "temperature_f": s("number", "Same temperature in degrees Fahrenheit."),
            "apparent_temperature_c": s("number", "Feels-like temperature in Celsius."),
            "observed_at": s("string", "Observation timestamp from the source."),
            "answer": s("string", "One-sentence natural-language answer."),
        },
        limitations([("query", "The verbatim question; over 300 characters is rejected.", 300)]),
    ),
    # ------------------------------------------------------------------ 914007
    miner(
        914007,
        "nightshift-ssl",
        "Nightshift SSL Certificate Verifier (direct TLS)",
        "TLS certificate facts for any hostname, read by opening a real TLS "
        "connection to the host at question time — no reputation API, the "
        "answer is the certificate itself: chain-validity verdict against the "
        "Node.js trust store, issuer, subject, SANs, and notBefore/notAfter "
        "with days remaining. The scored fields are valid (boolean), not_after "
        "(ISO) and days_remaining (number). A host that serves no TLS is "
        "answered unreachable, never guessed.",
        ep(
            "ssl",
            "SSL_VERIFICATION_CERT: is the TLS certificate of a host valid and "
            'when does it expire, for example "Is the certificate on github.com '
            'valid?". valid/chain_valid/is_valid/certificate_valid carry the '
            "chain-verification boolean; not_after/valid_to/expires_at carry "
            "the expiry (ISO 8601) and days_remaining its day count; issuer, "
            "common_name and subject_alt_names name the certificate. verdict "
            "distinguishes ok, unreachable and domain_not_identified.",
            ["SSL_VERIFICATION_CERT"],
            [p("domain", "Hostname to probe, for example \"github.com\"."), p("port", "TLS port, default 443.", "number")],
        ),
        ["SSL_VERIFICATION_CERT"],
        {
            "available": s("boolean", "True only when a live certificate was read."),
            "verdict": s("string", "ok | unreachable | domain_not_identified"),
            "domain": s("string", "The probed hostname."),
            "valid": s("boolean", "SCORED FIELD: certificate chain verifies and is time-valid."),
            "chain_valid": s("boolean", "Same value as valid."),
            "is_valid": s("boolean", "Same value as valid."),
            "certificate_valid": s("boolean", "Same value as valid."),
            "not_after": s("string", "SCORED FIELD: certificate expiry, ISO 8601."),
            "valid_to": s("string", "Same value as not_after."),
            "expires_at": s("string", "Same value as not_after."),
            "days_remaining": s("number", "Days from now until not_after."),
            "not_before": s("string", "Certificate start of validity, ISO 8601."),
            "issuer": s("string", "Issuing certificate authority."),
            "common_name": s("string", "Certificate subject CN."),
            "subject_alt_names": {"type": "array", "description": "SAN entries from the leaf certificate."},
            "authorization_error": s("string", "Chain-verification error, when verification fails."),
            "answer": s("string", "One-sentence natural-language answer."),
        },
        limitations([("query", "The verbatim question; over 300 characters is rejected.", 300)]),
        cache_ttl=120,
    ),
    # ------------------------------------------------------------------ 914008
    miner(
        914008,
        "nightshift-threat",
        "Nightshift Threat Intelligence (GreyNoise + DNS/RDAP)",
        "Threat assessment for an IP address or domain, read live: IPv4/IPv6 "
        "indicators go to GreyNoise's keyless community API (internet-scanning "
        "history, known-benign RIOT list, classification and tags); domains get "
        "factual live reads — DNS resolution plus RDAP registration age, the "
        "classic phishing-window signal. Every claim names its source; an "
        "unobserved IP is reported as not observed, never declared clean.",
        ep(
            "threat",
            "THREAT_INTELLIGENCE_INDICATOR: is this IP or domain a threat, for "
            'example "Is 1.2.3.4 a threat?" or "check github.com". For IPs the '
            "scored fields are noise, riot, classification and tags (GreyNoise); "
            "for domains resolved_ips, domain_created_at and domain_age_days "
            "(live DNS + RDAP). verdict distinguishes reported_malicious, "
            "known_benign, not_observed, active_domain, unresolvable and "
            "indicator_not_identified.",
            ["THREAT_INTELLIGENCE_INDICATOR"],
            [
                p("indicator", "The indicator, for example \"1.2.3.4\" or \"github.com\"."),
                p("ip", "IPv4/IPv6 address, for example \"8.8.8.8\"."),
                p("domain", "Domain name, for example \"github.com\"."),
            ],
        ),
        ["THREAT_INTELLIGENCE_INDICATOR"],
        {
            "available": s("boolean", "True when the indicator was assessed against live sources."),
            "verdict": s("string", "reported_malicious | known_benign | not_observed | active_domain | unresolvable | indicator_not_identified | upstream_error"),
            "indicator": s("string", "The assessed IP or domain."),
            "type": s("string", "ip | domain."),
            "noise": s("boolean", "GreyNoise: observed scanning the internet."),
            "riot": s("boolean", "GreyNoise RIOT: known-benign infrastructure."),
            "classification": s("string", "GreyNoise classification (benign/malicious/suspicious)."),
            "name": s("string", "GreyNoise actor/organization name."),
            "tags": {"type": "array", "description": "GreyNoise tags for the indicator."},
            "resolved_ips": {"type": "array", "description": "Live DNS A/AAAA records for a domain."},
            "domain_created_at": s("string", "RDAP registration date, ISO 8601."),
            "domain_age_days": s("number", "Days since registration — young domains are the phishing-window signal."),
            "registrar": s("string", "RDAP registrar of record."),
            "answer": s("string", "One-sentence natural-language answer."),
        },
        limitations([("query", "The verbatim question; over 300 characters is rejected.", 300)]),
        cache_ttl=300,
    ),
    # ------------------------------------------------------------------ 914009
    miner(
        914009,
        "nightshift-sports",
        "Nightshift Sports Scores (ESPN)",
        "Live and final scores for NFL, NBA, MLB, NHL, NCAA football and "
        "basketball, Premier League and MLS, read live from ESPN's keyless "
        "public scoreboard API. The league is detected from the question, a "
        "team name picks the game, and an optional date selects a day. Scores "
        "live in home_score/away_score (score carries them as a string), the "
        "winner is named for finished games, and the status/clock is included "
        "for live ones. Unknown teams are answered as not playing, never guessed.",
        ep(
            "sports",
            "SPORTS_SCORE_GENERAL: current or final score of a game, for "
            'example "What is the NFL score right now?" or "What is the score '
            'of the Lakers game?". GAME_RESULT_GENERAL: who won, for example '
            '"Who won the NBA game last night?" — pass date (YYYYMMDD) for a '
            "specific day. The numbers are at home_score/away_score (score is "
            "the away-home string), status carries the game clock/detail and "
            "winner/loser name the teams for finished games. verdict "
            "distinguishes ok, league_not_identified, no_games, "
            "team_not_playing and upstream_error.",
            ["SPORTS_SCORE_GENERAL", "GAME_RESULT_GENERAL"],
            [
                p("league", "League key, for example \"nfl\" (nfl, nba, mlb, nhl, ncaaf, ncaab, epl, mls)."),
                p("team", "Team name filter, for example \"Chiefs\"."),
                p("date", "Game date as YYYYMMDD or YYYY-MM-DD, for example \"20261129\"."),
            ],
        ),
        ["SPORTS_SCORE_GENERAL", "GAME_RESULT_GENERAL"],
        {
            "available": s("boolean", "True only when a game was found on the scoreboard."),
            "verdict": s("string", "ok | league_not_identified | no_games | team_not_playing | upstream_error"),
            "league": s("string", "League label, e.g. NFL."),
            "home_team": s("string", "Home team display name."),
            "away_team": s("string", "Away team display name."),
            "home_score": s("number", "SCORED FIELD: home team's score."),
            "away_score": s("number", "SCORED FIELD: away team's score."),
            "score": s("string", "Score as an away-home string, e.g. \"24-17\"."),
            "status": s("string", "Game state: scheduled detail, live clock, or final."),
            "winner": s("string", "Winning team for finished games."),
            "loser": s("string", "Losing team for finished games."),
            "game_time": s("string", "Scheduled/observed game time, ISO 8601."),
            "venue": s("string", "Venue name when reported."),
            "answer": s("string", "One-sentence natural-language answer."),
        },
        limitations([("query", "The verbatim question; over 300 characters is rejected.", 300)]),
        cache_ttl=15,
    ),
    # ------------------------------------------------------------------ 914010
    miner(
        914010,
        "nightshift-ipgeo",
        "Nightshift IP Geolocation (ipwho.is / geojs / ip-api)",
        "Geolocation for any IP address, read live with three keyless sources "
        "tried in order (ipwho.is, geojs.io, ip-api.com) so a single source "
        "outage never blanks the answer. The scored fields are country, city, "
        "latitude and longitude (lat/lon mirrors), plus region, ASN and org. "
        "A question with no IP is answered ip_not_identified — the caller's "
        "own location would answer a different question and is never returned.",
        ep(
            "ipgeo",
            "IP_GEOLOCATION_GENERAL: where is this IP located, for example "
            '"Where is 8.8.8.8 located?". country/country_code, region, city, '
            "latitude/longitude (lat/lon carry the same values), asn and org/"
            "isp are the scored fields; source names the geolocation service "
            "that answered. verdict distinguishes ok, ip_not_identified and "
            "upstream_error.",
            ["IP_GEOLOCATION_GENERAL"],
            [p("ip", "IPv4/IPv6 address, for example \"8.8.8.8\".")],
        ),
        ["IP_GEOLOCATION_GENERAL"],
        {
            "available": s("boolean", "True only when a live geolocation was read."),
            "verdict": s("string", "ok | ip_not_identified | upstream_error"),
            "ip": s("string", "The geolocated address."),
            "country": s("string", "SCORED FIELD: country name."),
            "country_code": s("string", "ISO 3166 code."),
            "region": s("string", "State/region name."),
            "city": s("string", "SCORED FIELD: city name."),
            "latitude": s("number", "SCORED FIELD: latitude in decimal degrees."),
            "longitude": s("number", "SCORED FIELD: longitude in decimal degrees."),
            "lat": s("number", "Same value as latitude."),
            "lon": s("number", "Same value as longitude."),
            "asn": s("number", "Autonomous system number."),
            "org": s("string", "Owning organization/ISP."),
            "isp": s("string", "Same value as org."),
            "source": s("string", "Which geolocation source answered."),
            "answer": s("string", "One-sentence natural-language answer."),
        },
        limitations([("query", "The verbatim question; over 300 characters is rejected.", 300)]),
        cache_ttl=300,
    ),
    # ------------------------------------------------------------------ 914011
    miner(
        914011,
        "nightshift-grammar",
        "Nightshift Grammar & Spell Check (LanguageTool)",
        "Grammar and spelling correction from LanguageTool's public API — a "
        "real rule-based engine, not an LLM guess: every issue carries its "
        "rule category, a human message and concrete replacement(s), and "
        "corrected_text applies each non-overlapping first suggestion. The "
        "scored fields are has_errors (boolean) and error_count (number), "
        "with the full issues array beside them. Supports 30+ languages.",
        ep(
            "grammar",
            "GRAMMAR_SPELL_CHECK_GENERAL: check a sentence for grammar and "
            'spelling errors, for example "Check this sentence: I has went to '
            'the store.". has_errors is the scored boolean, error_count/'
            "issue_count/issues_found the scored number, corrected_text the "
            "corrected sentence, and issues[] lists every rule hit with "
            "message and suggestion. verdict distinguishes ok, "
            "text_not_provided and upstream_error.",
            ["GRAMMAR_SPELL_CHECK_GENERAL"],
            [
                p("text", "The sentence to check."),
                p("language", "BCP-47 code, for example \"en-US\" (default en-US)."),
            ],
        ),
        ["GRAMMAR_SPELL_CHECK_GENERAL"],
        {
            "available": s("boolean", "True only when the engine returned a verdict."),
            "verdict": s("string", "ok | text_not_provided | upstream_error"),
            "language": s("string", "Language code used for the check."),
            "has_errors": s("boolean", "SCORED FIELD: true when at least one rule fired."),
            "error_count": s("number", "SCORED FIELD: number of issues found."),
            "issue_count": s("number", "Same value as error_count."),
            "issues_found": s("number", "Same value as error_count."),
            "spelling_error_count": s("number", "Issues in the TYPOS category."),
            "corrected_text": s("string", "Text with each non-overlapping first suggestion applied."),
            "issues": {"type": "array", "description": "Every issue: offset, length, original, message, suggestion, rule_id, category."},
            "answer": s("string", "One-sentence natural-language summary."),
        },
        limitations([("query", "The verbatim question; over 2000 characters is rejected.", 2000)]),
        cache_ttl=300,
    ),
    # ------------------------------------------------------------------ 914012
    miner(
        914012,
        "nightshift-academic",
        "Nightshift Academic Search (Crossref / DBLP / Europe PMC)",
        "Real scholarly papers for any research topic, read live from "
        "Crossref's keyless works API (170M+ records) with DBLP for "
        "computer-science queries and Europe PMC for biomedical ones. Every "
        "result is a real indexed record — title, authors, year, venue, DOI "
        "and citation count — so the miner cannot invent a reference: it "
        "relays what the index returned or answers no_results honestly.",
        ep(
            "academic",
            "ACADEMIC_SEARCH_GENERAL: search scholarly literature, for example "
            '"Find papers on CRISPR gene editing". The scored fields are count '
            "(result_count) and the results array; each result carries title, "
            "authors, year, venue, citations, doi and url; top_result_title/"
            "top_result_year/top_result_doi summarize the lead hit. verdict "
            "distinguishes ok, query_not_provided, no_results and "
            "upstream_error.",
            ["ACADEMIC_SEARCH_GENERAL"],
            [p("search", "Topic keywords, for example \"CRISPR gene editing\".")],
        ),
        ["ACADEMIC_SEARCH_GENERAL"],
        {
            "available": s("boolean", "True only when indexed results were returned."),
            "verdict": s("string", "ok | query_not_provided | no_results | upstream_error"),
            "query": s("string", "The research topic searched."),
            "count": s("number", "SCORED FIELD: number of records returned."),
            "result_count": s("number", "Same value as count."),
            "results": {"type": "array", "description": "Records: title, authors, year, venue, citations, doi, url."},
            "top_result_title": s("string", "Title of the lead result."),
            "top_result_year": s("number", "Year of the lead result."),
            "top_result_doi": s("string", "DOI of the lead result."),
            "answer": s("string", "One-sentence natural-language answer."),
        },
        limitations([("query", "The verbatim question; over 500 characters is rejected.", 500)]),
        cache_ttl=600,
    ),
    # ------------------------------------------------------------------ 914013
    miner(
        914013,
        "nightshift-tvl",
        "Nightshift TVL Lookup (DefiLlama)",
        "Total value locked for any DeFi protocol, read live from DefiLlama's "
        "keyless API: the protocol is resolved against DefiLlama's catalog "
        "(name/symbol, module-cached 30 minutes) and the number comes from "
        "the per-protocol endpoint the whole industry quotes. The scored "
        "field is tvl_usd, mirrored under tvl, total_value_locked_usd and "
        "total_tvl_usd. Unknown protocols are not_in_catalog, never a "
        "guessed figure.",
        ep(
            "tvl",
            "TVL_LOOKUP_GENERAL: total value locked of a DeFi protocol, for "
            'example "What is the TVL of Aave?". The dollar number is at '
            "tvl_usd (tvl/total_value_locked_usd/total_tvl_usd carry the same "
            "value); category and chains describe the protocol. verdict "
            "distinguishes ok, protocol_not_identified, not_in_catalog and "
            "upstream_error.",
            ["TVL_LOOKUP_GENERAL"],
            [p("protocol", "Protocol name, for example \"Aave\".")],
        ),
        ["TVL_LOOKUP_GENERAL"],
        {
            "available": s("boolean", "True only when a live TVL was read."),
            "verdict": s("string", "ok | protocol_not_identified | not_in_catalog | upstream_error"),
            "protocol": s("string", "Resolved protocol name."),
            "slug": s("string", "DefiLlama slug the number was read from."),
            "tvl_usd": s("number", "SCORED FIELD: total value locked in USD."),
            "tvl": s("number", "Same value as tvl_usd."),
            "total_value_locked_usd": s("number", "Same value as tvl_usd."),
            "total_tvl_usd": s("number", "Same value as tvl_usd."),
            "category": s("string", "DefiLlama category, e.g. Lending or Dexs."),
            "chains": {"type": "array", "description": "Chains the protocol deploys on."},
            "answer": s("string", "One-sentence natural-language answer."),
        },
        limitations([("query", "The verbatim question; over 300 characters is rejected.", 300)]),
        cache_ttl=120,
    ),
    # ------------------------------------------------------------------ 914014
    miner(
        914014,
        "nightshift-gas",
        "Nightshift Gas Price (chain RPCs via publicnode)",
        "Current gas price for Ethereum, Base, Arbitrum One, OP Mainnet, "
        "Polygon PoS, BNB Smart Chain, Avalanche C-Chain and Gnosis, read "
        "live from each chain's public node RPC: eth_gasPrice plus "
        "eth_feeHistory for the EIP-1559 base and priority fees, converted "
        "to gwei. The scored field is gas_price_gwei (gas_gwei mirror), with "
        "gas_price_wei and base_fee_gwei beside it. An unknown chain is "
        "chain_not_supported, never a guessed number.",
        ep(
            "gas",
            "GAS_PRICE_GENERAL: current gas price on a chain, for example "
            '"What is the gas price on Base right now?" (chains: ethereum, '
            "base, arbitrum, optimism, polygon, bsc, avalanche, gnosis). The "
            "gwei number is at gas_price_gwei (gas_gwei carries the same "
            "value); gas_price_wei is the raw wei hex, base_fee_gwei and "
            "priority_fee_gwei the EIP-1559 components. verdict distinguishes "
            "ok, chain_not_supported and upstream_error.",
            ["GAS_PRICE_GENERAL"],
            [p("chain", "Chain name, for example \"base\".")],
        ),
        ["GAS_PRICE_GENERAL"],
        {
            "available": s("boolean", "True only when a live RPC read succeeded."),
            "verdict": s("string", "ok | chain_not_supported | upstream_error"),
            "chain": s("string", "Chain label, e.g. Base."),
            "gas_price_gwei": s("number", "SCORED FIELD: current gas price in gwei."),
            "gas_gwei": s("number", "Same value as gas_price_gwei."),
            "gas_price_wei": s("string", "Raw eth_gasPrice result in wei (hex)."),
            "base_fee_gwei": s("number", "EIP-1559 base fee in gwei, when the chain reports it."),
            "base_fee_wei": s("string", "Base fee in wei (hex)."),
            "priority_fee_gwei": s("number", "50th-percentile priority fee in gwei, when reported."),
            "answer": s("string", "One-sentence natural-language answer."),
        },
        limitations([("query", "The verbatim question; over 300 characters is rejected.", 300)]),
        cache_ttl=10,
    ),
    # ------------------------------------------------------------------ 914015
    miner(
        914015,
        "nightshift-dns",
        "Nightshift DNS Records (system resolvers)",
        "DNS records for any domain — A, AAAA, MX, NS, TXT and CNAME — "
        "resolved live through the system's recursive resolvers with "
        "node:dns, no third-party API. The scored fields are the record "
        "arrays themselves (a, aaaa, mx, ns, txt), plus ips/resolved_ips and "
        "the first record's ttl_seconds. A host with no records is answered "
        "unresolvable — the one case where absence is the factual answer.",
        ep(
            "dns",
            "DNS_RECORD_LOOKUP_GENERAL: DNS records of a domain, for example "
            '"What are the MX records for gmail.com?". a, aaaa, mx, ns and '
            "txt hold the record arrays, ips/resolved_ips the flattened "
            "addresses, cname any alias, and record_types the types present. "
            "verdict distinguishes ok, domain_not_identified, unresolvable "
            "and upstream_error.",
            ["DNS_RECORD_LOOKUP_GENERAL"],
            [p("domain", "Domain name, for example \"gmail.com\".")],
        ),
        ["DNS_RECORD_LOOKUP_GENERAL"],
        {
            "available": s("boolean", "True when at least one record type resolved."),
            "verdict": s("string", "ok | domain_not_identified | unresolvable | upstream_error"),
            "domain": s("string", "The resolved domain."),
            "a": {"type": "array", "description": "SCORED FIELD: IPv4 addresses."},
            "aaaa": {"type": "array", "description": "IPv6 addresses."},
            "mx": {"type": "array", "description": "Mail exchanges as priority + exchange."},
            "ns": {"type": "array", "description": "Authoritative nameservers."},
            "txt": {"type": "array", "description": "TXT records, chunks joined."},
            "cname": s("string", "Canonical name alias, when present."),
            "ttl_seconds": s("number", "TTL of the A record, when reported."),
            "record_types": {"type": "array", "description": "Which record types are present."},
            "ips": {"type": "array", "description": "All A + AAAA addresses flattened."},
            "resolved_ips": {"type": "array", "description": "Same list as ips."},
            "answer": s("string", "One-sentence natural-language answer."),
        },
        limitations([("query", "The verbatim question; over 300 characters is rejected.", 300)]),
        cache_ttl=120,
    ),
]


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    for doc in MINERS:
        slug = doc["slug"]
        d = OUT / slug
        d.mkdir(exist_ok=True)
        with io.open(d / "miner.yaml", "w", encoding="utf-8") as f:
            yaml.dump(doc, f, sort_keys=False, allow_unicode=True, width=100, default_flow_style=False)
        print("wrote", d / "miner.yaml")


if __name__ == "__main__":
    main()
