export type AutoDispatchInput = {
  enabled: boolean;
  dailyLimit: number;
  sentLast24h: number;
  draftStatus: string;
  formSubmissionMode: "direct" | "manual" | "no_form" | string;
  hasPlaceholders: boolean;
};

export type AutoDispatchDecision = { allowed: boolean; reason: string };

export const MAX_DAILY_LIMIT = 50;

export function clampDailyLimit(value: unknown): number {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return 5;
  return Math.min(MAX_DAILY_LIMIT, Math.max(1, n));
}

// A standing approval lets the system send a draft without a fresh tap, but only when every
// safety condition below holds. Anything else stays with a person.
export function evaluateAutoDispatch(input: AutoDispatchInput): AutoDispatchDecision {
  if (!input.enabled) return { allowed: false, reason: "Automatic submission is off for this workspace." };
  if (input.draftStatus !== "pending_approval") return { allowed: false, reason: "Draft is not awaiting approval." };
  if (input.formSubmissionMode !== "direct") return { allowed: false, reason: "Form needs manual handling (CAPTCHA, anti-bot, upload or unsupported fields)." };
  if (input.hasPlaceholders) return { allowed: false, reason: "Draft still contains placeholders that need a person's review." };
  const limit = clampDailyLimit(input.dailyLimit);
  if (input.sentLast24h >= limit) return { allowed: false, reason: `Daily limit of ${limit} automatic submissions reached.` };
  return { allowed: true, reason: "Within standing approval." };
}
