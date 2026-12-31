/**
 * Shared shapes for the Overview route check. Kept free of server imports so
 * the browser console and the API route use the same contract.
 */

export interface RouteMiner {
  name: string;
  slug: string;
  score: number | null;
  rank: number | null;
  epoch: number | null;
}

export interface RouteMatch {
  intent: string;
  label: string;
  how: "job" | "catalog";
  description: string | null;
  minerCount: number;
}

export interface RouteLookupResult {
  query: string;
  intentsAvailable: boolean;
  minersAvailable: boolean;
  price: string | null;
  match: RouteMatch | null;
  topMiner: RouteMiner | null;
  otherMiners: RouteMiner[];
  generatedAt: string;
}
