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

  const api = async (method: string) => {
    const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, { cache: "no-store" });
    const body = await response.json().catch(() => ({}));
    return { httpStatus: response.status, ...(body && typeof body === "object" ? body : {}) };
  };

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
