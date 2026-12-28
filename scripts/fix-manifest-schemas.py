#!/usr/bin/env python3
"""Manifest fixer: make every telegraph-miners/*.yaml output_schema conform
EXACTLY to the route's live production response.

For each manifest: fetch the live envelope, then
  1. add any response field missing from output_schema.properties
     (type = observed type + null union; available/verified stay plain booleans);
  2. append any observed verdict value to the verdict enum (scoped to the
     output_schema block);
  3. set required to the always-present booleans (available/verified) so an
     honest refusal can never violate the schema.
Surgical, regex-scoped edits — everything else in the file is preserved.
"""
import glob
import json
import os
import re
import sys
import urllib.parse
import urllib.request

import yaml

BASE = "https://nightshift-telegraph.vercel.app"
ROOT = "/home/z/my-project/scripts/rewrite-work/NIGHTSHIFT"

JTYPE = {bool: "boolean", int: "number", float: "number", str: "string", dict: "object", list: "array"}


def prop_block(name: str, observed) -> str:
    if name in ("available", "verified") and isinstance(observed, bool):
        type_lines = '      type:\n        - "boolean"\n'
    elif observed is None:
        # Type unobservable from this probe: declare the permissive union so
        # the schema can never falsely reject the field's real shape.
        type_lines = ('      type:\n        - "string"\n        - "number"\n'
                      '        - "boolean"\n        - "object"\n        - "array"\n        - "null"\n')
    else:
        t = JTYPE[type(observed)]
        type_lines = f'      type:\n        - "{t}"\n        - "null"\n'
    return f"    {name}:\n{type_lines}"


def main() -> int:
    import importlib.util
    spec = importlib.util.spec_from_file_location("confcheck", os.path.join(ROOT, "scripts", "check-manifest-conformance.py"))
    confcheck = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(confcheck)
    PROBES = confcheck.PROBES

    patched = 0
    for path in sorted(glob.glob(os.path.join(ROOT, "telegraph-miners", "*.yaml"))):
        m = yaml.safe_load(open(path))
        slug = m.get("slug")
        ep = m["endpoints"][0]
        q = PROBES.get(slug, "What is the current status? Answer from your specialist domain.")
        url = f"{BASE}{ep['path']}?{urllib.parse.urlencode({'query': q})}"
        try:
            with urllib.request.urlopen(url, timeout=60) as r:
                body = json.load(r)
        except Exception as e:
            print(f"[{slug}] FETCH-FAIL {e} — left unchanged")
            continue
        if not isinstance(body, dict):
            print(f"[{slug}] non-object response — left unchanged")
            continue
        props = (m.get("output_schema") or {}).get("properties", {})
        missing = [k for k in body if k not in props]
        verdict = body.get("verdict")
        enum_list = props.get("verdict", {}).get("enum")
        enum_gap = isinstance(enum_list, list) and verdict is not None and verdict not in enum_list
        if not missing and not enum_gap:
            print(f"[{slug}] already conformant")
            continue

        text = open(path).read()
        schema_start = text.index("output_schema:")
        schema_end = text.index("\nintent_mapping:", schema_start)
        schema_text = text[schema_start:schema_end]

        if enum_gap:
            schema_text = re.sub(
                r'(        - "[^"]*")(\n)(        - "' + re.escape(str(enum_list[-1])) + r'")?',
                lambda mm: mm.group(0) + (f'\n        - "{verdict}"' if not mm.group(3) else ""),
                schema_text, count=1)
            # Fallback: append after the last enum line if the regex missed.
            if f'- "{verdict}"' not in schema_text:
                lines = schema_text.rstrip("\n").split("\n")
                idx = max(i for i, l in enumerate(lines) if l.strip().startswith('- "'))
                lines.insert(idx + 1, f'        - "{verdict}"')
                schema_text = "\n".join(lines) + "\n"

        blocks = "".join(prop_block(k, body[k]) for k in missing)
        new_schema = schema_text.rstrip("\n") + "\n" + blocks if blocks else schema_text

        # required: only the always-present booleans.
        req_keys = [k for k in ("available", "verified") if k in body]
        new_req = "  required:\n" + "".join(f'    - "{k}"\n' for k in req_keys)
        new_schema = re.sub(r'  required:\n(?:    - "[^"]*"\n)+', new_req, new_schema, count=1)

        text = text[:schema_start] + new_schema.rstrip("\n") + "\n" + text[schema_end:]
        open(path, "w").write(text)
        patched += 1
        print(f"[{slug}] patched: +{missing} enum+={verdict if enum_gap else '-'} required={req_keys}")
    print("manifests patched:", patched)
    return 0


if __name__ == "__main__":
    sys.exit(main())
