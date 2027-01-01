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
    // One section for the old Investigations hub and Buyer Desk: the same
    // specialist work, two ways to pay (credit gate or wallet escrow), plus
    // settlement files — all under the Desk.
    href: "/desk",
    label: "Desk",
    activeFor: ["/desk", "/assurance", "/buyer", "/investigations"],
  },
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
