import { MIND_STATUS_LABEL, type MindStatus } from "@/lib/minds/registry";

/** Shared status treatment for the catalogue and profiles. Squared tags, not capsules. */
export const MIND_STATUS_TONE: Record<MindStatus, string> = {
  available: "x-tag x-tag-teal",
  in_development: "x-tag x-tag-amber",
  planned: "x-tag x-tag-muted",
};

const DOT: Record<MindStatus, string> = {
  available: "bg-teal",
  in_development: "bg-amber",
  planned: "bg-ink-faint/50",
};

export function MindStatusChip({ status }: { status: MindStatus }) {
  return (
    <span className={`${MIND_STATUS_TONE[status]} normal-case tracking-normal`}>
      <span aria-hidden className={`x-dot ${DOT[status]}`} />
      {MIND_STATUS_LABEL[status]}
    </span>
  );
}

/** Report dimension statuses (run consoles): what became of each committed answer. */
export const REPORT_STATUS_DOT: Record<string, string> = {
  verified: "bg-teal",
  recorded: "bg-amber",
  unverified: "bg-risk",
  routable_unverified: "bg-ink-faint/40",
  gap: "bg-ink-faint/40",
};

export const REPORT_STATUS_WORD: Record<string, string> = {
  verified: "Verified",
  recorded: "Recorded",
  unverified: "Unverified",
  routable_unverified: "Routable, unverified",
  gap: "Unsupported",
};

/** Probe statuses (catalogue and profile pages): what the unpaid matrix probe found. */
export const PROBE_STATUS_DOT: Record<string, string> = {
  verified: "bg-teal",
  partial: "bg-amber",
  gap: "bg-ink-faint/40",
};

export const PROBE_STATUS_WORD: Record<string, string> = {
  verified: "Route verified",
  partial: "Partial",
  gap: "Unsupported",
};
