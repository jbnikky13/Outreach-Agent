import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function safeEqual(leftValue: string, rightValue: string) {
  const left = Buffer.from(leftValue);
  const right = Buffer.from(rightValue);
  return left.length === right.length && timingSafeEqual(left, right);
}

function json(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store, max-age=0" }
  });
}

/**
 * Staging-only diagnostic. Requires the existing webhook secret as a bearer
 * credential and never returns or logs the bot token.
 */
export async function POST(request: Request) {
  const expectedSecret = process.env.TELEGRAM_WEBHOOK_SECRET?.trim();
  const suppliedSecret = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "").trim() ?? "";

  if (!expectedSecret || expectedSecret.length < 32) {
    return json({ ok: false, error: "Diagnostic is not configured." }, 503);
  }

  if (!safeEqual(suppliedSecret, expectedSecret)) {
    return json({ ok: false, error: "Unauthorized." }, 401);
  }

  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) {
    return json({ ok: false, error: "TELEGRAM_BOT_TOKEN is missing from this deployment." }, 503);
  }

  try {
    const response = await fetch("https://api.telegram.org/bot" + token + "/getMe", {
      method: "GET",
      cache: "no-store",
      signal: AbortSignal.timeout(10_000)
    });

    const payload = await response.json().catch(() => null) as
      | { ok?: boolean; result?: { id?: number; username?: string; is_bot?: boolean }; error_code?: number; description?: string }
      | null;

    if (!payload || typeof payload.ok !== "boolean") {
      return json({
        ok: false,
        telegram_http_status: response.status,
        error: "Telegram returned an unreadable response."
      }, 502);
    }

    if (!response.ok || !payload.ok) {
      return json({
        ok: false,
        telegram_http_status: response.status,
        telegram_error_code: payload.error_code ?? null,
        telegram_description: typeof payload.description === "string" ? payload.description.slice(0, 240) : "Telegram rejected the request."
      }, 502);
    }

    return json({
      ok: true,
      telegram_http_status: response.status,
      bot: {
        id: payload.result?.id ?? null,
        username: payload.result?.username ?? null,
        is_bot: payload.result?.is_bot ?? null
      }
    });
  } catch {
    return json({
      ok: false,
      error: "Could not reach Telegram Bot API from this deployment."
    }, 502);
  }
}
