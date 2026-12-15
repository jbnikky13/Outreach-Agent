import { NextResponse } from "next/server";
import { createHash, randomBytes } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { validateTelegramWebAppInitData } from "../../../../lib/server/telegram-webapp-auth";
import { requireWorkspaceAccess } from "../../../../lib/server/workspace-auth";
import { createTelegramRateLimitKey, getTelegramRateLimitAddress } from "../../../../lib/server/telegram-rate-limit";
import { shouldUseTelegramIdentityBridge } from "../../../../lib/server/telegram-identity-bridge";

export const runtime = "nodejs";

const SESSION_COOKIE = "oa_telegram_session";
const SESSION_TTL_SECONDS = 8 * 60 * 60;

function requestCookie(request: Request, name: string): string | null {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0 || part.slice(0, separator).trim() !== name) continue;
    try { return decodeURIComponent(part.slice(separator + 1).trim()); } catch { return null; }
  }
  return null;
}

function isSameOrigin(request: Request): boolean {
  try {
    const origin = request.headers.get("origin");
    return !!origin && new URL(origin).origin === new URL(required("APP_BASE_URL")).origin;
  } catch { return false; }
}

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error("Missing " + name);
  return value;
}

function reject(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

async function resolveTelegramIdentity(initData: string, botToken: string) {
  const bridgeUrl = process.env.TELEGRAM_IDENTITY_BRIDGE_URL?.trim();
  const bridgeSecret = process.env.TELEGRAM_IDENTITY_BRIDGE_SECRET?.trim();
  // Production has the shared secret so Preview can call its verifier. Without a bridge URL,\n  // Production must validate Telegram initData directly instead of treating that secret\n  // as a partially configured outbound bridge.\n  if (!shouldUseTelegramIdentityBridge(bridgeUrl)) return validateTelegramWebAppInitData(initData, botToken);
  if (!bridgeUrl || !bridgeSecret || bridgeSecret.length < 32) {
    throw new Error("Telegram identity bridge is not fully configured.");
  }
  let endpoint: URL;
  try {
    endpoint = new URL(bridgeUrl);
  } catch {
    throw new Error("Telegram identity bridge URL is invalid.");
  }
  if (endpoint.protocol !== "https:") throw new Error("Telegram identity bridge must use HTTPS.");
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-project-bezos-bridge-secret": bridgeSecret
    },
    body: JSON.stringify({ initData }),
    cache: "no-store",
    signal: AbortSignal.timeout(10000)
  });
  const payload = await response.json().catch(() => ({})) as { telegramUserId?: unknown; authDate?: unknown; error?: unknown };
  if (!response.ok || typeof payload.telegramUserId !== "number" || !Number.isSafeInteger(payload.telegramUserId) || payload.telegramUserId <= 0 ||
      typeof payload.authDate !== "number" || !Number.isSafeInteger(payload.authDate) || payload.authDate <= 0) {
    throw new Error("Telegram could not verify this Mini App launch. Close and reopen it.");
  }
  return {
    telegramUserId: Number(payload.telegramUserId),
    authDate: Number(payload.authDate),
    initDataHash: createHash("sha256").update(initData).digest("hex")
  };
}

export async function POST(request: Request) {
  try {
    if (!isSameOrigin(request)) {
      return reject("Request origin is not allowed.", 403);
    }

    const address = getTelegramRateLimitAddress(request);
    if (!address) return reject("Could not verify the request source. Try again through Telegram.", 503);

    const botToken = required("TELEGRAM_BOT_TOKEN");
    const supabase = createClient(required("SUPABASE_URL"), required("SUPABASE_SERVICE_ROLE_KEY"), {
      auth: { autoRefreshToken: false, persistSession: false }
    });
    const rateLimitPepper = process.env.TELEGRAM_IDENTITY_BRIDGE_SECRET?.trim() || botToken;
    const rateLimitKey = createTelegramRateLimitKey(address, rateLimitPepper);
    const { data: allowed, error: rateLimitError } = await supabase.rpc("consume_telegram_session_rate_limit", {
      p_key_hash: rateLimitKey,
      p_limit: 10,
      p_window_seconds: 60
    });
    if (rateLimitError || typeof allowed !== "boolean") {
      console.error("Telegram session rate limit unavailable", rateLimitError);
      return reject("Authentication is temporarily unavailable. Please try again shortly.", 503);
    }
    if (!allowed) {
      const response = reject("Too many sign-in attempts. Wait a minute and try again.", 429);
      response.headers.set("Retry-After", "60");
      response.headers.set("Cache-Control", "no-store");
      return response;
    }

    const contentLength = Number(request.headers.get("content-length") ?? "0");
    if (contentLength > 12_000) return reject("Request body is too large.", 413);

    const body = await request.json().catch(() => null) as { initData?: unknown } | null;
    if (!body || typeof body.initData !== "string") {
      return reject("Telegram authentication data is required.", 400);
    }

    const identity = await resolveTelegramIdentity(body.initData, botToken);

    const { data: existingAccount, error: accountError } = await supabase
      .from("telegram_accounts")
      .select("user_id,workspace_id")
      .eq("telegram_user_id", identity.telegramUserId)
      .maybeSingle();

    if (accountError) {
      console.error("Telegram account lookup failed", accountError);
      return reject("Could not load your Telegram workspace. Please try again.", 503);
    }

    let account = existingAccount;
    if (!account) {
      // Telegram is the sign-in identity for new Mini App users. The synthetic
      // address is private and is never used for email delivery or exposed to
      // the browser. Existing Telegram mappings are always reused unchanged.
      const syntheticEmail = "telegram-" + identity.telegramUserId + "@telegram.project-bezos.invalid";
      let authUser = null as { id: string } | null;
      let createdThisRequest = false;
      const { data: created, error: createError } = await supabase.auth.admin.createUser({
        email: syntheticEmail,
        email_confirm: true,
        password: randomBytes(32).toString("base64url"),
        user_metadata: { auth_provider: "telegram" }
      });

      if (created?.user) {
        authUser = { id: created.user.id };
        createdThisRequest = true;
      } else if (createError && /already (been )?registered|email_exists|already exists/i.test(createError.message)) {
        // Recover an interrupted first-launch attempt without creating a
        // second Supabase Auth identity for the same Telegram account.
        const { data: listed, error: listError } = await supabase.auth.admin.listUsers({ page: 1, perPage: 1000 });
        if (!listError) {
          const match = listed.users.find((candidate) => candidate.email?.toLowerCase() === syntheticEmail.toLowerCase());
          if (match) authUser = { id: match.id };
        }
      } else {
        console.error("Telegram Auth account provisioning failed", createError);
      }

      if (!authUser) {
        return reject("Could not create your Telegram account. Please close and reopen the Mini App.", 503);
      }

      // Telegram's private-chat ID equals the user's ID. The Mini App is
      // launched from the bot's private chat; no client-supplied chat ID is
      // accepted for authorization.
      const { data: provisioned, error: provisionError } = await supabase.rpc("provision_telegram_workspace", {
        p_user_id: authUser.id,
        p_telegram_user_id: identity.telegramUserId,
        p_telegram_chat_id: identity.telegramUserId
      });

      if (provisionError) {
        console.error("Telegram workspace provisioning failed", provisionError);
        return reject("Your Telegram account was created but its private workspace could not be initialized. Reopen the Mini App to retry.", 503);
      }

      const provisionedRow = Array.isArray(provisioned) ? provisioned[0] : provisioned;
      if (!provisionedRow?.user_id || !provisionedRow?.workspace_id) {
        return reject("Your Telegram workspace could not be initialized. Reopen the Mini App to retry.", 503);
      }

      // If two first launches raced, the database RPC returns the canonical
      // existing mapping. Remove only the redundant Auth identity created by
      // this request; never alter a pre-existing linked account.
      if (createdThisRequest && provisionedRow.user_id !== authUser.id) {
        await supabase.auth.admin.deleteUser(authUser.id);
      }

      account = { user_id: provisionedRow.user_id, workspace_id: provisionedRow.workspace_id };
    }

    const { data: membership, error: membershipError } = await supabase
      .from("workspace_members")
      .select("role")
      .eq("workspace_id", account.workspace_id)
      .eq("user_id", account.user_id)
      .maybeSingle();

    if (membershipError || !membership || !["owner", "admin", "member", "reviewer"].includes(membership.role)) {
      return reject("Your workspace membership is unavailable. Contact your workspace administrator.", 403);
    }

    const { data: authUser, error: authUserError } = await supabase.auth.admin.getUserById(account.user_id);
    if (authUserError || !authUser.user) return reject("The linked Project Bezos account is unavailable.", 403);

    const rawSessionToken = randomBytes(32).toString("base64url");
    const sessionHash = createHash("sha256").update(rawSessionToken).digest("hex");
    const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString();

    const { error: insertError } = await supabase.from("telegram_web_sessions").insert({
      session_hash: sessionHash,
      init_data_hash: identity.initDataHash,
      telegram_user_id: identity.telegramUserId,
      user_id: account.user_id,
      workspace_id: account.workspace_id,
      expires_at: expiresAt
    });

    if (insertError) {
      // A unique init_data_hash prevents the same signed launch payload from
      // being exchanged more than once. A fresh Mini App launch is required.
      console.warn("Telegram session exchange rejected", insertError.code);
      return reject("This Telegram launch has already been used. Close and reopen the Mini App.", 409);
    }

    const response = NextResponse.json({
      authenticated: true,
      workspaceId: account.workspace_id,
      role: membership.role,
      expiresAt
    });

    response.cookies.set({
      name: SESSION_COOKIE,
      value: rawSessionToken,
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: SESSION_TTL_SECONDS
    });
    response.headers.set("Cache-Control", "no-store");
    return response;
  } catch (error) {
    console.error("Telegram Mini App session exchange failed", error);
    return reject("Could not authenticate this Telegram session.", 500);
  }
}

export async function GET(request: Request) {
  const access = await requireWorkspaceAccess(request);
  if (!access.ok) return reject(access.error, access.status);
  const response = NextResponse.json({
    authenticated: true,
    workspaceId: access.context.workspaceId,
    role: access.context.role,
    userId: access.context.user.id
  });
  response.headers.set("Cache-Control", "no-store");
  return response;
}

export async function DELETE(request: Request) {
  if (!isSameOrigin(request)) return reject("Request origin is not allowed.", 403);
  const rawToken = requestCookie(request, SESSION_COOKIE);
  if (rawToken && rawToken.length >= 32 && rawToken.length <= 128) {
    const supabase = createClient(required("SUPABASE_URL"), required("SUPABASE_SERVICE_ROLE_KEY"), {
      auth: { autoRefreshToken: false, persistSession: false }
    });
    const sessionHash = createHash("sha256").update(rawToken).digest("hex");
    await supabase.from("telegram_web_sessions")
      .update({ revoked_at: new Date().toISOString() })
      .eq("session_hash", sessionHash)
      .is("revoked_at", null);
  }
  const response = NextResponse.json({ authenticated: false });
  response.cookies.set({
    name: SESSION_COOKIE,
    value: "",
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 0
  });
  response.headers.set("Cache-Control", "no-store");
  return response;
}
