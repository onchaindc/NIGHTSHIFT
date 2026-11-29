#!/usr/bin/env python3
"""
Static validation of a Telegraph miner YAML against the V2 closed-set rules.

Checks (fail fast, one line per problem):
  - PyYAML parses the file;
  - exactly the six required top-level fields are present (version, kind, id,
    slug, name, base_url);
  - only V2-known top-level keys (the node rejects unknown ones outright);
  - id is a positive integer; slug is kebab-case ^[a-z0-9]+(-[a-z0-9]+)*$;
  - base_url is an http(s) URL;
  - every endpoint has path/external_path/method/description/intents, and its
    intents are EXACT intent ids (upper snake case, never a prefix);
  - semantics.supported_intents exists, is non-empty, exact (no prefixes), and
    every endpoint intent is declared there;
  - params entries carry name/type/intents/description;
  - if signal_mapping is declared it only uses confidence_field/label_field/
    reason_field;
  - limitation properties come from the closed set with valid operators.

Usage: python3 tools/validate_yaml.py miners/<slug>/miner.yaml [more.yaml ...]
Exit 0 when every file passes; 1 with the problem lines otherwise.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

import yaml

REQUIRED_TOP = {"version", "kind", "id", "slug", "name", "base_url"}
KNOWN_TOP = {
    "version", "kind", "id", "slug", "protocol", "name", "description", "base_url",
    "docs", "auth", "endpoints", "semantics", "errors", "limitations",
    "input_schema", "output_schema", "intent_mapping",
    "cache_ttl_sec", "rate_limit_per_sec", "circuit_threshold", "circuit_cooldown_seconds",
    "on_chain", "polling",
}
ENDPOINT_REQUIRED = {"path", "external_path", "method", "description", "intents"}
ENDPOINT_KNOWN = ENDPOINT_REQUIRED | {"params", "endpoint_base_url", "content_type", "multipart_fields", "param_map"}
SIGNAL_ALLOWED = {"confidence_field", "label_field", "reason_field"}
LIMIT_PROPERTIES = {"size_bytes", "value", "length", "count", "rate"}
LIMIT_OPERATORS = {"lte", "lt", "gte", "gt", "eq"}
METHODS = {"GET", "POST", "PUT", "PATCH", "DELETE"}
SLUG_RE = re.compile(r"^[a-z0-9]+(-[a-z0-9]+)*$")
INTENT_RE = re.compile(r"^[A-Z][A-Z0-9]*(_[A-Z0-9]+)+$")  # UPPER_SNAKE with a separator — exact id, not a prefix


def problems_for(path: Path) -> list[str]:
    problems: list[str] = []
    try:
        doc = yaml.safe_load(path.read_text())
    except Exception as exc:  # noqa: BLE001 — the node is equally unforgiving
        return [f"{path.name}: YAML does not parse: {exc}"]
    if not isinstance(doc, dict):
        return [f"{path.name}: top level must be a mapping"]

    missing = REQUIRED_TOP - doc.keys()
    if missing:
        problems.append(f"{path.name}: missing required fields: {sorted(missing)}")
    unknown = set(doc.keys()) - KNOWN_TOP
    if unknown:
        problems.append(f"{path.name}: unknown top-level keys (closed set): {sorted(unknown)}")

    if "version" in doc and str(doc["version"]) != "1":
        problems.append(f"{path.name}: version must be \"1\", got {doc['version']!r}")
    if "kind" in doc and doc["kind"] not in {"miner", "validator", "subnet"}:
        problems.append(f"{path.name}: kind must be miner|validator|subnet, got {doc['kind']!r}")
    if "id" in doc and not (isinstance(doc["id"], int) and doc["id"] > 0):
        problems.append(f"{path.name}: id must be a positive integer, got {doc['id']!r}")
    if "slug" in doc and not SLUG_RE.match(str(doc.get("slug", ""))):
        problems.append(f"{path.name}: slug must be kebab-case, got {doc.get('slug')!r}")
    if "base_url" in doc and not re.match(r"^https?://", str(doc.get("base_url", ""))):
        problems.append(f"{path.name}: base_url must start with http(s)://, got {doc.get('base_url')!r}")

    endpoint_intents: set[str] = set()
    for i, ep in enumerate(doc.get("endpoints") or []):
        label = f"{path.name} endpoints[{i}]"
        if not isinstance(ep, dict):
            problems.append(f"{label}: must be a mapping")
            continue
        missing_e = ENDPOINT_REQUIRED - ep.keys()
        if missing_e:
            problems.append(f"{label}: missing required endpoint fields: {sorted(missing_e)}")
        unknown_e = set(ep.keys()) - ENDPOINT_KNOWN
        if unknown_e:
            problems.append(f"{label}: unknown endpoint keys (closed set): {sorted(unknown_e)}")
        if str(ep.get("method", "")).upper() not in METHODS:
            problems.append(f"{label}: method must be one of {sorted(METHODS)}, got {ep.get('method')!r}")
        intents = ep.get("intents") or []
        if not intents:
            problems.append(f"{label}: at least one intent must be declared")
        for intent in intents:
            if not INTENT_RE.match(str(intent)):
                problems.append(f"{label}: intent {intent!r} is not an exact UPPER_SNAKE intent id (prefixes are refused)")
            endpoint_intents.add(str(intent))
        for group, groups in (ep.get("params") or {}).items():
            if group not in {"body", "query", "path", "header", "multipart"}:
                problems.append(f"{label}: params group {group!r} is not in body|query|path|header|multipart")
            if not isinstance(groups, dict):
                problems.append(f"{label}: params.{group} must be an object with required/optional lists")
                continue
            for slot in ("required", "optional"):
                for j, p in enumerate(groups.get(slot) or []):
                    if not isinstance(p, dict) or not {"name", "type", "intents", "description"} <= set(p.keys()):
                        problems.append(f"{label} params.{group}.{slot}[{j}]: each param needs name/type/intents/description")

    sem = doc.get("semantics") or {}
    supported = [str(s) for s in (sem.get("supported_intents") or [])]
    if not supported:
        problems.append(f"{path.name}: semantics.supported_intents is required and non-empty")
    for intent in supported:
        if not INTENT_RE.match(intent):
            problems.append(f"{path.name}: supported intent {intent!r} is not an exact intent id")
    undeclared = endpoint_intents - set(supported)
    if undeclared:
        problems.append(f"{path.name}: endpoint intents not declared in supported_intents: {sorted(undeclared)}")

    sm = sem.get("signal_mapping")
    if sm is not None:
        bad = set(sm.keys()) - SIGNAL_ALLOWED
        if bad:
            problems.append(f"{path.name}: signal_mapping only allows {sorted(SIGNAL_ALLOWED)}, got {sorted(bad)}")

    for i, lim in enumerate(doc.get("limitations") or []):
        prop = lim.get("property")
        if prop is not None and prop not in LIMIT_PROPERTIES:
            problems.append(f"{path.name} limitations[{i}]: property {prop!r} not in {sorted(LIMIT_PROPERTIES)}")
        op = lim.get("operator")
        if op is not None and op not in LIMIT_OPERATORS:
            problems.append(f"{path.name} limitations[{i}]: operator {op!r} not in {sorted(LIMIT_OPERATORS)}")
        if not lim.get("code") or not lim.get("message"):
            problems.append(f"{path.name} limitations[{i}]: code and message are required")

    return problems


def main() -> int:
    paths = [Path(p) for p in sys.argv[1:]]
    if not paths:
        print("usage: validate_yaml.py <miner.yaml> [more...]")
        return 1
    all_problems: list[str] = []
    for path in paths:
        all_problems.extend(problems_for(path))
    for p in all_problems:
        print("PROBLEM:", p)
    if all_problems:
        print(f"\n{len(all_problems)} problem(s) across {len(paths)} file(s) — the node would refuse or misroute these.")
        return 1
    print(f"OK: {len(paths)} file(s) pass the V2 closed-set checks.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
