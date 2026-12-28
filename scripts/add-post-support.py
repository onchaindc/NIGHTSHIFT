#!/usr/bin/env python3
"""Add POST support to every miner route: rewrite the single-line
`export const GET = minerRoute(CONFIG, handle);` export into a shared const
plus GET and POST exports (POST flattens any JSON body into query params via
minerx postToGet, so the network can ask with any request body shape)."""
import glob
import re
import sys

PAT = re.compile(r"^export const GET = minerRoute\((.*?\));\s*$", re.M | re.S)

files = sorted(glob.glob("src/app/api/miner/*/route.ts"))
patched = skipped = 0
for path in files:
    src = open(path).read()
    m = PAT.search(src)
    if not m:
        print(f"SKIP (no pattern): {path}")
        skipped += 1
        continue
    if "postToGet" in src:
        print(f"SKIP (already): {path}")
        skipped += 1
        continue
    cfg = m.group(1)
    repl = (
        f"const route = minerRoute({cfg});\n"
        f"/** The network may ask with any request body shape: POST is the same\n"
        f" *  receipted GET with the body flattened into query params. */\n"
        f"export const GET = route;\n"
        f"export const POST = postToGet(route);"
    )
    src = src[: m.start()] + repl + src[m.end():]
    # Ensure the postToGet import next to the minerRoute import.
    if re.search(r'import \{ minerRoute \} from "@/lib/miner-activity";', src):
        if 'postToGet' not in src.split('minerRoute')[0]:
            src = src.replace(
                'import { minerRoute } from "@/lib/miner-activity";',
                'import { postToGet } from "@/lib/minerx";\nimport { minerRoute } from "@/lib/miner-activity";',
                1,
            )
    elif re.search(r'import \{ (minerRoute, [^}]+) \} from "@/lib/miner-activity";', src):
        # multi-import from miner-activity: add a separate minerx import after it
        src = re.sub(
            r'(import \{[^}]*minerRoute[^}]*\} from "@/lib/miner-activity";)',
            r'\1\nimport { postToGet } from "@/lib/minerx";',
            src, count=1)
    open(path, "w").write(src)
    patched += 1
print(f"patched={patched} skipped={skipped}")
sys.exit(0)
