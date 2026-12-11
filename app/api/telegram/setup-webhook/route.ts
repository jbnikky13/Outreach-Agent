import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function same(a: string, b: string) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export async function POST(request: Request) {
  if (process.env.VERCEL_ENV !== "preview" ||
      process.env.VERCEL_GIT_COMMIT_REF !== "feat/telegram-mini-app-activity-reporting") {
    return NextResponse.json({ error: "Not found." }, { status: 404 });
  }
  const setupKey = process.env.TELEGRAM_WEBHOOK_SETUP_KEY?.trim() ?? "";
  const supplied = request.headers.get("authorization")?.replace(/^Bearer\\s+/i, "") ?? "";
  if (setupKey.length < 32 || !same(supplied, setupKey)) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET?.trim();
  const base = process.env.APP_BASE_URL?.trim();
  if (!token || !secret || secret.length < 32 || !base) {
    return NextResponse.json({ error: "Required staging configuration is missing." }, { status: 503 });
  }
  const webhookUrl = new URL("/api/telegram/webhook", base).toString();
  const result = await fetch("https://api.telegram.org/bot" + token + "/setWebhook", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      url: webhookUrl,
      secret_token: secret,
      allowed_updates: ["message"],
      drop_pending_updates: false
    }),
    cache: "no-store",
    signal: AbortSignal.timeout(10000)
  });
  const payload = await result.json().catch(() => null) as { ok?: boolean } | null;
  if (!result.ok || payload?.ok !== true) {
    return NextResponse.json({ ok: false, error: "Telegram rejected staging webhook registration.", telegramStatus: result.status }, { status: 502 });
  }
  return NextResponse.json({ ok: true, registered: true, target: "staging_webhook", allowedUpdates: ["message"] }, {
    headers: { "Cache-Control": "no-store, max-age=0", "X-Robots-Tag": "noindex, nofollow" }
  });
}
