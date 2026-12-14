type TelegramWebAppWindow = Window & {
  Telegram?: {
    WebApp?: {
      initData?: string;
      ready?: () => void;
      expand?: () => void;
    };
  };
};

type TelegramSession = {
  authenticated: true;
  workspaceId: string;
  role: string;
};

/**
 * Ensure the Mini App has a server-verified Telegram session before any
 * workspace API is called. The server validates signed initData and issues
 * the HttpOnly session cookie; the browser never handles the session token.
 */
export async function ensureProjectBezosTelegramSession(): Promise<TelegramSession> {
  const current = await fetch("/api/telegram/session", {
    method: "GET",
    credentials: "same-origin",
    cache: "no-store"
  });

  if (current.ok) {
    return await current.json() as TelegramSession;
  }

  const telegram = (window as TelegramWebAppWindow).Telegram?.WebApp;
  telegram?.ready?.();
  telegram?.expand?.();

  const initData = telegram?.initData?.trim();
  if (!initData) {
    throw new Error("Open Project Bezos using the button in your Telegram bot chat. Telegram launch data is missing.");
  }

  let response: Response;
  try {
    response = await fetch("/api/telegram/session", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ initData })
    });
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : "Network request failed.";
    throw new Error("Could not connect to Project Bezos authentication. " + detail);
  }

  const payload = await response.json().catch(() => ({})) as {
    error?: string;
    authenticated?: boolean;
    workspaceId?: string;
    role?: string;
  };

  if (!response.ok || !payload.authenticated || !payload.workspaceId || !payload.role) {
    const message = payload.error || "Telegram sign-in could not be completed.";
    if (response.status === 403 && /not linked/i.test(message)) {
      throw new Error("Your Telegram account is not linked yet. Sign in to Outreach Agent on the web, generate a Telegram link code in Settings, then send /link YOUR_CODE to the bot. After linking, reopen Project Bezos.");
    }
    throw new Error(message);
  }

  return {
    authenticated: true,
    workspaceId: payload.workspaceId,
    role: payload.role
  };
}
