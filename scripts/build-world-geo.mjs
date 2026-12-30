// SPDX-License-Identifier: Apache-2.0
// Generates src/lib/cascade/world-land.ts: every country's coastline as SVG
// paths through the CASCADE MAP PROJECTION — the exact same affine grid the
// Australia map already uses (cascade-ui.ts project()), so the two layers
// register perfectly: x = (lng - 112) * 23.81, y = (-lat - 10.5) * 24.
//
// Source: https://github.com/johan/world.geo.json (countries.geo.json, 180
// countries, WGS84 lon/lat). Rings are simplified with Douglas–Peucker in
// degrees, then projected. Antarctica is dropped (it sits outside the map's
// world box and carries no dependency the engine can name). Regenerate with:
//   node scripts/build-world-geo.mjs
//
// The map no longer ends at the coastline of one country: a run anchored in
// Singapore draws continents, not an empty graticule.

const SOURCE_URL = "https://raw.githubusercontent.com/johan/world.geo.json/master/countries.geo.json";
const OUT = new URL("../src/lib/cascade/world-land.ts", import.meta.url);

const TOLERANCE = 0.2; // degrees — simplification budget per ring
const MIN_POINTS = 4; // a ring with fewer surviving points is dropped
const MAX_POINTS_PER_RING = 320;

const project = (lng, lat) => [Math.round(((lng - 112) * 23.81) * 10) / 10, Math.round(((-lat - 10.5) * 24) * 10) / 10];

/** Perpendicular distance from point p to the line a-b (in degrees). */
function segDist(p, a, b) {
  const [px, py] = p, [ax, ay] = a, [bx, by] = b;
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** Douglas–Peucker, iterative so long rings cannot blow the stack. */
function simplify(points, tol) {
  if (points.length <= MIN_POINTS) return points;
  const keep = new Array(points.length).fill(false);
  keep[0] = keep[points.length - 1] = true;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [lo, hi] = stack.pop();
    let maxD = -1, idx = -1;
    for (let i = lo + 1; i < hi; i++) {
      const d = segDist(points[i], points[lo], points[hi]);
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (maxD > tol && idx > 0) {
      keep[idx] = true;
      stack.push([lo, idx], [idx, hi]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

function ringToPath(ring) {
  const pts = simplify(ring, TOLERANCE).slice(0, MAX_POINTS_PER_RING);
  if (pts.length < MIN_POINTS) return null;
  let d = "";
  for (const [lng, lat] of pts) {
    const [x, y] = project(lng, lat);
    d += d ? `L${x},${y}` : `M${x},${y}`;
  }
  return d + " Z";
}

const res = await fetch(SOURCE_URL, { signal: AbortSignal.timeout(60_000) });
if (!res.ok) throw Error(`source read failed: HTTP ${res.status}`);
const geo = await res.json();

const out = [];
let points = 0;
for (const feature of geo.features) {
  const name = String(feature.properties?.name ?? "");
  if (/antarctica/i.test(name)) continue;
  const geom = feature.geometry;
  if (!geom) continue;
  const rings = geom.type === "Polygon" ? [geom.coordinates[0]] : geom.type === "MultiPolygon" ? geom.coordinates.map((p) => p[0]) : [];
  const parts = [];
  for (const ring of rings) {
    const path = ringToPath(ring);
    if (!path) continue;
    parts.push(path);
    points += (path.match(/L|M/g) ?? []).length;
  }
  if (parts.length) out.push({ name, path: parts.join(" ") });
}

const body = `/**
 * GENERATED FILE — do not hand-edit.
 * Source: johan/world.geo.json countries.geo.json (180 countries, WGS84),
 * Douglas-Peucker simplified (scripts/build-world-geo.mjs, tol ${TOLERANCE}\u00B0),
 * projected with the cascade map projection (cascade-ui.ts project()).
 * ${out.length} countries, ~${points} points. Antarctica excluded (outside the
 * world box). Regenerate: node scripts/build-world-geo.mjs
 *
 * The world landmass the Cascade map draws beneath the Australia layer, so
 * a run anchored beyond Australia shows real geography, not an empty grid.
 */

export interface WorldLand {
  name: string;
  path: string;
}

export const WORLD_LAND: WorldLand[] = [
${out.map((c) => `  { name: ${JSON.stringify(c.name)}, path: ${JSON.stringify(c.path)} },`).join("\n")}
];
`;

const fs = await import("node:fs");
fs.writeFileSync(OUT, body);
console.log(`world-land.ts written: ${out.length} countries, ~${points} points, ${(body.length / 1024).toFixed(0)} KB`);
