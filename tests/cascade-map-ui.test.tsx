import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { CascadeClient, type CascadeSeed } from "@/components/cascade/cascade-client";
import { CascadeMap } from "@/components/cascade/cascade-map";
import { INCIDENTS, SIM_TARGETS } from "@/lib/cascade/incidents";
import { detonate } from "@/lib/cascade/cascade-ui";

const SEED: CascadeSeed = {
  incidents: INCIDENTS,
  simTargets: SIM_TARGETS.map((t) => ({ origin: t.origin, originLabel: t.originLabel })),
  generatedAt: "2026-12-26T00:00:00.000Z",
};

describe("cascade map UI", () => {
  it("renders the three operating modes, the footprint tab and the export button", () => {
    const html = renderToStaticMarkup(<CascadeClient seed={SEED} />);
    expect(html).toContain("Live");
    expect(html).toContain("Detonate");
    expect(html).toContain("Replay");
    expect(html).toContain("My Footprint");
    expect(html).toContain("Export Dated Evidence Brief");
    expect(html).toContain("Cascade &amp; Verify");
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
    expect(html).toContain("SIM p=");
    expect(sim.disclaimer).toContain("SIMULATION");
  });

  it("never renders simulated nodes as confirmed", () => {
    const ww = INCIDENTS.find((i) => i.id === "woolworths-2026")!;
    const sim = detonate(undefined, ww.detonatable!, 24, "baseline");
    for (const n of sim.nodes) expect(n.status).toBe("modelled");
  });
});
