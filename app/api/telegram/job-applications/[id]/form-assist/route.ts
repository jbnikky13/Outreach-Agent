import { createHash, randomBytes } from "node:crypto";
import { isIP } from "node:net";
import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { requireWorkspaceAccess } from "../../../../../../lib/server/workspace-auth";

export const runtime = "nodejs";
type Context = { params: Promise<{ id: string }> };

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error("Missing " + name);
  return value;
}

function safeTarget(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2000) return null;
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    if (url.protocol !== "https:" || url.username || url.password || url.port && url.port !== "443") return null;
    const family = isIP(host);
    if (family === 4) {
      const p = host.split(".").map(Number);
      if (p[0] === 0 || p[0] === 10 || p[0] === 127 || p[0] === 169 && p[1] === 254 ||
        p[0] === 172 && p[1] >= 16 && p[1] <= 31 || p[0] === 192 && p[1] === 168 || p[0] >= 224) return null;
    }
    if (family === 6 || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return null;
    return url.toString();
  } catch { return null; }
}

export async function POST(request: Request, context: Context) {
  const { id } = await context.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: "Invalid application ID." }, { status: 400 });
  try {
    const body = await request.json();
    if (body?.action === "prepare") {
      const access = await requireWorkspaceAccess(request, ["owner", "admin", "member"]);
      if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });
      const { supabase, workspaceId, user } = access.context;
      const targetUrl = safeTarget(body.targetUrl);
      if (!targetUrl) return NextResponse.json({ error: "Enter a public HTTPS application-form URL. Local/private addresses are not supported." }, { status: 400 });
      const { data: application } = await supabase.from("job_applications")
        .select("id,status,current_version,approved_version_id,approved_version_hash,candidate_profile_id,opportunity_id")
        .eq("id", id).eq("workspace_id", workspaceId).maybeSingle();
      if (!application || application.status !== "approved" || !application.approved_version_id || !application.approved_version_hash) {
        return NextResponse.json({ error: "Approve the exact current application draft before preparing form filling." }, { status: 409 });
      }
      const { data: opportunity } = await supabase.from("job_opportunities")
        .select("id,verification_status,application_url")
        .eq("id", application.opportunity_id).eq("workspace_id", workspaceId).maybeSingle();
      if (!opportunity || opportunity.verification_status !== "employer_verified" || !opportunity.application_url) {
        return NextResponse.json({ error: "First open and confirm the vacancy on the employer's official careers page, then save that URL as employer-verified." }, { status: 409 });
      }
      if (new URL(targetUrl).origin !== new URL(opportunity.application_url).origin) {
        return NextResponse.json({ error: "The form-fill destination must stay on the employer origin you verified." }, { status: 400 });
      }
      const { data: version } = await supabase.from("application_versions").select("id,version_no,content_hash")
        .eq("id", application.approved_version_id).eq("application_id", id).eq("workspace_id", workspaceId).maybeSingle();
      if (!version || version.version_no !== application.current_version || version.content_hash !== application.approved_version_hash) {
        return NextResponse.json({ error: "The approved version is stale. Review and approve the latest draft again." }, { status: 409 });
      }
      const token = randomBytes(32).toString("base64url");
      const tokenHash = createHash("sha256").update(token).digest("hex");
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();
      const { error } = await supabase.from("application_form_sessions").insert({
        workspace_id: workspaceId, application_id: id, version_id: version.id,
        target_url: targetUrl, token_hash: tokenHash, expires_at: expiresAt, created_by: user.id
      });
      if (error) {
        console.error("Project Bezos form session create failed", error);
        return NextResponse.json({ error: "Could not prepare a one-time form-fill session." }, { status: 500 });
      }
      return NextResponse.json({
        token, applicationId: id, targetUrl, expiresAt,
        versionHash: version.content_hash,
        message: "One-time browser fill token created. It expires in 15 minutes and can be used once. It fills supported fields only and never submits the form."
      });
    }

    if (body?.action === "redeem") {
      const token = typeof body.token === "string" ? body.token : "";
      const currentUrl = safeTarget(body.currentUrl);
      if (token.length < 32 || token.length > 128 || !currentUrl) return NextResponse.json({ error: "Invalid or expired form-fill token." }, { status: 400 });
      const supabase = createClient(required("SUPABASE_URL"), required("SUPABASE_SERVICE_ROLE_KEY"), {
        auth: { autoRefreshToken: false, persistSession: false }
      });
      const tokenHash = createHash("sha256").update(token).digest("hex");
      const now = new Date().toISOString();
      const { data: session } = await supabase.from("application_form_sessions").select("*")
        .eq("application_id", id).eq("token_hash", tokenHash).is("consumed_at", null).gt("expires_at", now).maybeSingle();
      if (!session) return NextResponse.json({ error: "This token is invalid, expired, or already used." }, { status: 410 });
      const target = new URL(session.target_url);
      const actual = new URL(currentUrl);
      if (target.origin !== actual.origin) return NextResponse.json({ error: "The active browser tab does not match the approved form website." }, { status: 403 });

      const { data: application } = await supabase.from("job_applications").select("id,status,current_version,approved_version_id,approved_version_hash,candidate_profile_id,workspace_id")
        .eq("id", id).eq("workspace_id", session.workspace_id).maybeSingle();
      if (!application || application.status !== "approved" || application.approved_version_id !== session.version_id) {
        return NextResponse.json({ error: "The application approval is no longer valid. Review and approve the latest version again." }, { status: 409 });
      }
      const [{ data: version }, { data: candidate }] = await Promise.all([
        supabase.from("application_versions").select("id,version_no,content,content_hash")
          .eq("id", session.version_id).eq("application_id", id).eq("workspace_id", session.workspace_id).maybeSingle(),
        supabase.from("candidate_profiles").select("full_name,email,phone,location,professional_title,professional_summary,skills,certifications,education,work_history,portfolio_url,linkedin_url,github_url")
          .eq("id", application.candidate_profile_id).eq("workspace_id", session.workspace_id).maybeSingle()
      ]);
      if (!version || !candidate || version.version_no !== application.current_version ||
        version.content_hash !== application.approved_version_hash) {
        return NextResponse.json({ error: "Approved application details could not be verified." }, { status: 409 });
      }
      const { data: consumed } = await supabase.from("application_form_sessions").update({ consumed_at: now })
        .eq("id", session.id).is("consumed_at", null).select("id").maybeSingle();
      if (!consumed) return NextResponse.json({ error: "This one-time token has already been used." }, { status: 410 });
      return NextResponse.json({
        applicationId: id, versionHash: version.content_hash,
        candidate, draft: version.content,
        notice: "This payload is for the approved version only. The extension must fill supported fields and must never submit the form."
      }, { headers: { "Cache-Control": "no-store" } });
    }
    return NextResponse.json({ error: "Action must be prepare or redeem." }, { status: 400 });
  } catch (error) {
    console.error("Project Bezos form assist failed", error);
    return NextResponse.json({ error: "Could not prepare browser-assisted form filling." }, { status: 500 });
  }
}
