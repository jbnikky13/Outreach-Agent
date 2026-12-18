import type { WorkerOutcome } from "./submission-dispatch";

export type WorkflowStatus = "running" | "waiting_for_human" | "queued" | "completed" | "rejected" | "cancelled" | "failed";
export type WorkflowStage = "company_discovery" | "company_verification" | "form_inspection" | "draft_preparation" | "awaiting_human_review" | "approved" | "browser_fill" | "awaiting_human_intervention" | "submission_confirmation" | "completed" | "rejected" | "cancelled" | "failed";

export function checkpointForWorkerOutcome(outcome: WorkerOutcome): {
  stage: WorkflowStage; status: WorkflowStatus; pendingReason: string | null;
} {
  if (outcome.status === "submitted" && outcome.evidence && Object.keys(outcome.evidence).length) {
    return { stage: "completed", status: "completed", pendingReason: null };
  }
  if (outcome.status === "submitted") {
    return { stage: "submission_confirmation", status: "waiting_for_human", pendingReason: "The browser reported a submission but supplied no verifiable confirmation evidence. Check the company website before marking it complete." };
  }
  if (outcome.status === "captcha_required") {
    return { stage: "awaiting_human_intervention", status: "waiting_for_human", pendingReason: "Complete the CAPTCHA in the secure Live View, then use the Telegram Resume action. The bot will continue the same approved submission." };
  }
  if (outcome.status === "manual_required") {
    return { stage: "awaiting_human_intervention", status: "waiting_for_human", pendingReason: outcome.message || outcome.errorCode || "The website requires a manual step." };
  }
  if (outcome.status === "attempted") {
    return { stage: "submission_confirmation", status: "waiting_for_human", pendingReason: "The submission result is unclear. Verify the company website before deciding whether any further action is safe." };
  }
  return { stage: "failed", status: "failed", pendingReason: null };
}

export async function saveWorkflowCheckpoint(client: any, input: {
  workspaceId: string; submissionId: string; companyResearchId: string | null;
  idempotencyKey: string; createdBy: string; stage: WorkflowStage; status: WorkflowStatus;
  checkpoint: Record<string, unknown>; pendingReason?: string | null;
  decision?: Record<string, unknown> | null; decisionBy?: string | null;
}) {
  const { data: existing, error: readError } = await client.from("project_bezos_workflow_runs")
    .select("id,version,status").eq("workspace_id", input.workspaceId)
    .eq("idempotency_key", input.idempotencyKey).maybeSingle();
  if (readError) throw readError;
  if (!existing) {
    const { data, error } = await client.from("project_bezos_workflow_runs").insert({
      workspace_id: input.workspaceId, submission_id: input.submissionId,
      company_research_id: input.companyResearchId, idempotency_key: input.idempotencyKey,
      created_by: input.createdBy, stage: input.stage, status: input.status,
      checkpoint: input.checkpoint, pending_reason: input.pendingReason ?? null,
      decision: input.decision ?? null, decision_by: input.decisionBy ?? null,
      decision_at: input.decisionBy ? new Date().toISOString() : null
    }).select("id,version,status").single();
    if (error) throw error;
    return data;
  }
  if (["completed", "rejected", "cancelled", "failed"].includes(existing.status)) return existing;
  const { data, error } = await client.from("project_bezos_workflow_runs").update({
    stage: input.stage, status: input.status, checkpoint: input.checkpoint,
    pending_reason: input.pendingReason ?? null, decision: input.decision ?? null,
    decision_by: input.decisionBy ?? null, decision_at: input.decisionBy ? new Date().toISOString() : null,
    version: existing.version + 1
  }).eq("id", existing.id).eq("version", existing.version).select("id,version,status").maybeSingle();
  if (error) throw error;
  if (!data) throw new Error("Workflow checkpoint changed concurrently; reload before continuing.");
  return data;
}
