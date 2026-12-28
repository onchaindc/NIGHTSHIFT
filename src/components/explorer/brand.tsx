import Link from "next/link";

/**
 * The lockup: a moon-and-star mark in a deep ink tile, beside the name set in
 * the product's editorial serif. The serif separates the brand from the sans
 * navigation, and the moon tile carries the product's "after dark" idea.
 */
export function Wordmark({ hideTextBelow }: { hideTextBelow?: "sm" } = {}) {
  return (
    <Link href="/" aria-label="NIGHTSHIFT home" className="group inline-flex items-center gap-2.5">
      <span
        aria-hidden
        className="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] bg-gradient-to-b from-[#2a2e38] to-[#111318] text-[#f5f3ee] shadow-[inset_0_1px_0_rgba(255,255,255,0.16),0_1px_2px_rgba(22,24,29,0.3),0_6px_14px_-8px_rgba(22,24,29,0.55)]"
      >
        <svg
          width="17"
          height="17"
          viewBox="0 0 24 24"
          fill="currentColor"
          className="transition-transform duration-300 group-hover:-rotate-12"
        >
          <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
        </svg>
        <span className="absolute right-[6px] top-[6px] size-[3px] rounded-full bg-amber shadow-[0_0_6px_rgba(224,138,44,0.95)]" />
      </span>
      <span
        className={`font-[family-name:var(--font-display)] text-[26px] font-normal leading-none tracking-[0.005em] text-ink ${
          hideTextBelow === "sm" ? "hidden sm:inline" : ""
        }`}
      >
        Nightshift
      </span>
    </Link>
  );
}
