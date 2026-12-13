import { NextResponse } from "next/server";
import { requireWorkspaceAccess } from "../../../../lib/server/workspace-auth";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const access = await requireWorkspaceAccess(request, ["owner", "admin", "member"]);
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });
  try {
    const body = await request.json();
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const topic = typeof body.topic === "string" ? body.topic.trim() : "";
    const goal = typeof body.goal === "string" ? body.goal.trim() : "";
    const audience = typeof body.audience === "string" ? body.audience.trim() : "";
    if (!name || name.length > 120) return NextResponse.json({ error: "Campaign name is required and must be 120 characters or fewer." }, { status: 400 });
    if (topic.length > 240 || goal.length > 1000 || audience.length > 500) {
      return NextResponse.json({ error: "Campaign details are too long." }, { status: 400 });
    }
    const { supabase, user, workspaceId } = access.context;
    const { data: campaign, error } = await supabase.from("campaigns").insert({
      name, topic: topic || null, goal: goal || null, audience: audience || null,
      status: "draft", owner_id: user.id, workspace_id: workspaceId
    }).select("id,name,topic,goal,audience,status,created_at").single();
    if (error || !campaign) {
      console.error("Telegram campaign create failed", error);
      return NextResponse.json({ error: "Could not create this campaign." }, { status: 500 });
    }
    await supabase.from("audit_logs").insert({
      workspace_id: workspaceId, actor_id: user.id, event_type: "campaign.created",
      entity_type: "campaign", entity_id: campaign.id, metadata: { name: campaign.name }
    });
    return NextResponse.json({ campaign }, { status: 201 });
  } catch (error) {
    console.error("Telegram campaign create failed", error);
    return NextResponse.json({ error: "Could not create this campaign." }, { status: 500 });
  }
}
