import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { clampDailyLimit, evaluateAutoDispatch } from "../../../../lib/server/standing-approval";
import { buildSignedWorkerRequest, interpretWorkerOutcome } from "../../../../lib/server/submission-dispatch";
import { checkpointForWorkerOutcome, saveWorkflowCheckpoint } from "../../../../lib/server/project-bezos-workflow";

export const runtime = "nodejs";
export const maxDuration = 60;

const DAY_MS = 24 * 60 * 60 * 1000;
const DISPATCHED_EVENT = "project_bezos.auto_submission_dispatched";

// Called by Vercel Cron with "Authorization: Bearer CRON_SECRET". Only workspaces with an enabled
// standing approval are processed; each draft must pass evaluateAutoDispatch before it is sent.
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
    return NextResponse.json({ error: "Automatic submission is not configured in this environment." }, { status: 503 });
  }
  const supabase = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: standings, error: standingsError } = await supabase.from("company_form_standing_approvals")
    .select("workspace_id,daily_limit,enabled_by").eq("enabled", true).limit(20);
  if (standingsError) return NextResponse.json({ error: "Could not read standing approvals." }, { status: 500 });

  const processed: { submissionId: string; result: string }[] = [];
  for (const standing of standings ?? []) {
    const limit = clampDailyLimit(standing.daily_limit);
    const since = new Date(Date.now() - DAY_MS).toISOString();
    const { count: sentLast24h } = await supabase.from("audit_logs").select("id", { count: "exact", head: true })
      .eq("workspace_id", standing.workspace_id).eq("event_type", DISPATCHED_EVENT).gte("created_at", since);
    let sent = sentLast24h ?? 0;

    const { data: pending } = await supabase.from("company_form_submissions")
      .select("id,company_research_id,form_url,form_action_url,draft_sha256,draft_snapshot,status,attempt_count")
      .eq("workspace_id", standing.workspace_id).eq("status", "pending_approval")
      .order("created_at", { ascending: true }).limit(10);

    for (const submission of pending ?? []) {
      const { data: company } = await supabase.from("company_research").select("contact_channels")
        .eq("id", submission.company_research_id).maybeSingle();
      const decision = evaluateAutoDispatch({
        enabled: true,
        dailyLimit: limit,
        sentLast24h: sent,
        draftStatus: submission.status,
        formSubmissionMode: (company?.contact_channels as any)?.submission_mode ?? "manual",
        hasPlaceholders: JSON.stringify(submission.draft_snapshot ?? {}).includes("[REVIEW")
      });
      if (!decision.allowed) {
        processed.push({ submissionId: submission.id, result: "skipped: " + decision.reason });
        if (sent >= limit) break;
        continue;
      }

      // Claim the draft first, so a concurrent run cannot send it twice.
      const attemptNo = (submission.attempt_count || 0) + 1;
      const workerJobId = submission.id + ":" + attemptNo;
      const now = new Date().toISOString();
      const { data: claimed } = await supabase.from("company_form_submissions").update({
        status: "queued", approved_by: standing.enabled_by, approved_at: now,
        attempt_count: attemptNo, last_attempt_at: now, worker_job_id: workerJobId
      }).eq("id", submission.id).eq("workspace_id", standing.workspace_id).eq("status", "pending_approval").select("id").maybeSingle();
      if (!claimed) continue;

      await supabase.from("company_form_submission_attempts").insert({
        workspace_id: standing.workspace_id, submission_id: submission.id, attempt_no: attemptNo, status: "queued", worker_job_id: workerJobId
      });

      let outcome;
      try {
        const signed = buildSignedWorkerRequest({
          workerUrl, workerSecret, timestamp: String(Date.now()),
          job: {
            submissionId: submission.id, workspaceId: standing.workspace_id, formUrl: submission.form_url,
            formActionUrl: submission.form_action_url, draftSha256: submission.draft_sha256,
            draftSnapshot: submission.draft_snapshot, issuedAt: Date.now()
          }
        });
        try {
          const response = await fetch(signed.url, { method: "POST", headers: signed.headers, body: signed.body, signal: AbortSignal.timeout(45000) });
          const payload = await response.json().catch(() => ({}));
          outcome = interpretWorkerOutcome(response.status, payload);
        } catch {
          outcome = interpretWorkerOutcome(0, null);
        }
      } catch {
        outcome = { status: "manual_required" as const, errorCode: "WORKER_URL_UNSAFE", message: "Browser worker configuration is invalid." };
      }

      const completedAt = new Date().toISOString();
      const transportUnclear = outcome.errorCode === "WORKER_RESPONSE_UNCLEAR";
      const captchaPending = outcome.status === "captcha_required";
      const evidence = outcome.status === "submitted" && outcome.evidence && Object.keys(outcome.evidence).length ? outcome.evidence : null;
      const storedStatus = transportUnclear || captchaPending ? "queued" : outcome.status === "submitted" && evidence ? "submitted" : outcome.status === "submitted" ? "attempted" : outcome.status;
      await supabase.from("company_form_submissions").update({
        status: storedStatus, submitted_at: storedStatus === "submitted" ? completedAt : null, confirmation_evidence: evidence,
        last_error_code: captchaPending ? "CAPTCHA_HANDOFF" : transportUnclear ? "WORKER_RESPONSE_PENDING" : storedStatus === "submitted" ? null : (outcome.errorCode || "WORKER_UNCONFIRMED"),
        last_error_message: captchaPending ? "CAPTCHA detected. Complete the secure Live View and resume this submission from Telegram." : transportUnclear ? "The worker response was interrupted. Durable result reconciliation is pending; do not retry." : storedStatus === "submitted" ? null : (outcome.message || "No verified confirmation was returned.")
      }).eq("id", submission.id).eq("workspace_id", standing.workspace_id);
      if (!transportUnclear && !captchaPending) {
        await supabase.from("company_form_submission_attempts").update({
          status: storedStatus, finished_at: completedAt, confirmation_evidence: evidence,
          error_code: storedStatus === "submitted" ? null : (outcome.errorCode || "WORKER_UNCONFIRMED"),
          error_message: storedStatus === "submitted" ? null : (outcome.message || "No verified confirmation was returned.")
        }).eq("submission_id", submission.id).eq("attempt_no", attemptNo).eq("workspace_id", standing.workspace_id);
      }
      if (captchaPending) {
        const checkpoint = checkpointForWorkerOutcome(outcome);
        await saveWorkflowCheckpoint(supabase, {
          workspaceId: standing.workspace_id, submissionId: submission.id,
          companyResearchId: submission.company_research_id,
          idempotencyKey: "form-submission:" + submission.id, createdBy: standing.enabled_by,
          stage: checkpoint.stage, status: checkpoint.status, pendingReason: checkpoint.pendingReason,
          checkpoint: { draftSha256: submission.draft_sha256, attempt: attemptNo, workerJobId, submissionStatus: "queued", channel: "standing_approval" }
        });
        const { data: telegramAccount } = await supabase.from("telegram_accounts")
          .select("telegram_chat_id").eq("workspace_id", standing.workspace_id)
          .eq("user_id", standing.enabled_by).maybeSingle();
        const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
        if (telegramAccount?.telegram_chat_id && botToken && outcome.liveViewUrl) {
          await fetch("https://api.telegram.org/bot" + botToken + "/sendMessage", {
            method: "POST", headers: { "content-type": "application/json" },
            body: JSON.stringify({
              chat_id: telegramAccount.telegram_chat_id,
              text: "PROJECT BEZOS · CAPTCHA REQUIRED\\nComplete the challenge in this secure Live View, then send /resume " + submission.id + ". The same approved submission will continue.\\n" + outcome.liveViewUrl,
              disable_web_page_preview: true
            })
          }).catch(error => console.error("Project Bezos CAPTCHA notification failed", error));
        }
      }
      await supabase.from("audit_logs").insert({
        workspace_id: standing.workspace_id, actor_id: standing.enabled_by, event_type: DISPATCHED_EVENT,
        entity_type: "company_form_submission", entity_id: submission.id,
        metadata: { attempt_no: attemptNo, status: storedStatus, error_code: outcome.errorCode ?? null, draft_sha256: submission.draft_sha256 }
      });
      sent += 1;
      processed.push({ submissionId: submission.id, result: storedStatus });
      if (sent >= limit) break;
    }
  }
  return NextResponse.json({ ok: true, processed });
}
