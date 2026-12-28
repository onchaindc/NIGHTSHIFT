import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FLEET_REGISTRY } from "@/lib/fleet-registry";

/**
 * The fleet registry is the one source of truth for the status cross-check —
 * so it must cover exactly what is deployed: every specialist route directory
 * under /api/miner, and every specialist slug the MCP server accepts. A new
 * specialist added without a registry entry (probe question, label, intent)
 * fails here instead of silently going dark on /status.
 *
 * The pack facade directories are registered specialists now (wide-pack et al.
 * carry their own intent catalogue and are probed on /status), so they are NOT
 * excluded from the dir list — the registry must cover them like any other.
 */

const MINER_DIR = join(process.cwd(), "src", "app", "api", "miner");
const ROUTE_DIRS = readdirSync(MINER_DIR, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .sort();

const SERVER_TS = readFileSync(join(process.cwd(), "src", "lib", "mcp", "server.ts"), "utf8");
const slugBlock = /const SPECIALIST_SLUGS: Record<string, string> = \{([\s\S]*?)\};/.exec(SERVER_TS)?.[1] ?? "";
const MCP_SLUGS = [...slugBlock.matchAll(/^\s*"?([A-Za-z0-9-]+)"?:/gm)].map((m) => m[1]).sort();

describe("fleet registry completeness", () => {
  it("has an entry for every /api/miner specialist route directory", () => {
    expect(FLEET_REGISTRY.map((e) => e.dir).sort()).toEqual(ROUTE_DIRS);
  });

  it("covers exactly the slugs nightshift_ask_specialist accepts", () => {
    expect(FLEET_REGISTRY.map((e) => e.slug).sort()).toEqual(MCP_SLUGS);
  });

  it("gives every entry a probe with at least one question param", () => {
    for (const entry of FLEET_REGISTRY) {
      expect(Object.keys(entry.probe).length, `${entry.slug} probe`).toBeGreaterThan(0);
      expect(entry.label).not.toBe("");
      expect(entry.intent).not.toBe("");
    }
  });
});
