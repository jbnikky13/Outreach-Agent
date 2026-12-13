import { NextResponse } from "next/server";
import { requireWorkspaceAccess } from "../../../../lib/server/workspace-auth";

export const runtime = "nodejs";
const MAX_BATCH_SIZE = 50;

export async function GET(request: Request) {
  const access = await requireWorkspaceAccess(request);
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });
  const { supabase, workspaceId } = access.context;
  const { data, error } = await supabase.from("geo_target_batches")
    .select("id,campaign_id,country_code,country_name,region,city,industry,sample_limit,status,created_at")
    .eq("workspace_id", workspaceId).order("created_at", { ascending: false }).limit(100);
  if (error) {
    console.error("geo batch list failed", error);
    return NextResponse.json({ error: "Could not load geographic batches." }, { status: 500 });
  }
  return NextResponse.json({ batches: data ?? [] }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  const access = await requireWorkspaceAccess(request, ["owner", "admin", "member"]);
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });
  try {
    const body = await request.json();
    const countryCode = typeof body?.countryCode === "string" ? body.countryCode.trim().toUpperCase() : "";
    const countryName = typeof body?.countryName === "string" ? body.countryName.trim() : "";
    const region = typeof body?.region === "string" ? body.region.trim() : "";
    const city = typeof body?.city === "string" ? body.city.trim() : "";
    const industry = typeof body?.industry === "string" ? body.industry.trim() : "";
    const sampleLimit = Number(body?.sampleLimit ?? 25);
    const campaignId = typeof body?.campaignId === "string" && body.campaignId.trim() ? body.campaignId.trim() : null;
    if (!/^[A-Z]{2}$/.test(countryCode) || countryName.length < 2 || countryName.length > 100 ||
        !region || region.length > 120 || industry.length < 2 || industry.length > 160 ||
        !Number.isInteger(sampleLimit) || sampleLimit < 1 || sampleLimit > MAX_BATCH_SIZE) {
      return NextResponse.json({ error: "Provide a country, state/region, industry, and batch size from 1 to 50." }, { status: 400 });
    }
    const { supabase, user, workspaceId } = access.context;
    if (campaignId) {
      const { data: campaign } = await supabase.from("campaigns").select("id")
        .eq("id", campaignId).eq("workspace_id", workspaceId).maybeSingle();
      if (!campaign) return NextResponse.json({ error: "Campaign not found in this workspace." }, { status: 404 });
    }
    const { data, error } = await supabase.from("geo_target_batches").insert({
      workspace_id: workspaceId, campaign_id: campaignId, country_code: countryCode,
      country_name: countryName, region, city: city || null, industry, sample_limit: sampleLimit,
      created_by: user.id, status: "draft"
    }).select("id,campaign_id,country_code,country_name,region,city,industry,sample_limit,status,created_at").single();
    if (error || !data) throw error ?? new Error("Batch insert returned no row.");
    await supabase.from("audit_logs").insert({
      workspace_id: workspaceId, actor_id: user.id, event_type: "geo_target_batch.created",
      entity_type: "geo_target_batch", entity_id: data.id,
      metadata: { country_code: countryCode, region, industry, sample_limit: sampleLimit }
    });
    return NextResponse.json({ batch: data, discoveryStarted: false }, { status: 201 });
  } catch (error) {
    console.error("geo batch create failed", error);
    return NextResponse.json({ error: "Could not create this geographic batch." }, { status: 500 });
  }
}
