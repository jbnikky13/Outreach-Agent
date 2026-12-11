import { NextResponse } from "next/server";
import { requireWorkspaceAccess } from "../../../../lib/server/workspace-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type TelegramApiResult<T> =
  | { ok: true; result: T }
  | { ok: false; error_code?: number; description?: string };

type TelegramBot = {
  id: number;
  is_bot: boolean;
  first_name: string;
  username?: string;
};

type TelegramWebhookInfo = {
  url: string;
  has_custom_certificate: boolean;
  pending_update_count: number;
  last_error_date?: number;
  last_error_message?: string;
  max_connections?: number;
  allowed_updates?: string[];
};

function response(body: unknown, status = 200) {
  const result = NextResponse.json(body, { status });
  result.headers.set("Cache-Control", "no-store, max-age=0");
  result.headers.set("Pragma", "no-cache");
  return result;
}

async function telegramCall<T>(token: string, method: "getMe" | "getWebhookInfo"): Promise<TelegramApiResult<T>> {
  try {
    const result = await fetch("https://api.telegram.org/bot" + token + "/" + method, {
      method: "GET",
      cache: "no-store",
      signal: AbortSignal.timeout(8_000)
    });
    const payload = await result.json().catch(() => null) as TelegramApiResult<T> | null;
    if (!result.ok || !payload || payload.ok !== true) {
      return {
        ok: false,
        error_code: payload && "error_code" in payload ? payload.error_code : result.status,
        description: payload && "description" in payload ? payload.description : "Telegram API request failed."
      };
    }
    return payload;
  } catch (error) {
    return {
      ok: false,
      description: error instanceof Error && error.name === "TimeoutError"
        ? "Telegram API request timed out."
        : "Could not reach the Telegram API."
    };
  }
}

/**
 * Staging-only Telegram diagnostics. Requires an authenticated workspace
 * owner/admin. The bot token is used server-side and is never returned.
 */
export async function GET(request: Request) {
  // Preview deployments are used as staging. Production intentionally returns
  // 404 so this diagnostic surface cannot be used against the live bot.
  if (process.env.VERCEL_ENV !== "preview") return response({ error: "Not found." }, 404);

  const access = await requireWorkspaceAccess(request, ["owner", "admin"]);
  if (!access.ok) return response({ error: access.error }, access.status);

  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) {
    return response({
      healthy: false,
      tokenCheck: { ok: false, error: "TELEGRAM_BOT_TOKEN is not configured in this staging environment." },
      webhookCheck: { ok: false, error: "Skipped because the bot token is unavailable." }
    }, 503);
  }

  // A malformed value often causes Telegram to answer with HTTP 404. Check
  // its shape first so a missing/copied-wrong secret is immediately visible.
  if (!/^\d{5,}:[A-Za-z0-9_-]{20,}$/.test(token)) {
    return response({
      healthy: false,
      tokenCheck: { ok: false, error: "The configured token does not match Telegram's expected bot-token format." },
      webhookCheck: { ok: false, error: "Skipped because the configured token format is invalid." }
    }, 200);
  }

  const me = await telegramCall<TelegramBot>(token, "getMe");
  if (!me.ok) {
    return response({
      healthy: false,
      tokenCheck: {
        ok: false,
        errorCode: me.error_code ?? null,
        error: me.description ?? "Telegram rejected the bot token."
      },
      webhookCheck: { ok: false, error: "Skipped because getMe did not validate the bot token." }
    });
  }

  const webhook = await telegramCall<TelegramWebhookInfo>(token, "getWebhookInfo");
  return response({
    healthy: webhook.ok,
    tokenCheck: {
      ok: true,
      bot: {
        id: me.result.id,
        username: me.result.username ?? null,
        firstName: me.result.first_name,
        isBot: me.result.is_bot
      }
    },
    webhookCheck: webhook.ok
      ? {
          ok: true,
          configured: Boolean(webhook.result.url),
          pendingUpdateCount: webhook.result.pending_update_count,
          lastErrorDate: webhook.result.last_error_date ?? null,
          lastErrorMessage: webhook.result.last_error_message ?? null,
          maxConnections: webhook.result.max_connections ?? null,
          allowedUpdates: webhook.result.allowed_updates ?? []
        }
      : {
          ok: false,
          errorCode: webhook.error_code ?? null,
          error: webhook.description ?? "Telegram could not return webhook information."
        }
  });
}
