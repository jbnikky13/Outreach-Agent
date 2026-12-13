import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { requireWorkspaceAccess } from "../../../../../lib/server/workspace-auth";
import { notifyApplicationReview } from "../../../../../lib/server/project-bezos-notifications";

export const runtime = "nodejs";

type Context = { params: Promise<{ id: string }> };

function cleanContent(input: any) {
  const answers = Array.isArray(input?.formAnswers) ? input.formAnswers.slice(0, 60).map((item: any) => ({
    question: typeof item?.question === "string" ? item.question.slice(0, 500) : "",
    answer: typeof item?.answer === "string" ? item.answer.slice(0, 5000) : "",
    basis: typeof item?.basis === "string" ? item.basis.slice(0, 1000) : "",
    confidence: ["high", "medium", "low", "missing"].includes(item?.confidence) ? item.confidence : "low"
  })) : [];
  return {
    coverLetter: typeof input?.coverLetter === "string" ? input.coverLetter.slice(0, 12000) : "",
    emailSubject: typeof input?.emailSubject === "string" ? input.emailSubject.slice(0, 300) : "",
    emailBody: typeof input?.emailBody === "string" ? input.emailBody.slice(0, 12000) : "",
    formAnswers: answers,
    missingInformation: Array.isArray(input?.missingInformation) ? input.missingInformation.filter((v: unknown) => typeof v === "string").slice(0, 40).map((v: string) => v.slice(0, 500)) : [],
    factualBasis: Array.isArray(input?.factualBasis) ? input.factualBasis.filter((v: unknown) => typeof v === "string").slice(0, 40).map((v: string) => v.slice(0, 500)) : [],
    generatedAt: new Date().toISOString()
  };
}

export async function GET(request: Request, context: Context) {
  const access = await requireWorkspaceAccess(request);
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });
  const { id } = await context.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: "Invalid application ID." }, { status: 400 });
  const { data, error } = await access.context.supabase.from("job_applications")
    .select("id,status,current_version,approved_version_id,approved_version_hash,created_at,updated_at,job_opportunities(*),application_versions(*)")
    .eq("id", id).eq("workspace_id", access.context.workspaceId).maybeSingle();
  if (error || !data) return NextResponse.json({ error: "Application not found." }, { status: 404 });
  return NextResponse.json({ application: data }, { headers: { "Cache-Control": "no-store" } });
}

export async function PATCH(request: Request, context: Context) {
  const access = await requireWorkspaceAccess(request, ["owner", "admin", "member"]);
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });
  const { id } = await context.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: "Invalid application ID." }, { status: 400 });
  const { supabase, workspaceId, user } = access.context;
  try {
    const body = await request.json();
    const action = body?.action;
    const { data: application } = await supabase.from("job_applications").select("*")
      .eq("id", id).eq("workspace_id", workspaceId).maybeSingle();
    if (!application) return NextResponse.json({ error: "Application not found." }, { status: 404 });
    if (["submitted", "submission_failed"].includes(application.status)) {
      return NextResponse.json({ error: "A submitted application cannot be edited or re-approved here." }, { status: 409 });
    }

    if (action === "edit") {
      const expectedVersion = Number(body.expectedVersion);
      if (expectedVersion !== application.current_version || !["needs_review", "changes_requested", "rejected", "approved"].includes(application.status)) {
        return NextResponse.json({ error: "This draft has changed. Refresh before editing." }, { status: 409 });
      }
      const content = cleanContent(body.content);
      if (!content.coverLetter.trim()) return NextResponse.json({ error: "A cover letter is required for this draft." }, { status: 400 });
      const hash = createHash("sha256").update(JSON.stringify(content)).digest("hex");
      const nextVersion = application.current_version + 1;
      const { data: version, error: versionError } = await supabase.from("application_versions").insert({
        workspace_id: workspaceId, application_id: id, version_no: nextVersion,
        content, content_hash: hash, status: "needs_review", created_by: user.id
      }).select("id,version_no,content,content_hash,status,created_at").single();
      if (versionError || !version) return NextResponse.json({ error: "Could not save a new draft version." }, { status: 409 });
      const { data: updated, error: updateError } = await supabase.from("job_applications").update({
        current_version: nextVersion, status: "needs_review", approved_version_id: null,
        approved_version_hash: null, updated_at: new Date().toISOString()
      }).eq("id", id).eq("workspace_id", workspaceId).eq("current_version", expectedVersion)
        .select("id,status,current_version").maybeSingle();
      if (updateError || !updated) {
        await supabase.from("application_versions").delete().eq("id", version.id).eq("workspace_id", workspaceId);
        return NextResponse.json({ error: "Another edit was saved first. Refresh and try again." }, { status: 409 });
      }
      await supabase.from("application_versions").update({ status: "superseded" })
        .eq("application_id", id).eq("workspace_id", workspaceId).neq("id", version.id).neq("status", "superseded");
      await supabase.from("audit_logs").insert({
        workspace_id: workspaceId, actor_id: user.id, event_type: "project_bezos.application.edited",
        entity_type: "job_application", entity_id: id, metadata: { version: nextVersion, content_hash: hash }
      });
      const [{ data: opportunity }] = await Promise.all([
        supabase.from("job_opportunities").select("title,company_name,source_url,match_score").eq("id", application.opportunity_id).eq("workspace_id", workspaceId).maybeSingle()
      ]);
      if (opportunity) await notifyApplicationReview({
        supabase, workspaceId, userId: user.id, applicationId: id, versionId: version.id,
        versionHash: hash, title: opportunity.title, company: opportunity.company_name,
        score: opportunity.match_score, sourceUrl: opportunity.source_url
      });
      return NextResponse.json({ application: updated, version });
    }

    if (action === "approve") {
      const versionId = String(body.versionId ?? "");
      const hash = String(body.contentHash ?? "");
      if (!/^[0-9a-f-]{36}$/i.test(versionId) || !/^[0-9a-f]{64}$/i.test(hash)) {
        return NextResponse.json({ error: "Exact draft version and content hash are required." }, { status: 400 });
      }
      const { data: version } = await supabase.from("application_versions").select("id,version_no,content_hash")
        .eq("id", versionId).eq("application_id", id).eq("workspace_id", workspaceId).maybeSingle();
      if (!version || version.version_no !== application.current_version || version.content_hash !== hash) {
        return NextResponse.json({ error: "This approval refers to an old or changed draft. Refresh and review the latest version." }, { status: 409 });
      }
      const { data: approved, error } = await supabase.rpc("approve_job_application_version", {
        p_application_id: id, p_version_id: versionId, p_content_hash: hash, p_actor_id: user.id
      });
      if (error || approved !== true) return NextResponse.json({ error: "Approval failed because the draft is no longer current." }, { status: 409 });
      await supabase.from("audit_logs").insert({
        workspace_id: workspaceId, actor_id: user.id, event_type: "project_bezos.application.approved",
        entity_type: "job_application", entity_id: id, metadata: { version_id: versionId, content_hash: hash }
      });
      return NextResponse.json({ approved: true, applicationId: id, versionId, contentHash: hash, submissionEnabled: false });
    }

    if (action === "reject") {
      if (Number(body.expectedVersion) !== application.current_version || !["needs_review", "changes_requested"].includes(application.status)) {
        return NextResponse.json({ error: "This draft is no longer awaiting review." }, { status: 409 });
      }
      const { data: rejected } = await supabase.from("job_applications").update({
        status: "rejected", approved_version_id: null, approved_version_hash: null, updated_at: new Date().toISOString()
      }).eq("id", id).eq("workspace_id", workspaceId).eq("current_version", application.current_version)
        .in("status", ["needs_review", "changes_requested"]).select("id,status").maybeSingle();
      if (!rejected) return NextResponse.json({ error: "The application status changed. Refresh and try again." }, { status: 409 });
      await supabase.from("application_versions").update({ status: "rejected" })
        .eq("application_id", id).eq("workspace_id", workspaceId).eq("version_no", application.current_version);
      await supabase.from("audit_logs").insert({
        workspace_id: workspaceId, actor_id: user.id, event_type: "project_bezos.application.rejected",
        entity_type: "job_application", entity_id: id, metadata: { version: application.current_version }
      });
      return NextResponse.json({ application: rejected });
    }
    return NextResponse.json({ error: "Action must be edit, approve, or reject." }, { status: 400 });
  } catch (error) {
    console.error("Project Bezos application update failed", error);
    return NextResponse.json({ error: "Could not update this application." }, { status: 500 });
  }
}
