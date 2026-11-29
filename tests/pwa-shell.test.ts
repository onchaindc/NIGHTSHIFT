/**
 * The app shell's modern-device contract: install identity (web manifest +
 * PNG icon set incl. maskable), the iOS meta tags, the keyboard-aware
 * viewport, and the skip link. These are the surfaces that decide whether
 * NIGHTSHIFT feels like a real installed tool on a phone or a bookmark with
 * a screenshot for an icon.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { describe, expect, it } from "vitest";

import manifestRoute from "@/app/manifest";

const manifest = manifestRoute();

describe("the web app manifest — home-screen install identity", () => {
  it("installs standalone on the app's own night chrome", () => {
    expect(manifest.name).toBe("NIGHTSHIFT — see who answers, know what it costs");
    expect(manifest.short_name).toBe("NIGHTSHIFT");
    expect(manifest.display).toBe("standalone");
    expect(manifest.background_color).toBe("#14120f");
    expect(manifest.theme_color).toBe("#14120f");
    expect(manifest.start_url).toBe("/");
    expect(manifest.scope).toBe("/");
  });

  it("ships a real PNG icon set, maskable included — every referenced file exists", () => {
    const icons = manifest.icons as Array<{ src: string; sizes: string; purpose?: string }>;
    expect(icons.length).toBe(4);
    expect(icons.filter((i) => i.purpose === "maskable").length).toBe(2);
    for (const icon of icons) {
      const path = `public${icon.src}`;
      expect(existsSync(path), `${path} must exist`).toBe(true);
      expect(statSync(path).size, `${path} must be a real raster, not a stub`).toBeGreaterThan(500);
      expect(icon.sizes).toMatch(/^\d+x\d+$/);
    }
  });
});

describe("the iOS home-screen contract", () => {
  const layout = readFileSync("src/app/layout.tsx", "utf8");
  it("declares appleWebApp so Add to Home Screen opens standalone", () => {
    expect(layout).toContain("appleWebApp");
    expect(layout).toContain("black-translucent");
  });
  it("keeps an opaque apple-touch icon at the route convention", () => {
    expect(existsSync("src/app/apple-icon.png")).toBe(true);
    expect(statSync("src/app/apple-icon.png").size).toBeGreaterThan(500);
  });
});

describe("the keyboard-aware viewport and the skip link", () => {
  it("resizes for the on-screen keyboard instead of being covered by it", () => {
    const layout = readFileSync("src/app/layout.tsx", "utf8");
    expect(layout).toContain('interactiveWidget: "resizes-content"');
  });

  it("offers a skip to #main, and main exists to receive it", () => {
    const layout = readFileSync("src/app/layout.tsx", "utf8");
    expect(layout).toContain('href="#main"');
    const explorer = readFileSync("src/app/(explorer)/layout.tsx", "utf8");
    expect(explorer).toContain('id="main"');
    expect(explorer).toContain("tabIndex={-1}");
  });
});
