/**
 * One navigation contract for every chrome that renders primary destinations
 * (desktop header, mobile tab bar). Defined once so the two surfaces can
 * never drift into separate navigation systems.
 *
 * Six primary destinations:
 *   Overview · Minds · Investigations · Buyer Desk · Money · Wallet
 * (Money joined as a sixth: the deployment's own numbers — jobs run, cost,
 * price, margin — are a product surface, not a settings page.)
 *
 * `Investigations` is the umbrella for the two clearly distinct workspaces,
 * Deal Desk (/desk) and Assurance (/assurance).
 *
 * There is no secondary header cluster. The quiet Reliability / Network text
 * links were retired: Reliability lives on the Overview as the live Service
 * Assurance card beside the records (full workflow at /reliability), and the
 * Network family lives where it already worked — the Overview band (#network)
 * and the footer. A destination that only earns a faint 12px header link is a
 * destination the chrome was hiding, not helping.
 */
export type NavItem = {
  href: string;
  label: string;
  /** Extra path prefixes this item is the active tab for. */
  activeFor?: string[];
};

export const PRIMARY_NAV: NavItem[] = [
  { href: "/overview", label: "Overview" },
  { href: "/cascade", label: "Cascade", activeFor: ["/cascade"] },
  { href: "/minds", label: "Minds" },
  {
    href: "/investigations",
    label: "Investigations",
    activeFor: ["/investigations", "/desk", "/assurance"],
  },
  { href: "/buyer", label: "Buyer Desk" },
  { href: "/money", label: "Money" },
  { href: "/funds", label: "Wallet" },
];

/** The six network directories that make up the Network family. */
export const NETWORK_DIRECTORIES: NavItem[] = [
  { href: "/miners", label: "Miners" },
  { href: "/intents", label: "Intents" },
  { href: "/validators", label: "Validators" },
  { href: "/evaluators", label: "Evaluators" },
  { href: "/signals", label: "Signals" },
  { href: "/developers", label: "Developers" },
];

/** Active-tab matching shared by every nav consumer. The landing page "/" is
 *  reachable through the wordmark; Overview is its own destination. */
export function navItemActive(item: NavItem, pathname: string): boolean {
  return (item.activeFor ?? [item.href]).some((href) => (href === "/" ? pathname === "/" : pathname.startsWith(href)));
}
