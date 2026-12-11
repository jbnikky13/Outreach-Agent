import { NextResponse } from "next/server";
import { createHash, randomBytes } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { validateTelegramWebAppInitData } from "../../../../lib/server/telegram-webapp-auth";
import { createTelegramRateLimitKey, getTelegramRateLimitAddress } from "../../../../lib/server/telegram-rate-limit";

export const runtime = "nodejs";

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error("Missing " + name);
  return value;
}

function reject(message: string, status: number, extra: Record<string, unknown> = {}) {
  const response = NextResponse.json({ error: message, ...extra }, { status });
  response.headers.set("Cache-Control", "no-store");
  return response;
}

function isSameOrigin(request: Request): boolean {
  try {
    const origin = request.headers.get("origin");
    return !!origin && new URL(origin).origin === new URL(required("APP_BASE_URL")).origin;
  } catch {
    return false;
  }
}

/**
 * Links a verified Telegram Mini App identity to an already-authenticated,
 * already-authorized Outreach Agent workspace member. No Telegram identity
 * fields supplied outside signed initData are trusted.
 */
export async function POST(request: Request) {
  try {
    if (!isSameOrigin(request)) return reject("Request origin is not allowed.", 403);

    const contentLength = Number(request.headers.get("content-length") ?? "0");
    if (contentLength > 12_000) return reject("Request body is too large.", 413);

    const accessToken = (request.headers.get("authorization") ?? "").match(/^Bearer\s+(.+)$/i)?.[1];
    if (!accessToken || accessToken.length > 8_192) {
      return reject("Sign in with your Outreach Agent account first.", 401);
    }

    const body = await request.json().catch(() => null) as { initData?: unknown; workspaceId?: unknown } | null;
    if (!body || typeof body.initData !== "string") {
      return reject("Open this screen from Telegram and try again.", 400);
    }
    if (body.workspaceId !== undefined && (typeof body.workspaceId !== "string" || !/^[0-9a-f-]{36}$/i.test(body.workspaceId))) {
      return reject("The selected workspace is invalid.", 400);
    }

    const botToken = required("TELEGRAM_BOT_TOKEN");
    const address = getTelegramRateLimitAddress(request);
    if (!address) return reject("Could not verify the request source. Reopen the Mini App and try again.", 503);

    const supabase = createClient(required("SUPABASE_URL"), required("SUPABASE_SERVICE_ROLE_KEY"), {
      auth: { autoRefreshToken: false, persistSession: false }
    });

    const rateLimitKey = createTelegramRateLimitKey(address, botToken);
    const { data: allowed, error: rateLimitError } = await supabase.rpc("consume_telegram_session_rate_limit", {
      p_key_hash: rateLimitKey,
      p_limit: 5,
      p_window_seconds: 60
    });
    if (rateLimitError || typeof allowed !== "boolean") {
      console.error("Telegram account-link rate limit unavailable", rateLimitError);
      return reject("Account linking is temporarily unavailable. Please try again shortly.", 503);
    }
    if (!allowed) {
      const response = reject("Too many account-link attempts. Wait a minute and try again.", 429);
      response.headers.set("Retry-After", "60");
      return response;
    }

    const identity = validateTelegramWebAppInitData(body.initData, botToken);
    const { data: authData, error: authError } = await supabase.auth.getUser(accessToken);
    if (authError || !authData.user || !authData.user.email) {
      return reject("Your Outreach Agent sign-in is invalid or expired. Sign in again.", 401);
    }
    const user = authData.user;
    const userEmail = user.email;
    if (!userEmail || !user.email_confirmed_at) {
      return reject("Verify your email address with your sign-in provider before connecting Telegram.", 401);
    }

    const { data: memberships, error: membershipError } = await supabase
      .from("workspace_members")
      .select("workspace_id,role")
      .eq("user_id", user.id);
    if (membershipError) {
      console.error("Telegram account-link membership lookup failed", membershipError);
      return reject("Your workspace access could not be verified.", 503);
    }
    const eligible = (memberships ?? []).filter((row) =>
      ["owner", "admin", "member", "reviewer"].includes(row.role)
    );

    // New self-serve users receive a private workspace after their email/password
    // sign-in has been verified and their Telegram Mini App identity is validated.
    // The service-role client is server-only; users never receive database credentials.
    if (!eligible.length) {
      const workspaceName = userEmail.split("@")[0].slice(0, 60) + "'s Workspace";
      const { data: createdWorkspace, error: createWorkspaceError } = await supabase
        .from("workspaces")
        .insert({
          name: workspaceName,
          created_by: user.id,
          legacy_owner_id: user.id
        })
        .select("id")
        .single();

      if (createWorkspaceError || !createdWorkspace) {
        console.error("Telegram self-service workspace creation failed", createWorkspaceError);
        return reject("Your new workspace could not be created. Please try again shortly.", 503);
      }

      const { error: createMembershipError } = await supabase
        .from("workspace_members")
        .insert({
          workspace_id: createdWorkspace.id,
          user_id: user.id,
          role: "owner"
        });

      if (createMembershipError) {
        await supabase.from("workspaces").delete().eq("id", createdWorkspace.id);
        console.error("Telegram self-service workspace membership creation failed", createMembershipError);
        return reject("Your new workspace could not be initialized. Please try again shortly.", 503);
      }

      eligible.push({ workspace_id: createdWorkspace.id, role: "owner" });
    }

    let membership = eligible[0];
    if (body.workspaceId) {
      const selected = eligible.find((row) => row.workspace_id === body.workspaceId);
      if (!selected) return reject("You do not have access to that workspace.", 403);
      membership = selected;
    } else if (eligible.length > 1) {
      const ids = eligible.map((row) => row.workspace_id);
      const { data: workspaces, error: workspaceError } = await supabase
        .from("workspaces")
        .select("id,name")
        .in("id", ids);
      if (workspaceError) return reject("Your workspace list could not be loaded.", 503);
      return reject("Choose which workspace to connect to Telegram.", 409, {
        needsWorkspaceSelection: true,
        workspaces: (workspaces ?? []).map((workspace) => ({
          id: workspace.id,
          name: workspace.name,
          role: eligible.find((row) => row.workspace_id === workspace.id)?.role ?? "member"
        }))
      });
    }

    const { data: existingTelegram, error: telegramLookupError } = await supabase
      .from("telegram_accounts")
      .select("user_id,workspace_id")
      .eq("telegram_user_id", identity.telegramUserId)
      .maybeSingle();
    if (telegramLookupError) return reject("The Telegram account could not be verified.", 503);
    if (existingTelegram) {
      if (existingTelegram.user_id === user.id && existingTelegram.workspace_id === membership.workspace_id) {
        return NextResponse.json({ linked: true, alreadyLinked: true }, { headers: { "Cache-Control": "no-store" } });
      }
      return reject("This Telegram account is already linked to another Outreach Agent account. Contact your workspace administrator.", 409);
    }

    const { data: existingUserLink, error: userLookupError } = await supabase
      .from("telegram_accounts")
      .select("telegram_user_id")
      .eq("user_id", user.id)
      .maybeSingle();
    if (userLookupError) return reject("Your existing Telegram connection could not be verified.", 503);
    if (existingUserLink) {
      return reject("This Outreach Agent account is already linked to a different Telegram account. Contact your workspace administrator to recover it.", 409);
    }

    // Reuse the established one-time redemption RPC so uniqueness, locking,
    // consumption and audit logging remain atomic in the database.
    const rawCode = randomBytes(24).toString("base64url");
    const codeHash = createHash("sha256").update(rawCode).digest("hex");
    const { error: codeError } = await supabase.from("telegram_link_codes").insert({
      workspace_id: membership.workspace_id,
      user_id: user.id,
      code_hash: codeHash,
      expires_at: new Date(Date.now() + 5 * 60 * 1000).toISOString()
    });
    if (codeError) {
      console.error("Temporary Telegram link-code creation failed", codeError);
      return reject("A secure Telegram link could not be created. Please try again.", 503);
    }

    const { error: redeemError } = await supabase.rpc("redeem_telegram_link_code", {
      p_code_hash: codeHash,
      p_telegram_user_id: identity.telegramUserId,
      // Mini App is launched from the bot's private chat; for a private chat,
      // Telegram's chat ID is the same as the user's Telegram ID.
      p_telegram_chat_id: identity.telegramUserId
    });
    if (redeemError) {
      await supabase.from("telegram_link_codes").delete().eq("code_hash", codeHash).is("consumed_at", null);
      console.warn("Telegram account-link redemption rejected", redeemError.code);
      return reject("Telegram account linking could not be completed. Check that neither account is already linked, then try again.", 409);
    }

    return NextResponse.json({ linked: true, workspaceId: membership.workspace_id, role: membership.role }, {
      headers: { "Cache-Control": "no-store" }
    });
  } catch (error) {
    console.error("Telegram Mini App account linking failed", error);
    return reject("Could not link your Telegram account. Please try again.", 500);
  }
}
