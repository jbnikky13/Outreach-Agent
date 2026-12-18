import { NextResponse } from "next/server";
import { createHash, timingSafeEqual } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { buildSignedWorkerRequest, buildSignedWorkerResumeRequest, interpretWorkerOutcome, type WorkerOutcome } from "../../../../lib/server/submission-dispatch";
import { checkpointForWorkerOutcome, saveWorkflowCheckpoint } from "../../../../lib/server/project-bezos-workflow";

export const runtime = "nodejs";

type TelegramUpdate = {
  callback_query?: {
    id?: string;
    data?: string;
    from?: { id?: number };
    message?: { chat?: { id?: number } };
  };
  message?: {
    text?: string;
    from?: { id?: number };
    chat?: { id?: number; type?: string };
  };
};

function appBaseUrl(request: Request): URL {
  const configured = process.env.APP_BASE_URL?.trim();
  const base = new URL(configured || request.url);
  if (base.protocol !== "https:" && base.hostname !== "localhost") {
    throw new Error("APP_BASE_URL must use HTTPS.");
  }
  return base;
}

/**
 * Optional Telegram launch destination override. The webhook and bot token stay
 * on Production while the Mini App can temporarily open an isolated Preview.
 * APP_BASE_URL remains the canonical backend origin and rollback default.
 */
function miniAppBaseUrl(request: Request): URL {
  const configured = process.env.TELEGRAM_MINI_APP_URL?.trim();
  const base = new URL(configured || appBaseUrl(request).toString());
  if (base.protocol !== "https:" || base.username || base.password || base.search || base.hash || (base.pathname !== "/" && base.pathname !== "")) {
    throw new Error("TELEGRAM_MINI_APP_URL must be an HTTPS origin without credentials, path, query or fragment.");
  }
  return base;
}

function required(name: string) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error("Missing " + name);
  return value;
}

function safeEqual(a: string, b: string) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

async function reply(chatId: number, text: string, replyMarkup?: unknown) {
  const token = required("TELEGRAM_BOT_TOKEN");
  const response = await fetch("https://api.telegram.org/bot" + token + "/sendMessage", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true, ...(replyMarkup ? { reply_markup: replyMarkup } : {}) })
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result?.ok !== true) throw new Error("Telegram sendMessage failed: " + response.status);
}

export async function POST(request: Request) {
  try {
    const expectedSecret = required("TELEGRAM_WEBHOOK_SECRET");
    if (expectedSecret.length < 32) throw new Error("TELEGRAM_WEBHOOK_SECRET must be at least 32 characters");
    const suppliedSecret = request.headers.get("x-telegram-bot-api-secret-token") ?? "";
    if (!safeEqual(suppliedSecret, expectedSecret)) return NextResponse.json({ error: "Unauthorized webhook." }, { status: 401 });

    const update = await request.json() as TelegramUpdate;
    const callback = update.callback_query;
    if (callback?.id && typeof callback.from?.id === "number" && typeof callback.message?.chat?.id === "number" && typeof callback.data === "string") {
      const formCallbackMatch = callback.data.match(/^pbf:([sc]):([0-9a-f-]{36}):([0-9a-f]{12})$/i);
      const callbackMatch = callback.data.match(/^pba:([are]):([0-9a-f-]{36}):([0-9a-f]{12})$/i);
      const workflowCallbackMatch = callback.data.match(/^pbh:([vc]):([0-9a-f-]{36}):(\d{1,8})$/i);
      const callbackSupabase = createClient(required("SUPABASE_URL"), required("SUPABASE_SERVICE_ROLE_KEY"), {
        auth: { autoRefreshToken: false, persistSession: false }
      });
      const answer = async (messageText: string) => {
        await fetch("https://api.telegram.org/bot" + required("TELEGRAM_BOT_TOKEN") + "/answerCallbackQuery", {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ callback_query_id: callback.id, text: messageText, show_alert: true })
        });
      };
      if (!callbackMatch && !formCallbackMatch && !workflowCallbackMatch) {
        await answer("This review action is invalid.");
        return NextResponse.json({ ok: true });
      }
      const { data: linked } = await callbackSupabase.from("telegram_accounts")
        .select("workspace_id,user_id,telegram_chat_id")
        .eq("telegram_user_id", callback.from.id).maybeSingle();
      if (!linked || String(linked.telegram_chat_id) !== String(callback.message.chat.id)) {
        await answer("Your Telegram account is not linked to this workspace.");
        return NextResponse.json({ ok: true });
      }
      const { data: callbackMembership } = await callbackSupabase.from("workspace_members")
        .select("role").eq("workspace_id", linked.workspace_id).eq("user_id", linked.user_id).maybeSingle();
      if (!callbackMembership || !["owner", "admin", "member"].includes(callbackMembership.role)) {
        await answer("Your current workspace role cannot approve or change applications.");
        return NextResponse.json({ ok: true });
      }
      if (workflowCallbackMatch) {
        const [, workflowAction, workflowId, versionText] = workflowCallbackMatch;
        const expectedVersion = Number(versionText);
        const { data: workflow } = await callbackSupabase.from("project_bezos_workflow_runs")
          .select("id,workspace_id,status,version,resume_count,submission_id,checkpoint")
          .eq("id", workflowId).eq("workspace_id", linked.workspace_id)
          .eq("status", "waiting_for_human").eq("version", expectedVersion).maybeSingle();
        if (!workflow) {
          await answer("This checkpoint is stale, already handled, or belongs to another workspace.");
          return NextResponse.json({ ok: true });
        }
        const nextStatus = workflowAction === "v" ? "completed" : "cancelled";
        const nextStage = workflowAction === "v" ? "completed" : "cancelled";
        const { data: resumed, error: resumeError } = await callbackSupabase.from("project_bezos_workflow_runs").update({
          status: nextStatus, stage: nextStage, pending_reason: null,
          decision: { action: workflowAction === "v" ? "human_verified_completion" : "human_cancelled", channel: "telegram" },
          decision_by: linked.user_id, decision_at: new Date().toISOString(),
          resume_count: (workflow.resume_count || 0) + 1, version: expectedVersion + 1
        }).eq("id", workflowId).eq("workspace_id", linked.workspace_id)
          .eq("status", "waiting_for_human").eq("version", expectedVersion).select("id").maybeSingle();
        if (resumeError || !resumed) {
          await answer("This checkpoint changed before your decision could be saved. No further action was taken.");
          return NextResponse.json({ ok: true });
        }
        await callbackSupabase.from("audit_logs").insert({
          workspace_id: linked.workspace_id, actor_id: linked.user_id,
          event_type: "project_bezos.workflow." + (workflowAction === "v" ? "human_verified" : "cancelled"),
          entity_type: "project_bezos_workflow_run", entity_id: workflowId,
          metadata: { submission_id: workflow.submission_id, previous_version: expectedVersion, channel: "telegram" }
        });
        await answer(workflowAction === "v" ? "Manual completion recorded." : "Workflow cancelled.");
        await reply(callback.message.chat.id, workflowAction === "v"
          ? "PROJECT BEZOS · VERIFIED\nYour manual verification has been recorded. The workflow is complete; the bot will not submit the form again."
          : "PROJECT BEZOS · CANCELLED\nThe paused workflow is cancelled. No retry or further submission will occur.");
        return NextResponse.json({ ok: true });
      }
      if (formCallbackMatch) {
        const [, formAction, submissionId, hashPrefix] = formCallbackMatch;
        const { data: submission } = await callbackSupabase.from("company_form_submissions")
          .select("id,workspace_id,contact_form_task_id,company_research_id,form_url,form_action_url,draft_sha256,draft_snapshot,status,attempt_count,idempotency_key")
          .eq("id",submissionId).eq("workspace_id",linked.workspace_id)
          .like("draft_sha256",hashPrefix+"%").maybeSingle();
        if (!submission) {
          await answer("This form approval is invalid or belongs to an older draft.");
          return NextResponse.json({ok:true});
        }
        if (formAction === "c") {
          const {data:cancelled}=await callbackSupabase.from("company_form_submissions").update({status:"cancelled"})
            .eq("id",submissionId).eq("workspace_id",linked.workspace_id).eq("status","pending_approval")
            .select("id").maybeSingle();
          await answer(cancelled?"Submission cancelled.":"This submission can no longer be cancelled.");
          return NextResponse.json({ok:true});
        }
        if (submission.status !== "pending_approval") {
          await answer("This draft has already been approved, attempted, or cancelled. Duplicate submission is blocked.");
          return NextResponse.json({ok:true});
        }
        const snapshot = submission.draft_snapshot || {};
        const workerUrl = process.env.PROJECT_BEZOS_WORKER_URL?.trim();
        const workerSecret = process.env.PROJECT_BEZOS_WORKER_SECRET?.trim();
        const {data:claimed,error:claimError}=await callbackSupabase.from("company_form_submissions").update({
          status:"approved",approved_by:linked.user_id,approved_at:new Date().toISOString(),approval_channel:"telegram",
          approval_nonce_hash:createHash("sha256").update(callback.id).digest("hex")
        }).eq("id",submissionId).eq("workspace_id",linked.workspace_id).eq("status","pending_approval")
          .select("id").maybeSingle();
        if (claimError || !claimed) {
          await answer("This approval was already used or the draft changed. No duplicate submission was started.");
          return NextResponse.json({ok:true});
        }
        try {
          await saveWorkflowCheckpoint(callbackSupabase, {
            workspaceId: linked.workspace_id, submissionId, companyResearchId: submission.company_research_id,
            idempotencyKey: "form-submission:" + submissionId,
            createdBy: linked.user_id, stage: "browser_fill", status: "running",
            checkpoint: { draftSha256: submission.draft_sha256, attempt: (submission.attempt_count || 0) + 1, channel: "telegram" },
            decision: { action: "approve_exact_draft", callbackIdHash: createHash("sha256").update(callback.id).digest("hex") },
            decisionBy: linked.user_id
          });
        } catch (checkpointError) {
          console.error("Project Bezos durable checkpoint unavailable; dispatch blocked", checkpointError);
          await callbackSupabase.from("company_form_submissions").update({
            status: "manual_required", last_error_code: "WORKFLOW_CHECKPOINT_UNAVAILABLE",
            last_error_message: "Durable workflow tracking is unavailable. No browser submission was started."
          }).eq("id", submissionId).eq("workspace_id", linked.workspace_id);
          await answer("Approval recorded, but durable workflow tracking is unavailable. No form was submitted.");
          await reply(callback.message.chat.id, "The approval was saved, but the durable workflow checkpoint could not be written. No form was submitted. Please contact the workspace administrator before retrying.");
          return NextResponse.json({ ok: true });
        }
        if (!workerUrl || !workerSecret) {
          await callbackSupabase.from("company_form_submissions").update({
            status:"manual_required",last_error_code:"WORKER_NOT_CONFIGURED",
            last_error_message:"The browser worker is not configured in this environment."
          }).eq("id",submissionId).eq("workspace_id",linked.workspace_id);
          await answer("Approval recorded, but browser submission is not configured. No form was submitted.");
          await reply(callback.message.chat.id,"Your draft is approved, but the browser worker is not connected in this environment. Open the official form and complete it manually. This was not submitted by the bot.");
          return NextResponse.json({ok:true});
        }
        let workerOrigin: URL;
        try { workerOrigin=new URL(workerUrl); } catch {
          await callbackSupabase.from("company_form_submissions").update({status:"manual_required",last_error_code:"WORKER_URL_INVALID"}).eq("id",submissionId);
          await answer("Browser worker configuration is invalid. Manual action required.");
          return NextResponse.json({ok:true});
        }
        if (workerOrigin.protocol!=="https:" || workerOrigin.username || workerOrigin.password) {
          await callbackSupabase.from("company_form_submissions").update({status:"manual_required",last_error_code:"WORKER_URL_UNSAFE"}).eq("id",submissionId);
          await answer("Browser worker must use a trusted HTTPS endpoint. Manual action required.");
          return NextResponse.json({ok:true});
        }
        const attemptNo=(submission.attempt_count||0)+1;
        const workerJobId=submissionId+":"+attemptNo;
        await callbackSupabase.from("company_form_submissions").update({
          status:"queued",attempt_count:attemptNo,last_attempt_at:new Date().toISOString(),worker_job_id:workerJobId
        }).eq("id",submissionId).eq("workspace_id",linked.workspace_id);
        await callbackSupabase.from("company_form_submission_attempts").insert({
          workspace_id:linked.workspace_id,submission_id:submissionId,attempt_no:attemptNo,status:"queued",worker_job_id:workerJobId
        });
        const job={
          submissionId,workspaceId:linked.workspace_id,formUrl:submission.form_url,
          formActionUrl:submission.form_action_url,draftSha256:submission.draft_sha256,
          draftSnapshot:snapshot,issuedAt:Date.now()
        };
        // Unclear results (network error, bad response) stay "attempted" and are never retried automatically.
        let outcome: WorkerOutcome = interpretWorkerOutcome(0, {});
        try {
          const signed=buildSignedWorkerRequest({workerUrl,workerSecret,job,timestamp:String(Date.now())});
          const response=await fetch(signed.url,{
            method:"POST",headers:signed.headers,
            body:signed.body,signal:AbortSignal.timeout(45000)
          });
          const payload=await response.json().catch(()=>({}));
          outcome=interpretWorkerOutcome(response.status,payload);
        } catch(error) {
          console.error("Project Bezos browser worker dispatch outcome unclear",error);
        }
        const completedAt=new Date().toISOString();
        const transportUnclear = outcome.errorCode === "WORKER_RESPONSE_UNCLEAR";
        const captchaPending = outcome.status === "captcha_required";
        const finalStatus=outcome.status as "submitted"|"attempted"|"failed"|"manual_required"|"captcha_required";
        const evidence=finalStatus==="submitted" && outcome.evidence && Object.keys(outcome.evidence).length ? outcome.evidence : null;
        const storedStatus=transportUnclear || captchaPending ? "queued" : finalStatus==="submitted" && evidence ? "submitted" : finalStatus==="submitted" ? "attempted" : finalStatus;
        await callbackSupabase.from("company_form_submissions").update({
          status:storedStatus,submitted_at:storedStatus==="submitted"?completedAt:null,confirmation_evidence:evidence,
          last_error_code:captchaPending ? "CAPTCHA_HANDOFF" : transportUnclear ? "WORKER_RESPONSE_PENDING" : storedStatus==="submitted"?null:(outcome.errorCode||"WORKER_UNCONFIRMED"),
          last_error_message:captchaPending ? "Complete the CAPTCHA in the secure Live View, then send /resume " + submissionId + " in this private Telegram chat. The same browser session and approved draft will continue." : transportUnclear ? "The worker response was interrupted. The durable worker result will be reconciled automatically; do not retry." : storedStatus==="submitted"?null:(outcome.message||"No verified confirmation was returned.")
        }).eq("id",submissionId).eq("workspace_id",linked.workspace_id);
        if (!transportUnclear && !captchaPending) {
          await callbackSupabase.from("company_form_submission_attempts").update({
            status:storedStatus,finished_at:completedAt,confirmation_evidence:evidence,
            error_code:storedStatus==="submitted"?null:(outcome.errorCode||"WORKER_UNCONFIRMED"),
            error_message:storedStatus==="submitted"?null:(outcome.message||"No verified confirmation was returned.")
          }).eq("submission_id",submissionId).eq("attempt_no",attemptNo).eq("workspace_id",linked.workspace_id);
        }
        const workflowResult = checkpointForWorkerOutcome(outcome);
        let workflowRun: { id: string; version: number; status: string } | null = null;
        if (!transportUnclear) {
          try {
            workflowRun = await saveWorkflowCheckpoint(callbackSupabase, {
              workspaceId: linked.workspace_id, submissionId, companyResearchId: submission.company_research_id,
              idempotencyKey: "form-submission:" + submissionId, createdBy: linked.user_id,
              stage: workflowResult.stage, status: workflowResult.status,
              pendingReason: workflowResult.pendingReason,
              checkpoint: { draftSha256: submission.draft_sha256, attempt: attemptNo, workerJobId, submissionStatus: storedStatus, confirmationEvidenceRecorded: storedStatus === "submitted" }
            });
          } catch (checkpointError) {
            console.error("Project Bezos workflow outcome checkpoint failed", checkpointError);
            await callbackSupabase.from("company_form_submissions").update({
              status: "manual_required", last_error_code: "WORKFLOW_CHECKPOINT_UPDATE_FAILED",
              last_error_message: "Submission outcome recorded, but workflow checkpoint update failed. Manual verification required."
            }).eq("id", submissionId).eq("workspace_id", linked.workspace_id);
          }
        }
        await callbackSupabase.from("audit_logs").insert({
          workspace_id:linked.workspace_id,actor_id:linked.user_id,event_type:transportUnclear ? "project_bezos.form_submission_reconciliation_pending" : "project_bezos.form_submission_"+storedStatus,
          entity_type:"company_form_submission",entity_id:submissionId,
          metadata:{attempt_no:attemptNo,channel:"telegram",draft_sha256:submission.draft_sha256,error_code:outcome.errorCode||null}
        });
        const summary=captchaPending
          ? "CAPTCHA detected. The browser session is paused and preserved. Open the secure Live View, complete the challenge, then send /resume " + submissionId + ". The bot will continue this same approved submission; do not start another attempt."
          : transportUnclear ? "The browser worker is still being reconciled. Project Bezos will retrieve its durable result automatically. Do not approve or submit this form again." : storedStatus==="submitted"?"Submission confirmed by the company website.":storedStatus==="manual_required"?"This form has an unsupported control or verification barrier that cannot be safely automated. No manual-submit shortcut was used.":storedStatus==="failed"?"The website rejected the submission before confirmation.":"The submission outcome is uncertain. Do not retry automatically.";
        await answer(captchaPending ? "CAPTCHA handoff ready. Complete it, then use /resume." : transportUnclear ? "Worker result pending reconciliation." : storedStatus==="submitted"?"Submission confirmed.":storedStatus==="manual_required"?"Unsupported form; no submission made.":storedStatus==="failed"?"Submission failed.":"Attempt recorded; confirmation unclear.");
        const workflowMarkup = workflowRun && workflowResult.status === "waiting_for_human" && !captchaPending ? {
          inline_keyboard: [[
            { text: "I verified completion", callback_data: "pbh:v:" + workflowRun.id + ":" + workflowRun.version },
            { text: "Cancel workflow", callback_data: "pbh:c:" + workflowRun.id + ":" + workflowRun.version }
          ]]
        } : undefined;
        const liveViewLine = captchaPending && outcome.liveViewUrl ? "\nSecure Live View (expires in 60 minutes): " + outcome.liveViewUrl : "";
        await reply(callback.message.chat.id, "PROJECT BEZOS · " + (captchaPending ? "HUMAN VERIFICATION REQUIRED" : transportUnclear ? "RECONCILIATION PENDING" : storedStatus.replace(/_/g, " ").toUpperCase()) + "\n" + summary + liveViewLine + "\nForm: " + submission.form_url + "\nUse /submissions to view the record.", workflowMarkup);
        return NextResponse.json({ok:true});
      }
      const [, action, applicationId, hashPrefix] = callbackMatch!;
      const { data: application } = await callbackSupabase.from("job_applications")
        .select("id,status,current_version,workspace_id,opportunity_id")
        .eq("id", applicationId).eq("workspace_id", linked.workspace_id).maybeSingle();
      if (!application || !["needs_review", "changes_requested"].includes(application.status)) {
        await answer("This application is no longer awaiting review.");
        return NextResponse.json({ ok: true });
      }
      const { data: version } = await callbackSupabase.from("application_versions")
        .select("id,version_no,content_hash")
        .eq("application_id", applicationId).eq("workspace_id", linked.workspace_id)
        .eq("version_no", application.current_version).like("content_hash", hashPrefix + "%").maybeSingle();
      if (!version) {
        await answer("This review button refers to an older draft. Open the latest version.");
        return NextResponse.json({ ok: true });
      }
      if (action === "a") {
        const { data: approved, error } = await callbackSupabase.rpc("approve_job_application_version", {
          p_application_id: applicationId, p_version_id: version.id,
          p_content_hash: version.content_hash, p_actor_id: linked.user_id
        });
        if (error || approved !== true) {
          await answer("Approval failed. The draft may have changed; reopen the latest version.");
          return NextResponse.json({ ok: true });
        }
        await callbackSupabase.from("audit_logs").insert({
          workspace_id: linked.workspace_id, actor_id: linked.user_id,
          event_type: "project_bezos.application.approved", entity_type: "job_application",
          entity_id: applicationId, metadata: { version_id: version.id, content_hash: version.content_hash, channel: "telegram" }
        });
        await answer("Exact draft version approved. No application has been submitted.");
        await reply(callback.message.chat.id, "Approved version " + version.version_no + ". You can now prepare a one-time browser form-fill handoff in the Mini App. The form will not be submitted automatically.");
        return NextResponse.json({ ok: true });
      }
      if (action === "r") {
        const { data: rejected } = await callbackSupabase.from("job_applications").update({
          status: "rejected", approved_version_id: null, approved_version_hash: null, updated_at: new Date().toISOString()
        }).eq("id", applicationId).eq("workspace_id", linked.workspace_id)
          .eq("current_version", application.current_version).in("status", ["needs_review", "changes_requested"])
          .select("id").maybeSingle();
        if (!rejected) {
          await answer("The application changed before rejection could be recorded.");
          return NextResponse.json({ ok: true });
        }
        await callbackSupabase.from("application_versions").update({ status: "rejected" })
          .eq("id", version.id).eq("workspace_id", linked.workspace_id);
        await callbackSupabase.from("audit_logs").insert({
          workspace_id: linked.workspace_id, actor_id: linked.user_id,
          event_type: "project_bezos.application.rejected", entity_type: "job_application",
          entity_id: applicationId, metadata: { version_id: version.id, channel: "telegram" }
        });
        await answer("Application draft rejected.");
        await reply(callback.message.chat.id, "Rejected version " + version.version_no + ". No application was submitted.");
        return NextResponse.json({ ok: true });
      }
      const { data: changed } = await callbackSupabase.from("job_applications").update({
        status: "changes_requested", approved_version_id: null, approved_version_hash: null, updated_at: new Date().toISOString()
      }).eq("id", applicationId).eq("workspace_id", linked.workspace_id)
        .eq("current_version", application.current_version).in("status", ["needs_review", "changes_requested"])
        .select("id").maybeSingle();
      if (!changed) {
        await answer("The application changed before the edit request could be recorded.");
        return NextResponse.json({ ok: true });
      }
      const miniAppUrl = new URL("/mini-app/project-bezos/applications?id=" + encodeURIComponent(applicationId), miniAppBaseUrl(request)).toString();
      await answer("Edit requested. Open the Mini App to revise the draft.");
      await reply(callback.message.chat.id, "Edit requested for version " + version.version_no + ". Saving your edits creates a new version and invalidates this approval.", {
        inline_keyboard: [[{ text: "Open draft editor", web_app: { url: miniAppUrl } }]]
      });
      return NextResponse.json({ ok: true });
    }
    const message = update.message;
    const chatId = message?.chat?.id;
    const telegramUserId = message?.from?.id;
    const text = message?.text?.trim() ?? "";
    if (!message || typeof chatId !== "number" || typeof telegramUserId !== "number") return NextResponse.json({ ok: true });
    if (message.chat?.type !== "private") {
      await reply(chatId, "For account security, link and use Project Bezos in a private chat with this bot.");
      return NextResponse.json({ ok: true });
    }

    if (/^\/start(?:\s|$)/i.test(text)) {
      const miniAppUrl = new URL("/mini-app/project-bezos", miniAppBaseUrl(request)).toString();
      const commandResponse = await fetch("https://api.telegram.org/bot" + required("TELEGRAM_BOT_TOKEN") + "/setMyCommands", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ commands: [
          { command: "start", description: "Open Project Bezos" },
          { command: "help", description: "Show Project Bezos help" },
          { command: "submissions", description: "View contact-form submission history" },
          { command: "resume", description: "Resume a paused CAPTCHA submission" },
          { command: "autosubmit", description: "Turn automatic submission on, off or check status" }
        ] })
      });
      const commandResult = await commandResponse.json().catch(() => ({}));
      if (!commandResponse.ok || commandResult?.ok !== true) {
        console.error("Telegram command menu update failed", commandResponse.status, commandResult?.description ?? "unknown error");
      }
      // Replace any previously configured legacy Telegram menu button. Updating
      // commands alone does not change the persistent Mini App launch button.
      const menuResponse = await fetch("https://api.telegram.org/bot" + required("TELEGRAM_BOT_TOKEN") + "/setChatMenuButton", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          menu_button: { type: "web_app", text: "Project Bezos", web_app: { url: miniAppUrl } }
        })
      });
      const menuResult = await menuResponse.json().catch(() => ({}));
      if (!menuResponse.ok || menuResult?.ok !== true) {
        console.error("Telegram chat menu button update failed", menuResponse.status, menuResult?.description ?? "unknown error");
      }
      await reply(
        chatId,
        "Welcome to Project Bezos. Open your workspace below. If this is your first visit, sign in with the email and password for your existing invited workspace account to securely connect Telegram.",
        { inline_keyboard: [[{ text: "Open Project Bezos", web_app: { url: miniAppUrl } }]] }
      );
      return NextResponse.json({ ok: true });
    }

    const supabase = createClient(required("SUPABASE_URL"), required("SUPABASE_SERVICE_ROLE_KEY"), {
      auth: { autoRefreshToken: false, persistSession: false }
    });

    const linkMatch = text.match(/^\/link(?:@\w+)?\s+([A-Za-z0-9_-]{24,128})$/i);
    if (linkMatch) {
      const codeHash = createHash("sha256").update(linkMatch[1]).digest("hex");
      const { error } = await supabase.rpc("redeem_telegram_link_code", {
        p_code_hash: codeHash, p_telegram_user_id: telegramUserId, p_telegram_chat_id: chatId
      });
      await reply(chatId, error
        ? "That link code is invalid, expired, already used, or your Telegram account is already linked. Generate a fresh code."
        : "Your Telegram account is now securely linked. Send /help to see what I can do.");
      return NextResponse.json({ ok: true });
    }

    const { data: account, error: accountError } = await supabase.from("telegram_accounts")
      .select("workspace_id,user_id").eq("telegram_user_id", telegramUserId).maybeSingle();
    if (accountError || !account) {
      await reply(chatId, "Your Telegram account is not linked. Sign in to Project Bezos, generate a Telegram link code in Settings, then send /link YOUR_CODE.");
      return NextResponse.json({ ok: true });
    }
    const { data: membership } = await supabase.from("workspace_members")
      .select("role").eq("workspace_id", account.workspace_id).eq("user_id", account.user_id).maybeSingle();
    if (!membership) {
      await reply(chatId, "Your workspace membership is no longer active. Contact the workspace administrator.");
      return NextResponse.json({ ok: true });
    }

    const resumeMatch = text.match(/^\/resume(?:@\w+)?\s+([0-9a-f-]{36})$/i);
    if (resumeMatch) {
      const submissionId = resumeMatch[1];
      const { data: submission } = await supabase.from("company_form_submissions")
        .select("id,workspace_id,company_research_id,form_url,form_action_url,draft_sha256,draft_snapshot,status,attempt_count,worker_job_id,approved_by,last_error_code")
        .eq("id", submissionId).eq("workspace_id", account.workspace_id).maybeSingle();
      if (!submission || submission.status !== "queued" || submission.last_error_code !== "CAPTCHA_HANDOFF") {
        await reply(chatId, "No resumable CAPTCHA handoff was found for that submission in your workspace. The bot will not start a new attempt.");
        return NextResponse.json({ ok: true });
      }
      const { data: workflow } = await supabase.from("project_bezos_workflow_runs")
        .select("id,version,resume_count,stage,status,checkpoint")
        .eq("workspace_id", account.workspace_id).eq("submission_id", submissionId)
        .eq("status", "waiting_for_human").eq("stage", "awaiting_human_intervention").maybeSingle();
      if (!workflow) {
        await reply(chatId, "The durable CAPTCHA checkpoint is unavailable. No submission was retried.");
        return NextResponse.json({ ok: true });
      }
      const workerUrl = process.env.PROJECT_BEZOS_WORKER_URL?.trim();
      const workerSecret = process.env.PROJECT_BEZOS_WORKER_SECRET?.trim();
      if (!workerUrl || !workerSecret) {
        await reply(chatId, "The browser worker is not configured. The paused submission remains unchanged.");
        return NextResponse.json({ ok: true });
      }
      const { data: resumedWorkflow } = await supabase.from("project_bezos_workflow_runs").update({
        stage: "browser_fill", status: "queued", pending_reason: null,
        decision: { action: "human_completed_captcha", channel: "telegram" },
        decision_by: account.user_id, decision_at: new Date().toISOString(),
        resume_count: (workflow.resume_count || 0) + 1, version: workflow.version + 1
      }).eq("id", workflow.id).eq("workspace_id", account.workspace_id)
        .eq("status", "waiting_for_human").eq("version", workflow.version).select("id").maybeSingle();
      if (!resumedWorkflow) {
        await reply(chatId, "This CAPTCHA checkpoint was already resumed or changed. No duplicate action was started.");
        return NextResponse.json({ ok: true });
      }
      const job = {
        submissionId, workspaceId: account.workspace_id, formUrl: submission.form_url,
        formActionUrl: submission.form_action_url, draftSha256: submission.draft_sha256,
        draftSnapshot: submission.draft_snapshot, issuedAt: Date.now()
      };
      let outcome: WorkerOutcome = { status: "attempted", errorCode: "WORKER_RESPONSE_UNCLEAR", message: "The browser worker did not return a verifiable response." };
      try {
        const signed = buildSignedWorkerResumeRequest({ workerUrl, workerSecret, job, timestamp: String(Date.now()) });
        const response = await fetch(signed.url, { method: "POST", headers: signed.headers, body: signed.body, signal: AbortSignal.timeout(45000) });
        outcome = interpretWorkerOutcome(response.status, await response.json().catch(() => ({})));
      } catch (resumeError) {
        console.error("Project Bezos CAPTCHA resume outcome unclear", resumeError);
      }
      const captchaPending = outcome.status === "captcha_required";
      const transportUnclear = outcome.errorCode === "WORKER_RESPONSE_UNCLEAR";
      const evidence = outcome.status === "submitted" && outcome.evidence && Object.keys(outcome.evidence).length ? outcome.evidence : null;
      const storedStatus = captchaPending || transportUnclear ? "queued" : outcome.status === "submitted" && evidence ? "submitted" : outcome.status === "submitted" ? "attempted" : outcome.status;
      const completedAt = new Date().toISOString();
      await supabase.from("company_form_submissions").update({
        status: storedStatus, submitted_at: storedStatus === "submitted" ? completedAt : null,
        confirmation_evidence: evidence,
        last_error_code: captchaPending ? "CAPTCHA_HANDOFF" : transportUnclear ? "WORKER_RESPONSE_PENDING" : storedStatus === "submitted" ? null : (outcome.errorCode || "WORKER_UNCONFIRMED"),
        last_error_message: captchaPending ? "CAPTCHA remains active. Complete it in the new Live View link, then use /resume " + submissionId + "." : outcome.message || null
      }).eq("id", submissionId).eq("workspace_id", account.workspace_id);
      if (!captchaPending && !transportUnclear) {
        await supabase.from("company_form_submission_attempts").update({
          status: storedStatus, finished_at: completedAt, confirmation_evidence: evidence,
          error_code: storedStatus === "submitted" ? null : (outcome.errorCode || "WORKER_UNCONFIRMED"),
          error_message: storedStatus === "submitted" ? null : (outcome.message || "No verified confirmation was returned.")
        }).eq("submission_id", submissionId).eq("attempt_no", submission.attempt_count).eq("workspace_id", account.workspace_id);
      }
      const checkpoint = checkpointForWorkerOutcome(outcome);
      await saveWorkflowCheckpoint(supabase, {
        workspaceId: account.workspace_id, submissionId, companyResearchId: submission.company_research_id,
        idempotencyKey: "form-submission:" + submissionId, createdBy: submission.approved_by || account.user_id,
        stage: checkpoint.stage, status: checkpoint.status, pendingReason: checkpoint.pendingReason,
        checkpoint: { draftSha256: submission.draft_sha256, attempt: submission.attempt_count, workerJobId: submission.worker_job_id, resumedBy: account.user_id, captchaPending }
      });
      await supabase.from("audit_logs").insert({
        workspace_id: account.workspace_id, actor_id: account.user_id,
        event_type: captchaPending ? "project_bezos.captcha_handoff_repeated" : "project_bezos.captcha_resume_" + storedStatus,
        entity_type: "company_form_submission", entity_id: submissionId,
        metadata: { attempt_no: submission.attempt_count, channel: "telegram", error_code: outcome.errorCode || null }
      });
      const liveViewLine = captchaPending && outcome.liveViewUrl ? "\nNew secure Live View (expires in 60 minutes): " + outcome.liveViewUrl : "";
      await reply(chatId, captchaPending
        ? "PROJECT BEZOS · CAPTCHA STILL REQUIRED\nThe same browser session remains paused. Complete the challenge, then send /resume " + submissionId + "." + liveViewLine
        : storedStatus === "submitted"
          ? "PROJECT BEZOS · SUBMITTED\nThe company website confirmed receipt. The submission has been recorded."
          : storedStatus === "manual_required"
            ? "PROJECT BEZOS · AUTOMATION BLOCKED\nThis website requires an unsupported action. The bot did not bypass it or submit a different form."
            : "PROJECT BEZOS · " + storedStatus.toUpperCase() + "\n" + (outcome.message || "The result is not confirmed. Do not retry this submission."));
      return NextResponse.json({ ok: true });
    }

    if (text === "/submissions" || text === "/submissions@OutreachAgentz_bot") {
      // Opportunistically reconcile interrupted browser jobs when the user checks their history.
      const recoverySecret = process.env.CRON_SECRET?.trim();
      if (recoverySecret) {
        try {
          await fetch(new URL("/api/project-bezos/recover-submissions", appBaseUrl(request)), {
            headers: { authorization: "Bearer " + recoverySecret },
            signal: AbortSignal.timeout(15_000)
          });
        } catch (recoveryError) {
          console.error("Project Bezos on-demand submission recovery could not run", recoveryError);
        }
      }
      const { data: submissions, error: submissionsError } = await supabase
        .from("company_form_submissions")
        .select("id,status,form_url,created_at,submitted_at,company_research(company_name)")
        .eq("workspace_id", account.workspace_id)
        .order("created_at", { ascending: false })
        .limit(10);
      if (submissionsError) {
        await reply(chatId, "Submission history is not available yet. The submission-tracking migration must be applied first.");
        return NextResponse.json({ ok: true });
      }
      if (!submissions?.length) {
        await reply(chatId, "No contact-form submissions have been recorded for this workspace yet.");
        return NextResponse.json({ ok: true });
      }
      const lines = submissions.map((item: any, index: number) => {
        const company = Array.isArray(item.company_research) ? item.company_research[0]?.company_name : item.company_research?.company_name;
        const status = String(item.status || "unknown").replace(/_/g, " ").toUpperCase();
        const date = new Date(item.submitted_at || item.created_at).toLocaleString("en-GB", { timeZone: "UTC" }) + " UTC";
        return (index + 1) + ". " + (company || "Company") + " — " + status + "\\n" + date + "\\n" + item.form_url;
      });
      await reply(chatId, "PROJECT BEZOS · RECENT FORM SUBMISSIONS\\n\\n" + lines.join("\\n\\n") + "\\n\\nSUBMITTED means confirmation evidence was recorded. ATTEMPTED is not confirmed; MANUAL REQUIRED needs your action.");
      return NextResponse.json({ ok: true });
    }

    const autosubmitMatch = text.match(/^\/autosubmit(?:@\w+)?(?:\s+(on|off|status))?$/i);
    if (autosubmitMatch) {
      const action = (autosubmitMatch[1] || "status").toLowerCase();
      if (action !== "status" && !["owner", "admin"].includes(membership.role)) {
        await reply(chatId, "Only workspace owners and admins can turn automatic submission on or off.");
        return NextResponse.json({ ok: true });
      }
      const now = new Date().toISOString();
      if (action === "on") {
        const { error } = await supabase.from("company_form_standing_approvals").upsert({
          workspace_id: account.workspace_id, enabled: true, enabled_by: account.user_id, enabled_at: now, updated_at: now
        }, { onConflict: "workspace_id" });
        if (error) {
          await reply(chatId, "Could not turn automatic submission on. The standing-approval migration may not be applied yet.");
          return NextResponse.json({ ok: true });
        }
        await supabase.from("audit_logs").insert({ workspace_id: account.workspace_id, actor_id: account.user_id, event_type: "project_bezos.autosubmit_enabled", entity_type: "workspace", entity_id: account.workspace_id, metadata: { channel: "telegram" } });
        await reply(chatId, "Automatic submission is ON. Drafts whose forms are direct and complete are sent automatically, within the daily limit. CAPTCHA, anti-bot and manual forms are never sent. Send /autosubmit off to stop.");
        return NextResponse.json({ ok: true });
      }
      if (action === "off") {
        const { error } = await supabase.from("company_form_standing_approvals").update({ enabled: false, stopped_by: account.user_id, stopped_at: now, updated_at: now }).eq("workspace_id", account.workspace_id);
        if (error) {
          await reply(chatId, "Could not turn automatic submission off. Try again or contact the administrator.");
          return NextResponse.json({ ok: true });
        }
        await supabase.from("audit_logs").insert({ workspace_id: account.workspace_id, actor_id: account.user_id, event_type: "project_bezos.autosubmit_disabled", entity_type: "workspace", entity_id: account.workspace_id, metadata: { channel: "telegram" } });
        await reply(chatId, "Automatic submission is OFF. Drafts will wait for your manual approval.");
        return NextResponse.json({ ok: true });
      }
      const { data: current } = await supabase.from("company_form_standing_approvals").select("enabled,daily_limit").eq("workspace_id", account.workspace_id).maybeSingle();
      const enabled = current?.enabled === true;
      const limit = current?.daily_limit ?? 5;
      await reply(chatId, "Automatic submission is " + (enabled ? "ON" : "OFF") + ". Daily limit: " + limit + " automatic submissions per 24 hours.");
      return NextResponse.json({ ok: true });
    }

    if (text === "/help" || text === "/help@OutreachAgentz_bot") {
      const miniAppUrl = new URL("/mini-app/project-bezos", miniAppBaseUrl(request)).toString();
      await reply(chatId, [
        "Project Bezos — marine business development workspace",
        "/start — open Project Bezos",
        
        "/help — show these commands",
        "/submissions — view contact-form submission history",
        "/resume SUBMISSION_ID — continue after completing a CAPTCHA in Live View",
        "/autosubmit on|off|status — control automatic submission (owners and admins)",
        "Project Bezos finds companies, verifies official contact routes, prepares editable drafts and submits after your approval. If a CAPTCHA appears, open the secure Live View, complete it, then send /resume SUBMISSION_ID. Unsupported forms are clearly reported; the bot never bypasses CAPTCHA."
      ].join("\n"), { inline_keyboard: [[{ text: "Open Project Bezos", web_app: { url: miniAppUrl } }]] });
      return NextResponse.json({ ok: true });
    }

    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("Telegram webhook failed", error);
    return NextResponse.json({ error: "Webhook processing failed." }, { status: 500 });
  }
}
