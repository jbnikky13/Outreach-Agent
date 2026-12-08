import { NextResponse } from "next/server";
import { requireWorkspaceAccess } from "../../../../lib/server/workspace-auth";

export const runtime = "nodejs";

function clean(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

export async function GET(request: Request) {
  const access = await requireWorkspaceAccess(request);
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });
  const { supabase, workspaceId } = access.context;
  const { data, error } = await supabase.from("contact_profiles")
    .select("id,name,sender_email,postal_address,personnel_name,inquiry_message,address_source,source_mailbox_id,is_default,created_at,updated_at")
    .eq("workspace_id", workspaceId).order("is_default", { ascending: false }).order("created_at", { ascending: false });
  if (error) {
    console.error("contact profile list failed", error);
    return NextResponse.json({ error: "Could not load contact profiles." }, { status: 500 });
  }
  return NextResponse.json({ profiles: data ?? [] }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  const access = await requireWorkspaceAccess(request, ["owner", "admin", "member"]);
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });
  try {
    const body = await request.json();
    const name = clean(body?.name, 100);
    const senderEmail = clean(body?.senderEmail, 320).toLowerCase();
    const postalAddress = clean(body?.postalAddress, 1000);
    const personnelName = clean(body?.personnelName, 160);
    const inquiryMessage = clean(body?.inquiryMessage, 5000);
    const isDefault = body?.isDefault === true;
    if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(senderEmail)) {
      return NextResponse.json({ error: "A profile name and valid sender email are required." }, { status: 400 });
    }
    const { supabase, user, workspaceId } = access.context;
    const sourceMailboxId = typeof body?.sourceMailboxId === "string" && body.sourceMailboxId.trim()
      ? body.sourceMailboxId.trim() : null;
    if (sourceMailboxId) {
      if (!/^[0-9a-f-]{36}$/i.test(sourceMailboxId)) {
        return NextResponse.json({ error: "Invalid source mailbox." }, { status: 400 });
      }
      const { data: sourceMailbox } = await supabase.from("mailboxes").select("id")
        .eq("id", sourceMailboxId).eq("workspace_id", workspaceId)
        .eq("connected_by", user.id).eq("active", true).maybeSingle();
      if (!sourceMailbox) return NextResponse.json({ error: "Source mailbox is not active in your account." }, { status: 400 });
    }
    if (isDefault) {
      const { error: clearError } = await supabase.from("contact_profiles")
        .update({ is_default: false }).eq("workspace_id", workspaceId).eq("is_default", true);
      if (clearError) throw clearError;
    }
    const { data, error } = await supabase.from("contact_profiles").insert({
      workspace_id: workspaceId, created_by: user.id, name, sender_email: senderEmail,
      postal_address: postalAddress || null, personnel_name: personnelName || null,
      inquiry_message: inquiryMessage, is_default: isDefault,
      address_source: body?.addressSource === "mailbox_profile" || body?.addressSource === "mailbox_signature" ? body.addressSource : "manual",
      source_mailbox_id: sourceMailboxId
    }).select("id,name,sender_email,postal_address,personnel_name,inquiry_message,address_source,source_mailbox_id,is_default,created_at,updated_at").single();
    if (error || !data) throw error ?? new Error("Profile insert returned no row.");
    await supabase.from("audit_logs").insert({
      workspace_id: workspaceId, actor_id: user.id, event_type: "contact_profile.created",
      entity_type: "contact_profile", entity_id: data.id, metadata: { name: data.name, sender_email: data.sender_email }
    });
    return NextResponse.json({ profile: data }, { status: 201 });
  } catch (error) {
    console.error("contact profile create failed", error);
    return NextResponse.json({ error: "Could not save this contact profile." }, { status: 500 });
  }
}
