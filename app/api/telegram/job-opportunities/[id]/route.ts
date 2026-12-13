import { NextResponse } from "next/server";
import { requireWorkspaceAccess } from "../../../../../lib/server/workspace-auth";

export const runtime = "nodejs";
type Context = { params: Promise<{ id: string }> };

function officialHttpsUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2000) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.port && url.port !== "443") return null;
    const host = url.hostname.toLowerCase();
    if (host === "localhost" || host.endsWith(".local") || host.endsWith(".localhost") ||
      /^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)) return null;
    return url.toString();
  } catch { return null; }
}

export async function PATCH(request: Request, context: Context) {
  const access = await requireWorkspaceAccess(request, ["owner", "admin", "member"]);
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });
  const { id } = await context.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: "Invalid vacancy ID." }, { status: 400 });
  try {
    const body = await request.json();
    if (body?.action !== "confirm_employer") return NextResponse.json({ error: "Action must be confirm_employer." }, { status: 400 });
    const officialUrl = officialHttpsUrl(body.officialUrl);
    if (!officialUrl) return NextResponse.json({ error: "Enter the public HTTPS URL of the employer's official vacancy or application page." }, { status: 400 });
    const { supabase, workspaceId, user } = access.context;
    const { data: job } = await supabase.from("job_opportunities").select("id,source_url,raw_data")
      .eq("id", id).eq("workspace_id", workspaceId).maybeSingle();
    if (!job) return NextResponse.json({ error: "Vacancy not found." }, { status: 404 });
    const raw = job.raw_data && typeof job.raw_data === "object" ? job.raw_data : {};
    const { data, error } = await supabase.from("job_opportunities").update({
      application_url: officialUrl, verification_status: "employer_verified", provider_active: true,
      raw_data: { ...raw, employerVerification: { method: "user_confirmed", confirmedAt: new Date().toISOString(), officialUrl } },
      updated_at: new Date().toISOString()
    }).eq("id", id).eq("workspace_id", workspaceId)
      .select("id,verification_status,application_url").single();
    if (error || !data) return NextResponse.json({ error: "Could not save employer verification." }, { status: 500 });
    await supabase.from("audit_logs").insert({
      workspace_id: workspaceId, actor_id: user.id, event_type: "project_bezos.job.employer_verified",
      entity_type: "job_opportunity", entity_id: id, metadata: { official_url: officialUrl, source_url: job.source_url }
    });
    return NextResponse.json({ opportunity: data, note: "Recorded as user-confirmed employer verification. This is not an automated employer endorsement." });
  } catch (error) {
    console.error("Project Bezos employer verification failed", error);
    return NextResponse.json({ error: "Could not verify this vacancy." }, { status: 500 });
  }
}
