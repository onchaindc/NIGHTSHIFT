/** Instant skeleton while the miner catalog page waits on the server read. */
export default function MinersLoading() {
  return (
    <div className="mx-auto max-w-6xl px-4 py-12 sm:px-6" role="status" aria-live="polite">
      <div aria-hidden className="h-2.5 w-36 rounded bg-panel-2 motion-safe:animate-pulse" />
      <div aria-hidden className="mt-4 h-10 w-72 max-w-[75vw] rounded bg-panel-2 motion-safe:animate-pulse" />
      <div aria-hidden className="mt-4 h-4 w-full max-w-[58ch] rounded bg-panel-2/70 motion-safe:animate-pulse" />
      <div aria-hidden className="mt-8 grid gap-4 lg:grid-cols-2">
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <div key={i} className="rounded-lg border border-edge bg-panel p-5">
            <div className="h-3 w-28 rounded bg-panel-2 motion-safe:animate-pulse" />
            <div className="mt-3 h-3 w-full rounded bg-panel-3 motion-safe:animate-pulse" />
            <div className="mt-2 h-3 w-2/3 rounded bg-panel-3 motion-safe:animate-pulse" />
          </div>
        ))}
      </div>
      <p className="x-label mt-6">Loading the miner catalog…</p>
    </div>
  );
}
