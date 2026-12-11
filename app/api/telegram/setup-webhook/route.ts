export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  if (process.env.VERCEL_ENV !== "preview" ||
      process.env.VERCEL_GIT_COMMIT_REF !== "feat/telegram-mini-app-activity-reporting") {
    return Response.json({ ok: false }, { status: 404 });
  }

  const setupKey = process.env.TELEGRAM_WEBHOOK_SETUP_KEY;
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
  const base = process.env.APP_BASE_URL?.replace(/\/$/, "");
  const missing = [
    !setupKey && "TELEGRAM_WEBHOOK_SETUP_KEY",
    !token && "TELEGRAM_BOT_TOKEN",
    !secret && "TELEGRAM_WEBHOOK_SECRET",
    !base && "APP_BASE_URL"
  ].filter(Boolean);

  if (missing.length) {
    return Response.json({ ok: false, reason: "staging_configuration_incomplete", missing }, { status: 503 });
  }

  const auth = request.headers.get("authorization") || "";
  if (auth !== `Bearer ${setupKey}`) {
    return Response.json({ ok: false }, { status: 401 });
  }

  const webhookUrl = `${base}/api/telegram/webhook`;
  const telegram = await fetch(`https://api.telegram.org/bot${token}/setWebhook`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      url: webhookUrl,
      secret_token: secret,
      allowed_updates: ["message"],
      drop_pending_updates: false
    }),
    cache: "no-store"
  });

  const result = await telegram.json().catch(() => null);
  if (!telegram.ok || result?.ok !== true) {
    return Response.json({ ok: false, telegramAccepted: false }, { status: 502 });
  }
  return Response.json({ ok: true, webhookRegistered: true });
}
