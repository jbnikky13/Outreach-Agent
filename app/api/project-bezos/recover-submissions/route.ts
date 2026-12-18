import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { buildSignedWorkerResultRequest, interpretWorkerOutcome } from "../../../../lib/server/submission-dispatch";
import { checkpointForWorkerOutcome, saveWorkflowCheckpoint } from "../../../../lib/server/project-bezos-workflow";

export const runtime = "nodejs";
export const maxDuration = 60;

const STALE_AFTER_MS = 3 * 60 * 1000;

export async function GET(request: Request) {
  const cronSecret = process.env.CRON_SECRET?.trim();
  if (!cronSecret || request.headers.get("authorization") !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const url = process.env.SUPABASE_URL?.trim();
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  const workerUrl = process.env.PROJECT_BEZOS_WORKER_URL?.trim();
  const workerSecret = process.env.PROJECT_BEZOS_WORKER_SECRET?.trim();
  if (!url || !key || !workerUrl || !workerSecret) {
    return NextResponse.json({ error: "Submission recovery is not configured." }, { status: 503 });
  }

  const supabase = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const cutoff = new Date(Date.now() - STALE_AFTER_MS).toISOString();
  const { data: stale, error } = await supabase.from("company_form_submissions")
    .select("id,workspace_id,company_research_id,approved_by,attempt_count,worker_job_id,draft_sha256,status")
    .eq("status", "queued").lt("updated_at", cutoff).order("updated_at", { ascending: true }).limit(30);
  if (error) return NextResponse.json({ error: "Could not read queued submissions." }, { status: 500 });

  const recovered: Array<{ submissionId: string; result: string }> = [];
  for (const submission of stale ?? []) {
    let workerState: any;
    try {
      const signed = buildSignedWorkerResultRequest({
        workerUrl, workerSecret, submissionId: submission.id, timestamp: String(Date.now())
      });
      const response = await fetch(signed.url, {
        method: "POST", headers: signed.headers, body: signed.body,
        signal: AbortSignal.timeout(10_000)
      });
      workerState = await response.json().catch(() => null);
      if (!response.ok && response.status !== 404) {
        recovered.push({ submissionId: submission.id, result: "lookup_failed" });
        continue;
      }
    } catch {
      recovered.push({ submissionId: submission.id, result: "lookup_unavailable" });
      continue;
    }

    let outcome;
    if (workerState?.state === "finished" && workerState.result) {
      outcome = interpretWorkerOutcome(200, workerState.result);
    } else if (workerState?.state === "indeterminate") {
      // The worker claimed the job but did not persist a result before its process stopped.
      // Never dispatch it again: the external form may already have received the POST.
      outcome = {
        status: "attempted" as const,
        errorCode: "WORKER_RESTART_OUTCOME_UNKNOWN",
        message: "The browser worker stopped after claiming this submission and no durable result was recorded. Check the company website before taking any further action."
      };
    } else if (workerState?.state === "not_found" || workerState === null) {
      outcome = {
        status: "manual_required" as const,
        errorCode: "WORKER_JOB_NOT_CLAIMED",
        message: "The browser worker has no durable claim for this queued job. No automatic retry will occur; review the form and approve a fresh attempt only if it is safe."
      };
    } else {
      recovered.push({ submissionId: submission.id, result: "not_ready" });
      continue;
    }

    const completedAt = new Date().toISOString();
    const evidence = outcome.status === "submitted" && outcome.evidence && Object.keys(outcome.evidence).length ? outcome.evidence : null;
    const storedStatus = outcome.status === "submitted" && evidence ? "submitted" : outcome.status === "submitted" ? "attempted" : outcome.status;
    const { data: changed, error: updateError } = await supabase.from("company_form_submissions").update({
      status: storedStatus,
      submitted_at: storedStatus === "submitted" ? completedAt : null,
      confirmation_evidence: evidence,
      last_error_code: storedStatus === "submitted" ? null : (outcome.errorCode || "WORKER_UNCONFIRMED"),
      last_error_message: storedStatus === "submitted" ? null : (outcome.message || "No verified confirmation was returned.")
    }).eq("id", submission.id).eq("workspace_id", submission.workspace_id).eq("status", "queued")
      .select("id").maybeSingle();
    if (updateError || !changed) {
      recovered.push({ submissionId: submission.id, result: "concurrent_update_or_failed" });
      continue;
    }

    await supabase.from("company_form_submission_attempts").update({
      status: storedStatus, finished_at: completedAt, confirmation_evidence: evidence,
      error_code: storedStatus === "submitted" ? null : (outcome.errorCode || "WORKER_UNCONFIRMED"),
      error_message: storedStatus === "submitted" ? null : (outcome.message || "No verified confirmation was returned.")
    }).eq("submission_id", submission.id).eq("attempt_no", submission.attempt_count).eq("workspace_id", submission.workspace_id);

    const checkpoint = checkpointForWorkerOutcome(outcome);
    try {
      await saveWorkflowCheckpoint(supabase, {
        workspaceId: submission.workspace_id, submissionId: submission.id,
        companyResearchId: submission.company_research_id,
        idempotencyKey: "form-submission:" + submission.id,
        createdBy: submission.approved_by,
        stage: checkpoint.stage, status: checkpoint.status,
        pendingReason: checkpoint.pendingReason,
        checkpoint: {
          draftSha256: submission.draft_sha256, attempt: submission.attempt_count,
          workerJobId: submission.worker_job_id, submissionStatus: storedStatus,
          recoveredAfterWorkerRestart: true, confirmationEvidenceRecorded: storedStatus === "submitted"
        }
      });
    } catch (checkpointError) {
      console.error("Project Bezos recovery checkpoint failed", checkpointError);
      await supabase.from("company_form_submissions").update({
        status: "manual_required", last_error_code: "RECOVERY_CHECKPOINT_FAILED",
        last_error_message: "Worker outcome was reconciled, but the workflow checkpoint could not be updated. Manual verification required."
      }).eq("id", submission.id).eq("workspace_id", submission.workspace_id);
    }

    await supabase.from("audit_logs").insert({
      workspace_id: submission.workspace_id, actor_id: submission.approved_by,
      event_type: "project_bezos.submission_recovered",
      entity_type: "company_form_submission", entity_id: submission.id,
      metadata: { attempt_no: submission.attempt_count, status: storedStatus, error_code: outcome.errorCode ?? null }
    });
    recovered.push({ submissionId: submission.id, result: storedStatus });
  }

  return NextResponse.json({ ok: true, recovered });
}
