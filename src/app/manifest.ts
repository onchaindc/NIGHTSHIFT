/**
 * The web app manifest — the home-screen identity for Android/Chrome
 * installs. NIGHTSHIFT is a mobile-first operational tool; without this the
 * browser gives the install a screenshot for an icon and the URL as a name.
 *
 * Colors are the app's own paper/night tokens (globals.css): the standalone
 * window opens night-dark so the first paint never flashes white, and the
 * theme_color matches the fixed chrome the app already draws. The maskable
 * icons keep the moon inside the inner-80% safe zone so every launcher mask
 * (circle, squircle, rounded square) crops it without losing the shape.
 */
import type { MetadataRoute } from "next";

import { SITE_DESCRIPTION } from "@/lib/site";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "NIGHTSHIFT — see who answers, know what it costs",
    short_name: "NIGHTSHIFT",
    description: SITE_DESCRIPTION,
    id: "/",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#14120f",
    theme_color: "#14120f",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icons/icon-maskable-192.png", sizes: "192x192", type: "image/png", purpose: "maskable" },
      { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
