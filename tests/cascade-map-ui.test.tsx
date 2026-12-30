import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { CascadeClient, type CascadeSeed } from "@/components/cascade/cascade-client";
import { CascadeMap } from "@/components/cascade/cascade-map";
import { INCIDENTS, SIM_TARGETS } from "@/lib/cascade/incidents";
import { detonate } from "@/lib/cascade/cascade-ui";
import type { DiscoveryMapNode } from "@/lib/cascade/discovery-view";
import { WORLD_LAND } from "@/lib/cascade/world-land";

const SEED: CascadeSeed = {
  incidents: INCIDENTS,
  simTargets: SIM_TARGETS.map((t) => ({ origin: t.origin, originLabel: t.originLabel })),
  generatedAt: "2026-12-26T00:00:00.000Z",
};

describe("cascade map UI", () => {
  it("renders the three timeline modes, the footprint tab and the export button", () => {
    const html = renderToStaticMarkup(<CascadeClient seed={SEED} />);
    expect(html).toContain("Now");
    expect(html).toContain("What if");
    expect(html).toContain("Replay");
    expect(html).toContain("My Footprint");
    expect(html).toContain("Download evidence brief");
    expect(html).toContain("Happening");
  });

  it("renders the Australia landmass and the default incident graph", () => {
    const html = renderToStaticMarkup(<CascadeClient seed={SEED} />);
    expect(html).toContain("<svg");
    expect(html).toContain("Woolworths Group");
    expect(html).toContain("Coles");
  });

  it("renders simulated nodes as visibly distinct from confirmed facts", () => {
    const ww = INCIDENTS.find((i) => i.id === "woolworths-2026")!;
    const sim = detonate(undefined, ww.detonatable!, 24, "worst");
    const origin = ww.nodes.find((n) => n.id === ww.detonatable!.origin)!;
    const html = renderToStaticMarkup(
      <CascadeMap
        nodes={ww.nodes}
        edges={ww.edges}
        sim={sim}
        selectedNodeId={null}
        onSelectNode={() => {}}
        highlightNodeIds={[]}
        originId={origin.id}
        originActive
      />,
    );
    expect(html).toContain("Simulated");
    expect(sim.disclaimer).toContain("SIMULATION");
  });

  it("never renders simulated nodes as confirmed", () => {
    const ww = INCIDENTS.find((i) => i.id === "woolworths-2026")!;
    const sim = detonate(undefined, ww.detonatable!, 24, "baseline");
    for (const n of sim.nodes) expect(n.status).toBe("modelled");
  });

  it("draws the world beyond Australia — real coastlines and named world places, not an empty grid", () => {
    const ww = INCIDENTS.find((i) => i.id === "woolworths-2026")!;
    const anchor: DiscoveryMapNode = {
      id: "seed", x: -195, y: -284, depth: 0, label: "You", question: null,
      minerSlug: null, minerId: null, intent: null, status: "confirmed",
      source: null, date: null, rail: "free", costUsd: null,
    };
    const html = renderToStaticMarkup(
      <CascadeMap
        nodes={ww.nodes}
        edges={ww.edges}
        selectedNodeId={null}
        onSelectNode={() => {}}
        highlightNodeIds={[]}
        originId={ww.nodes[0].id}
        originActive
        sim={null}
        discoveryNodes={[anchor]}
        discoveryAnchorPlace="Singapore"
      />,
    );
    // The world landmass layer: real coastlines for every country.
    expect(html).toContain('data-testid="world-land"');
    const indonesia = WORLD_LAND.find((c) => c.name === "Indonesia")!;
    expect(indonesia.path.length).toBeGreaterThan(40);
    expect(html).toContain(indonesia.path.slice(0, 60));
    // The named world places, at their true projected positions.
    expect(html).toContain("Singapore");
    expect(html).toContain("Helsinki");
  });

  it("labels a run anchored beyond Australia with the real place, never a bare dot or an unstated pin", () => {
    const ww = INCIDENTS.find((i) => i.id === "woolworths-2026")!;
    const anchor: DiscoveryMapNode = {
      id: "seed", x: -195, y: -284, depth: 0, label: "You", question: null,
      minerSlug: null, minerId: null, intent: null, status: "confirmed",
      source: null, date: null, rail: "free", costUsd: null,
    };
    const html = renderToStaticMarkup(
      <CascadeMap
        nodes={ww.nodes}
        edges={ww.edges}
        selectedNodeId={null}
        onSelectNode={() => {}}
        highlightNodeIds={[]}
        originId={ww.nodes[0].id}
        originActive
        sim={null}
        discoveryNodes={[anchor]}
        discoveryAnchorPlace="Singapore"
      />,
    );
    expect(html).toContain("Singapore · outside Australia");
    expect(html).not.toContain("Location not stated");
  });
});
