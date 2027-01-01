import type { Metadata } from "next";

import { DeskHome } from "@/components/desk/desk-home";
import { DESK_TYPE_ORDER, describeDeskWorkflow } from "@/lib/desk/workflows";

export const metadata: Metadata = {
  title: "The Desk",
  description:
    "Commission specialist work in one place: investigation files, settlement files and ACP purchases — run on credit behind your approval, or pay from your own wallet on Base.",
};

export const dynamic = "force-dynamic";

/**
 * The Desk — the merged section for the old Investigations hub and Buyer Desk.
 *
 * The four specialist workflows each run two ways over the same engine: on
 * NIGHTSHIFT credit (free pre-flight, paid runs parked at the approval gate)
 * or on the buyer's own wallet (ACP escrow on Base). Settlement files are the
 * third job family on the same bench. The page is the single entry point; the
 * deep flows keep their own routes (/desk/new, /desk/[id], /assurance,
 * /assurance/[id], /buyer) and are linked from here.
 */
export default function DeskPage() {
  const workflows = DESK_TYPE_ORDER.map((type) => describeDeskWorkflow(type));
  return <DeskHome workflows={workflows} />;
}
