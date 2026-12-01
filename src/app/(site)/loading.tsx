/**
 * Route-level loading shell for the (site) group — same contract as the
 * Explorer's: paint the chrome instantly while the force-dynamic page waits
 * on its live reads. Nothing is cached away; the page simply stops LOOKING
 * blocked.
 */
export default function SiteLoading() {
  return (
    <div className="mx-auto max-w-6xl px-4 py-12 sm:px-6" role="status" aria-live="polite">
      <div aria-hidden className="h-2.5 w-36 rounded bg-panel-2 motion-safe:animate-pulse" />
      <div aria-hidden className="mt-4 h-10 w-72 max-w-[70vw] rounded bg-panel-2 motion-safe:animate-pulse" />
      <div aria-hidden className="mt-4 h-4 w-full max-w-[58ch] rounded bg-panel-2/70 motion-safe:animate-pulse" />
      <div aria-hidden className="mt-8 rounded-2xl border border-edge bg-panel p-6">
        <div className="h-3 w-40 rounded bg-panel-2 motion-safe:animate-pulse" />
        <div className="mt-3 h-3 w-full rounded bg-panel-3 motion-safe:animate-pulse" />
        <div className="mt-2 h-3 w-2/3 rounded bg-panel-3 motion-safe:animate-pulse" />
      </div>
      <p className="x-label mt-6">Reading live sources…</p>
    </div>
  );
}
