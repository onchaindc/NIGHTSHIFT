/**
 * Rasterize the NIGHTSHIFT app icon into the set modern devices expect.
 *
 * The single SVG favicon covers desktop tabs, but three surfaces still get
 * nothing: Android/Chrome home-screen installs want PNG sizes in a web app
 * manifest (with a MASKABLE variant that survives every launcher mask — the
 * safe zone is the inner 80%), and iOS ignores SVG entirely for Add to Home
 * Screen, wanting an opaque apple-touch-icon it can round itself.
 *
 * Inputs are inline SVG strings (no font dependencies — the moon is paths):
 *   - regular:   the existing rounded-square look, transparent corners
 *   - maskable:  full-bleed night background, moon scaled into the safe zone
 *   - apple:     opaque square, moon slightly larger (iOS rounds it)
 *
 * Outputs (idempotent — safe to re-run):
 *   public/icons/icon-192.png, public/icons/icon-512.png
 *   public/icons/icon-maskable-192.png, public/icons/icon-maskable-512.png
 *   src/app/apple-icon.png  (Next route convention: /apple-icon.png + link tag)
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import sharp from "sharp";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const NIGHT = "#16181d";
const PAPER = "#f7f6f2";
const MOON = "M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z";

/** The existing favicon's look: rounded dark square, paper moon at 0.5 scale. */
const regular = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">
  <rect width="24" height="24" rx="5.5" fill="${NIGHT}" />
  <g transform="translate(6 6) scale(0.5)"><path d="${MOON}" fill="${PAPER}" /></g>
</svg>`;

/** Maskable: background bleeds to every edge (no visible corners under any
 *  mask); the moon shrinks to sit inside the inner-80% safe zone. */
const maskable = (size) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}">
  <rect width="${size}" height="${size}" fill="${NIGHT}" />
  <g transform="translate(${size / 2} ${size / 2}) scale(${size / 24 * 0.44}) translate(-12 -12)">
    <path d="${MOON}" fill="${PAPER}" />
  </g>
</svg>`;

/** Apple: iOS masks the square itself, so full-bleed background + a slightly
 *  larger moon than the favicon. */
const apple = (size) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}">
  <rect width="${size}" height="${size}" fill="${NIGHT}" />
  <g transform="translate(${size / 2} ${size / 2}) scale(${size / 24 * 0.52}) translate(-12 -12)">
    <path d="${MOON}" fill="${PAPER}" />
  </g>
</svg>`;

async function png(svg, size, out) {
  const buf = await sharp(Buffer.from(svg)).resize(size, size).png().toBuffer();
  writeFileSync(join(ROOT, out), buf);
  console.log(`${out}  ${buf.length} bytes`);
}

mkdirSync(join(ROOT, "public/icons"), { recursive: true });

await png(regular, 192, "public/icons/icon-192.png");
await png(regular, 512, "public/icons/icon-512.png");
await png(maskable(512), 192, "public/icons/icon-maskable-192.png");
await png(maskable(512), 512, "public/icons/icon-maskable-512.png");
await png(apple(180), 180, "src/app/apple-icon.png");

console.log("icon set complete");
