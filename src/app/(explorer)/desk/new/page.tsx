import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";

import { DeskForm } from "@/components/desk/desk-form";
import { deskWorkflow, describeDeskWorkflow } from "@/lib/desk/workflows";

/** Map an Overview playbook key to a Deal Desk workflow type. */
const PLAN_TO_TYPE: Record<string, string> = {
  vendor: "counterparty_due_diligence",
  package: "asset_intelligence",
  number: "asset_intelligence",
};

export const dynamic = "force-dynamic";

export async function generateMetadata({ searchParams }: { searchParams: Promise<{ type?: string; plan?: string }> }): Promise<Metadata> {
  const { type, plan } = await searchParams;
  const resolved = type ?? (plan ? PLAN_TO_TYPE[plan] : undefined);
  const workflow = resolved ? deskWorkflow(resolved) : undefined;
  return {
    title: workflow ? `New ${workflow.name} file` : "New investigation file",
    description: workflow ? workflow.scope : "Open a specialised Deal Desk investigation file.",
  };
}

export default async function NewDeskInvestigationPage({ searchParams }: { searchParams: Promise<{ type?: string; plan?: string }> }) {
  const { type, plan } = await searchParams;
  const resolved = type ?? (plan ? PLAN_TO_TYPE[plan] : undefined);
  if (!resolved || !deskWorkflow(resolved)) {
    redirect("/desk");
  }
  return <DeskForm workflow={describeDeskWorkflow(resolved as Parameters<typeof describeDeskWorkflow>[0])} />;
}
