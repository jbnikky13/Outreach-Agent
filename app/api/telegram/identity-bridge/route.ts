import { NextResponse } from "next/server";
import { validateTelegramWebAppInitData } from "../../../../lib/server/telegram-webapp-auth";
import { isValidTelegramBridgeSecret } from "../../../../lib/server/telegram-identity-bridge";

export const runtime = "nodejs";

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error("Missing " + name);
  return value;
}

/**
 * Production-only identity verifier for an isolated Preview Mini App.
 * The shared secret is server-to-server; the bot token never leaves Production.
 */
export async function POST(request: Request) {
  try {
    const expectedSecret = required("TELEGRAM_IDENTITY_BRIDGE_SECRET");
    const suppliedSecret = request.headers.get("x-project-bezos-bridge-secret") ?? "";
    if (!isValidTelegramBridgeSecret(suppliedSecret, expectedSecret)) {
      return NextResponse.json({ error: "Unauthorized identity bridge request." }, { status: 401 });
    }
    const contentLength = Number(request.headers.get("content-length") ?? "0");
    if (contentLength > 12_000) return NextResponse.json({ error: "Request body is too large." }, { status: 413 });
    const body = await request.json().catch(() => null) as { initData?: unknown } | null;
    if (!body || typeof body.initData !== "string") {
      return NextResponse.json({ error: "Telegram launch data is required." }, { status: 400 });
    }
    const identity = validateTelegramWebAppInitData(body.initData, required("TELEGRAM_BOT_TOKEN"));
    const response = NextResponse.json({
      telegramUserId: identity.telegramUserId,
      authDate: identity.authDate
    });
    response.headers.set("Cache-Control", "no-store");
    return response;
  } catch (error) {
    console.error("Telegram identity bridge rejected a launch", error);
    return NextResponse.json({ error: "Telegram launch verification failed." }, { status: 401 });
  }
}
