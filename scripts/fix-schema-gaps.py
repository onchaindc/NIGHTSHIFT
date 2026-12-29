#!/usr/bin/env python3
"""Fix manifest schema gaps: every field referenced by an intent_mapping
output must exist in output_schema.properties (the node validates responses
against the manifest). Adds missing fields with permissive union types and
reports duplicate top-level schema keys."""
import collections
import glob
import sys

import yaml

PERMISSIVE = ["string", "number", "boolean", "object", "array", "null"]


def load(path):
    with open(path) as f:
        return yaml.safe_load(f)


def dup_keys(path):
    """Return duplicate keys inside output_schema.properties, if any."""
    text = open(path).read()
    # crude: track `key:` occurrences at 4-space indent within properties
    import re
    props = collections.Counter()
    in_props = False
    for line in text.splitlines():
        if re.match(r"^output_schema:", line):
            in_props = True
        elif in_props and re.match(r"^\S", line):
            in_props = False
        if in_props:
            m = re.match(r"^    ([a-zA-Z_][a-zA-Z0-9_]*):", line)
            if m:
                key = m.group(1)
                props[key] += 1
    return {k: c for k, c in props.items() if c > 1}


def main() -> int:
    bad = 0
    for path in sorted(glob.glob("telegraph-miners/*.yaml")):
        m = load(path)
        schema = m.get("output_schema") or {}
        props = schema.get("properties") or {}
        dups = dup_keys(path)
        missing = set()
        for intent, lane in (m.get("intent_mapping") or {}).items():
            for field in (lane.get("output") or {}):
                if field not in props:
                    missing.add(field)
        if missing or dups:
            print(f"[{path}]")
            if dups:
                print("  DUPLICATE schema keys:", dups)
            for f in sorted(missing):
                props[f] = {"type": PERMISSIVE, "description": f"Emitted by {path} routes."}
                print("  + added schema field:", f)
            schema["properties"] = props
            m["output_schema"] = schema
            yaml.safe_dump(m, open(path, "w"), sort_keys=False, default_flow_style=False, allow_unicode=True)
            bad += 1
    print("files fixed:", bad)
    return 0


if __name__ == "__main__":
    sys.exit(main())
