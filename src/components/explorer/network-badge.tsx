export function NetworkBadge({ live }: { live: boolean }) {
  const ok = live;
  return (
    <span className={`x-tag ${ok ? "x-tag-teal" : "x-tag-risk"}`}>
      <span aria-hidden className={`x-dot ${ok ? "bg-teal" : "bg-risk"}`} />
      {ok ? "Network registries live" : "Node unreachable now"}
    </span>
  );
}
