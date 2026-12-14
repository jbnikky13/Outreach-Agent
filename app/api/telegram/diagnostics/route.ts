import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function matches(left: string, right: string) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const supplied = url.searchParams.get("key") ?? "";
  const expected = process.env.TELEGRAM_DIAGNOSTICS_ACCESS ?? "";
  if (expected.length < 32 || !matches(supplied, expected)) {
    return NextResponse.json({ error: "Not found." }, { status: 404 });
  }

  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return NextResponse.json({ error: "Telegram bot token is not configured." }, { status: 503 });

  const api = async (method: string, body?: Record<string, unknown>) => {
    const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: body ? "POST" : "GET", cache: "no-store",
      ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {})
    });
    const payload = await response.json().catch(() => ({}));
    return { httpStatus: response.status, ...(payload && typeof payload === "object" ? payload : {}) };
  };

  const action = url.searchParams.get("action");
  let repair: Record<string, unknown> | null = null;
  if (action === "repair") {
    const base = process.env.APP_BASE_URL?.trim();
    const webhookSecret = process.env.TELEGRAM_WEBHOOK_SECRET?.trim();
    if (!base || !webhookSecret || webhookSecret.length < 32) {
      return NextResponse.json({ error: "Production app URL or Telegram webhook secret is not configured." }, { status: 503 });
    }
    const baseUrl = new URL(base);
    if (baseUrl.protocol !== "https:") return NextResponse.json({ error: "APP_BASE_URL must use HTTPS." }, { status: 503 });
    const webhookUrl = new URL("/api/telegram/webhook", baseUrl).toString();
    const miniAppUrl = new URL("/mini-app/project-bezos", baseUrl).toString();
    const [webhookSet, menuSet, commandsSet] = await Promise.all([
      api("setWebhook", { url: webhookUrl, secret_token: webhookSecret, allowed_updates: ["message", "callback_query"], drop_pending_updates: false }),
      api("setChatMenuButton", { menu_button: { type: "web_app", text: "Project Bezos", web_app: { url: miniAppUrl } } }),
      api("setMyCommands", { commands: [
        { command: "start", description: "Open Project Bezos" },
        { command: "jobs", description: "Open job discovery and applications" },
        { command: "help", description: "Show Project Bezos commands" }
      ] })
    ]);
    repair = { webhook: webhookSet, menuButton: menuSet, commands: commandsSet };
    const allOk = [webhookSet, menuSet, commandsSet].every((result) => (result as { ok?: boolean }).ok === true);
    if (!allOk) {
      return NextResponse.json({ repair, error: "Telegram rejected one or more configuration updates." }, { status: 502 });
    }
  }

  const [identity, webhook, menu] = await Promise.all([
    api("getMe"),
    api("getWebhookInfo"),
    api("getChatMenuButton")
  ]);

  const identityResult = identity as { ok?: boolean; result?: { id?: number; username?: string; first_name?: string }; description?: string };
  const webhookResult = webhook as { ok?: boolean; result?: { url?: string; has_custom_certificate?: boolean; pending_update_count?: number; ip_address?: string; last_error_date?: number; last_error_message?: string; max_connections?: number; allowed_updates?: string[] }; description?: string };
  const menuResult = menu as { ok?: boolean; result?: { type?: string; text?: string; web_app?: { url?: string } }; description?: string };

  return NextResponse.json({
    checkedAt: new Date().toISOString(),
    ...(repair ? { repair } : {}),
    deployment: {
      vercelUrl: process.env.VERCEL_URL ?? null,
      appBaseUrl: process.env.APP_BASE_URL ?? null
    },
    bot: identityResult.ok ? {
      ok: true,
      id: identityResult.result?.id ?? null,
      username: identityResult.result?.username ?? null,
      firstName: identityResult.result?.first_name ?? null
    } : { ok: false, description: identityResult.description ?? "getMe failed" },
    webhook: webhookResult.ok ? {
      ok: true,
      url: webhookResult.result?.url ?? "",
      pendingUpdateCount: webhookResult.result?.pending_update_count ?? 0,
      lastErrorDate: webhookResult.result?.last_error_date ?? null,
      lastErrorMessage: webhookResult.result?.last_error_message ?? null,
      maxConnections: webhookResult.result?.max_connections ?? null,
      allowedUpdates: webhookResult.result?.allowed_updates ?? null
    } : { ok: false, description: webhookResult.description ?? "getWebhookInfo failed" },
    defaultMenuButton: menuResult.ok ? menuResult.result ?? null : {
      ok: false,
      description: menuResult.description ?? "getChatMenuButton failed"
    }
  }, { headers: { "cache-control": "no-store, max-age=0" } });
}

// Rebuild preview after the diagnostics key was provisioned.
