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

export async function generateMetadata({ searchParams }: { searchParams: Promise<{ type?: string; plan?: string; task?: string }> }): Promise<Metadata> {
  const { type, plan } = await searchParams;
  const resolved = type ?? (plan ? PLAN_TO_TYPE[plan] : undefined);
  const workflow = resolved ? deskWorkflow(resolved) : undefined;
  return {
    title: workflow ? `New ${workflow.name} file` : "New investigation file",
    description: workflow ? workflow.scope : "Open a specialised Deal Desk investigation file.",
  };
}

export default async function NewDeskInvestigationPage({ searchParams }: { searchParams: Promise<{ type?: string; plan?: string; task?: string }> }) {
  const { type, plan, task } = await searchParams;
  const resolved = type ?? (plan ? PLAN_TO_TYPE[plan] : undefined);
  if (!resolved || !deskWorkflow(resolved)) {
    redirect("/desk");
  }
  // The Overview's Run plan carries the task; the form prefills its first
  // required free-text answer from it and shows it as context.
  const initialTask = typeof task === "string" && task.trim() ? task.trim().slice(0, 300) : undefined;
  return <DeskForm workflow={describeDeskWorkflow(resolved as Parameters<typeof describeDeskWorkflow>[0])} initialTask={initialTask} />;
}
