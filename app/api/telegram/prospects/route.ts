import { NextResponse } from "next/server";
import { requireWorkspaceAccess } from "../../../../lib/server/workspace-auth";
import { isValidEmailAddress } from "../../../../lib/server/email-validation";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const access = await requireWorkspaceAccess(request, ["owner", "admin", "member"]);
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });
  try {
    const body = await request.json();
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const company = typeof body.company === "string" ? body.company.trim() : "";
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    const campaignId = typeof body.campaignId === "string" ? body.campaignId : "";
    if (!name || name.length > 160) return NextResponse.json({ error: "Prospect name is required and must be 160 characters or fewer." }, { status: 400 });
    if (!isValidEmailAddress(email)) return NextResponse.json({ error: "Enter a valid prospect email address." }, { status: 400 });
    if (!campaignId || !/^[0-9a-f-]{36}$/i.test(campaignId)) return NextResponse.json({ error: "Select a valid campaign." }, { status: 400 });
    if (company.length > 160 || reason.length > 1000) return NextResponse.json({ error: "Prospect details are too long." }, { status: 400 });
    const { supabase, user, workspaceId } = access.context;
    const { data: campaign, error: campaignError } = await supabase.from("campaigns")
      .select("id").eq("id", campaignId).eq("workspace_id", workspaceId).maybeSingle();
    if (campaignError || !campaign) return NextResponse.json({ error: "Campaign not found in this workspace." }, { status: 404 });
    const { data: prospect, error } = await supabase.from("prospects").insert({
      name, company: company || null, email, reason: reason || null,
      campaign_id: campaignId, status: "new", owner_id: user.id, workspace_id: workspaceId
    }).select("id,name,company,email,status,campaign_id,created_at").single();
    if (error || !prospect) {
      console.error("Telegram prospect create failed", error);
      return NextResponse.json({ error: "Could not add this prospect." }, { status: 500 });
    }
    await supabase.from("audit_logs").insert({
      workspace_id: workspaceId, actor_id: user.id, event_type: "prospect.created",
      entity_type: "prospect", entity_id: prospect.id, metadata: { campaign_id: campaignId, email }
    });
    return NextResponse.json({ prospect }, { status: 201 });
  } catch (error) {
    console.error("Telegram prospect create failed", error);
    return NextResponse.json({ error: "Could not add this prospect." }, { status: 500 });
  }
}
