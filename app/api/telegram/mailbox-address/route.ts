import { NextResponse } from "next/server";
import { requireWorkspaceAccess } from "../../../../../lib/server/workspace-auth";
import { decryptMailboxToken } from "../../../../../lib/server/mailbox-crypto";
import { getFreshMailboxAccessToken, verifyMailboxIdentity } from "../../../../../lib/server/mailbox-send";
import type { MailProvider } from "../../../../../lib/server/mailbox-oauth";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const access = await requireWorkspaceAccess(request, ["owner","admin","member"]);
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });
  try {
    const { supabase, user, workspaceId } = access.context;
    const { data: pref } = await supabase.from("user_mailbox_preferences").select("mailbox_id")
      .eq("workspace_id",workspaceId).eq("user_id",user.id).maybeSingle();
    if (!pref?.mailbox_id) return NextResponse.json({ error:"Select a connected mailbox first." },{status:404});
    const { data: mailbox } = await supabase.from("mailboxes").select("id,provider,email,provider_inbox_id,active,revoked_at")
      .eq("id",pref.mailbox_id).eq("workspace_id",workspaceId).eq("connected_by",user.id).maybeSingle();
    if (!mailbox || !mailbox.active || mailbox.revoked_at) return NextResponse.json({error:"Selected mailbox is not active."},{status:409});
    const provider = mailbox.provider as MailProvider;
    const { data: credential } = await supabase.from("mailbox_credentials").select("*")
      .eq("mailbox_id",mailbox.id).eq("workspace_id",workspaceId).eq("user_id",user.id).maybeSingle();
    if (!credential) return NextResponse.json({error:"Mailbox credentials unavailable. Reconnect the mailbox."},{status:409});
    const token = await getFreshMailboxAccessToken(supabase,provider,credential);
    await verifyMailboxIdentity(provider,token,mailbox.provider_inbox_id,mailbox.email);
    let address: Record<string,string> | null = null;
    let source = "";
    if (provider === "outlook") {
      const response = await fetch("https://graph.microsoft.com/v1.0/me?$select=businessAddress", {
        headers:{authorization:"Bearer "+token}, signal:AbortSignal.timeout(8000)
      });
      const data = await response.json();
      if (response.ok && data.businessAddress && typeof data.businessAddress === "object") {
        const a=data.businessAddress;
        const value=[a.street,a.city,a.state,a.postalCode,a.countryOrRegion].filter((x)=>typeof x==="string" && x.trim()).join(", ");
        if(value) { address={postalAddress:value}; source="mailbox_profile"; }
      }
    } else {
      const scopes=Array.isArray(credential.granted_scopes)?credential.granted_scopes:[];
      if (scopes.includes("https://www.googleapis.com/auth/gmail.settings.basic")) {
        const response=await fetch("https://gmail.googleapis.com/gmail/v1/users/me/settings/sendAs",{
          headers:{authorization:"Bearer "+token},signal:AbortSignal.timeout(8000)
        });
        const data=await response.json();
        if(response.ok && Array.isArray(data.sendAs)) {
          const primary=data.sendAs.find((x:any)=>x.isPrimary) ?? data.sendAs[0];
          const signature=typeof primary?.signature==="string"?primary.signature:"";
          const plain=signature.replace(/<[^>]*>/g," ").replace(/&nbsp;/g," ").replace(/&amp;/g,"&").replace(/\s+/g," ").trim();
          const match=plain.match(/(?:address|office|located at)[:\s]+([^;|]{8,180})/i);
          if(match?.[1]) { address={postalAddress:match[1].trim()}; source="mailbox_signature"; }
        }
      }
    }
    return NextResponse.json({ address:address?.postalAddress ?? null, source:source || null,
      message:address ? "Found a possible postal address. Review and edit it before saving." :
      provider==="gmail" ? "No address was available with the current Gmail permissions. A signature lookup requires the optional Gmail settings permission; reconnecting with expanded access has not been initiated." :
      "No business address is available in this Microsoft profile. Enter it manually if needed." });
  } catch(error) {
    console.error("mailbox address lookup failed",error);
    return NextResponse.json({error:"Could not retrieve a mailbox address. You can still enter one manually."},{status:502});
  }
}
