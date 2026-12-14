import { NextResponse } from "next/server";
import { createHash, timingSafeEqual } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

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
  if (!response.ok) throw new Error("Telegram sendMessage failed: " + response.status);
}

async function researchCompanies(supabase: any, workspaceId: string, userId: string, query: string): Promise<{ companies: any[]; sources: string[] }> {
  const apiKey = required("GEMINI_API_KEY");
  const prompt = [
    "Research companies relevant to this business-development search using current public web sources.",
    "Return JSON only with shape {companies:[{company_name,website,industry,headquarters,description,contact_email,contact_page_url,contact_channels}]}",
    "Return up to 5 companies. Use official company domains and official contact channels when possible.",
    "Do not invent emails, phone numbers, addresses, executives, or URLs. Use null when unverified.",
    "Do not claim a company is seeking partnerships unless a source explicitly supports that.",
    "Search query: " + query
  ].join("\n");
  const response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=" + encodeURIComponent(apiKey), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      tools: [{ google_search: {} }],
      generationConfig: { temperature: 0.2, responseMimeType: "application/json" }
    })
  });
  const payload = await response.json();
  if (!response.ok) throw new Error("Company research provider failed (" + response.status + ")");
  const raw = payload?.candidates?.[0]?.content?.parts?.map((p: any) => p.text || "").join("\n");
  if (typeof raw !== "string") throw new Error("Company research returned no structured result.");
  const parsed = JSON.parse(raw);
  const grounding = payload?.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
  const sources = grounding.map((chunk: any) => chunk.web?.uri).filter((url: unknown): url is string => typeof url === "string" && url.startsWith("https://"));
  const rows = Array.isArray(parsed.companies) ? parsed.companies.slice(0, 5) : [];
  const saved: any[] = [];
  for (const company of rows) {
    if (typeof company.company_name !== "string" || !company.company_name.trim()) continue;
    const website = typeof company.website === "string" && company.website.startsWith("https://") ? company.website : null;
    const contactPage = typeof company.contact_page_url === "string" && company.contact_page_url.startsWith("https://") ? company.contact_page_url : null;
    const { data, error } = await supabase.from("company_research").insert({
      workspace_id: workspaceId,
      company_name: company.company_name.trim().slice(0, 200),
      website,
      industry: typeof company.industry === "string" ? company.industry.slice(0, 200) : null,
      headquarters: typeof company.headquarters === "string" ? company.headquarters.slice(0, 200) : null,
      description: typeof company.description === "string" ? company.description.slice(0, 1200) : null,
      contact_email: typeof company.contact_email === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(company.contact_email) ? company.contact_email : null,
      contact_page_url: contactPage,
      contact_channels: company.contact_channels && typeof company.contact_channels === "object" ? company.contact_channels : {},
      source_urls: sources,
      research_status: "needs_review",
      research_query: query.slice(0, 500),
      created_by: userId
    }).select("id,company_name,website,industry,contact_email,contact_page_url,research_status").single();
    if (!error && data) saved.push(data);
  }
  return { companies: saved, sources };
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
      const callbackMatch = callback.data.match(/^pba:([are]):([0-9a-f-]{36}):([0-9a-f]{12})$/i);
      const callbackSupabase = createClient(required("SUPABASE_URL"), required("SUPABASE_SERVICE_ROLE_KEY"), {
        auth: { autoRefreshToken: false, persistSession: false }
      });
      const answer = async (messageText: string) => {
        await fetch("https://api.telegram.org/bot" + required("TELEGRAM_BOT_TOKEN") + "/answerCallbackQuery", {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ callback_query_id: callback.id, text: messageText, show_alert: true })
        });
      };
      if (!callbackMatch) {
        await answer("This review action is invalid.");
        return NextResponse.json({ ok: true });
      }
      const [, action, applicationId, hashPrefix] = callbackMatch;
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
      const miniAppUrl = new URL("/mini-app/project-bezos/applications?id=" + encodeURIComponent(applicationId), appBaseUrl(request)).toString();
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
      const miniAppUrl = new URL("/mini-app/project-bezos", appBaseUrl(request)).toString();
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

    if (text === "/help" || text === "/help@OutreachAgentz_bot") {
      const miniAppUrl = new URL("/mini-app/project-bezos", appBaseUrl(request)).toString();
      await reply(chatId, [
        "Project Bezos — job application workspace",
        "/start — open Project Bezos",
        "/jobs — open vacancy discovery and application review",
        "/help — show these commands",
        "Project Bezos discovers vacancies, matches them to your preferences, prepares application drafts and sends them for your review. Nothing is submitted without your explicit approval."
      ].join("\n"), { inline_keyboard: [[{ text: "Open Project Bezos", web_app: { url: miniAppUrl } }]] });
      return NextResponse.json({ ok: true });
    }

    if (text === "/jobs" || text === "/jobs@OutreachAgentz_bot") {
      const jobsUrl = new URL("/mini-app/project-bezos/applications", appBaseUrl(request)).toString();
      await reply(chatId, "Open Project Bezos to discover vacancies, review matches and manage application drafts.", {
        inline_keyboard: [[{ text: "Open job workspace", web_app: { url: jobsUrl } }]]
      });
      return NextResponse.json({ ok: true });
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("Telegram webhook failed", error);
    return NextResponse.json({ error: "Webhook processing failed." }, { status: 500 });
  }
}
