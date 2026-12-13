import { NextResponse } from "next/server";
import { requireWorkspaceAccess } from "../../../../../lib/server/workspace-auth";

export const runtime = "nodejs";

function clean(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const access = await requireWorkspaceAccess(request, ["owner", "admin", "member"]);
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });
  const { id } = await context.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: "Invalid profile ID." }, { status: 400 });
  try {
    const body = await request.json();
    const patch: Record<string, unknown> = {};
    if ("name" in body) patch.name = clean(body.name, 100);
    if ("senderEmail" in body) {
      const email = clean(body.senderEmail, 320).toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return NextResponse.json({ error: "Enter a valid sender email." }, { status: 400 });
      patch.sender_email = email;
    }
    if ("postalAddress" in body) patch.postal_address = clean(body.postalAddress, 1000) || null;
    if ("personnelName" in body) patch.personnel_name = clean(body.personnelName, 160) || null;
    if ("inquiryMessage" in body) patch.inquiry_message = clean(body.inquiryMessage, 5000);
    if ("isDefault" in body) patch.is_default = body.isDefault === true;
    if ("addressSource" in body) patch.address_source = ["manual","mailbox_profile","mailbox_signature"].includes(body.addressSource) ? body.addressSource : "manual";
    patch.updated_at = new Date().toISOString();
    if (!Object.keys(patch).length) return NextResponse.json({ error: "No profile changes supplied." }, { status: 400 });
    const { supabase, user, workspaceId } = access.context;
    if (patch.is_default === true) {
      const { error: clearError } = await supabase.from("contact_profiles").update({ is_default: false })
        .eq("workspace_id", workspaceId).eq("is_default", true).neq("id", id);
      if (clearError) throw clearError;
    }
    const { data, error } = await supabase.from("contact_profiles").update(patch)
      .eq("id", id).eq("workspace_id", workspaceId)
      .select("id,name,sender_email,postal_address,personnel_name,inquiry_message,address_source,source_mailbox_id,is_default,created_at,updated_at").maybeSingle();
    if (error) throw error;
    if (!data) return NextResponse.json({ error: "Contact profile not found." }, { status: 404 });
    await supabase.from("audit_logs").insert({
      workspace_id: workspaceId, actor_id: user.id, event_type: "contact_profile.updated",
      entity_type: "contact_profile", entity_id: id, metadata: { fields: Object.keys(patch) }
    });
    return NextResponse.json({ profile: data });
  } catch (error) {
    console.error("contact profile update failed", error);
    return NextResponse.json({ error: "Could not update this contact profile." }, { status: 500 });
  }
}

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  const access = await requireWorkspaceAccess(request, ["owner", "admin", "member"]);
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });
  const { id } = await context.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: "Invalid profile ID." }, { status: 400 });
  const { supabase, user, workspaceId } = access.context;
  const { error } = await supabase.from("contact_profiles").delete().eq("id", id).eq("workspace_id", workspaceId);
  if (error) {
    console.error("contact profile delete failed", error);
    return NextResponse.json({ error: "Could not delete this contact profile." }, { status: 500 });
  }
  await supabase.from("audit_logs").insert({
    workspace_id: workspaceId, actor_id: user.id, event_type: "contact_profile.deleted",
    entity_type: "contact_profile", entity_id: id, metadata: {}
  });
  return NextResponse.json({ success: true });
}
