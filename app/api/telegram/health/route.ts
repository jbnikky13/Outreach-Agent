import { NextResponse } from "next/server";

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
  pending_update_count: number;
  last_error_date?: number;
  last_error_message?: string;
  allowed_updates?: string[];
};

function response(body: unknown, status = 200) {
  const result = NextResponse.json(body, { status });
  result.headers.set("Cache-Control", "no-store, max-age=0");
  result.headers.set("Pragma", "no-cache");
  result.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
  return result;
}

async function telegramCall<T>(
  token: string,
  method: "getMe" | "getWebhookInfo"
): Promise<TelegramApiResult<T>> {
  try {
    const result = await fetch(
      "https://api.telegram.org/bot" + token + "/" + method,
      {
        method: "GET",
        cache: "no-store",
        signal: AbortSignal.timeout(8_000)
      }
    );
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
 * Public, read-only staging diagnostic. Production intentionally returns 404.
 * Never returns the bot token, webhook URL, webhook secret, or raw Telegram
 * error text. This endpoint performs no Telegram configuration changes.
 */
export async function GET() {
  if (process.env.VERCEL_ENV !== "preview") {
    return response({ error: "Not found." }, 404);
  }

  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) {
    return response({
      healthy: false,
      tokenCheck: { ok: false, reason: "missing_staging_environment_variable" },
      webhookCheck: { checked: false, reason: "token_unavailable" }
    }, 503);
  }

  if (!/^\d{5,}:[A-Za-z0-9_-]{20,}$/.test(token)) {
    return response({
      healthy: false,
      tokenCheck: { ok: false, reason: "invalid_token_format" },
      webhookCheck: { checked: false, reason: "token_format_invalid" }
    });
  }

  const me = await telegramCall<TelegramBot>(token, "getMe");
  if (!me.ok) {
    return response({
      healthy: false,
      tokenCheck: {
        ok: false,
        errorCode: me.error_code ?? null,
        reason: me.error_code === 404 ? "telegram_rejected_token_not_found" : "telegram_token_validation_failed"
      },
      webhookCheck: { checked: false, reason: "token_validation_failed" }
    });
  }

  const webhook = await telegramCall<TelegramWebhookInfo>(token, "getWebhookInfo");
  if (!webhook.ok) {
    return response({
      healthy: false,
      tokenCheck: {
        ok: true,
        bot: {
          username: me.result.username ?? null,
          firstName: me.result.first_name,
          isBot: me.result.is_bot
        }
      },
      webhookCheck: {
        checked: true,
        ok: false,
        errorCode: webhook.error_code ?? null,
        reason: "telegram_webhook_lookup_failed"
      }
    });
  }

  const configuredUrl = webhook.result.url;
  let expectedTargetMatches = false;
  try {
    const expected = new URL("/api/telegram/webhook", process.env.APP_BASE_URL);
    const actual = configuredUrl ? new URL(configuredUrl) : null;
    expectedTargetMatches = Boolean(
      actual &&
      actual.origin === expected.origin &&
      actual.pathname === expected.pathname
    );
  } catch {
    expectedTargetMatches = false;
  }

  return response({
    healthy: true,
    tokenCheck: {
      ok: true,
      bot: {
        username: me.result.username ?? null,
        firstName: me.result.first_name,
        isBot: me.result.is_bot
      }
    },
    webhookCheck: {
      checked: true,
      ok: true,
      configured: Boolean(configuredUrl),
      expectedStagingTargetMatches: expectedTargetMatches,
      pendingUpdateCount: webhook.result.pending_update_count,
      lastErrorDate: webhook.result.last_error_date ?? null,
      hasLastDeliveryError: Boolean(webhook.result.last_error_message),
      allowedUpdates: webhook.result.allowed_updates ?? []
    }
  });
}
