export type SubmissionStatus = "submitted" | "attempted" | "failed" | "manual_required";

export type FieldHint = {
  name?: string;
  id?: string;
  label?: string;
  placeholder?: string;
  autocomplete?: string;
  type?: string;
  required?: boolean;
  valueKey?: string;
  field?: string;
  options?: string[];
};

export type ApprovedJob = {
  submissionId: string;
  workspaceId: string;
  formUrl: string;
  formActionUrl: string;
  draftSha256: string;
  draftSnapshot: {
    formUrl?: string;
    formActionUrl?: string;
    proposedValues: Record<string, string>;
    fieldHints: FieldHint[];
    submissionMode?: string;
    companyName?: string;
  };
  issuedAt: number;
};

const PRIVATE_V4 = [
  /^0\./, /^10\./, /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./, /^127\./, /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[01])\./, /^192\.0\.0\./, /^192\.0\.2\./, /^192\.88\.99\./,
  /^192\.168\./, /^198\.(18|19|51)\./, /^203\.0\.113\./
];

export function isPublicHttpsUrl(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.port && url.port !== "443") return false;
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return false;
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) {
      if (PRIVATE_V4.some(pattern => pattern.test(host))) return false;
      const octets = host.split(".").map(Number);
      if (octets.some(part => part > 255) || octets[0] >= 224) return false;
    }
    if (host.includes(":")) return false;
    return true;
  } catch {
    return false;
  }
}

export function isSameOriginHttps(formUrl: string, actionUrl: string): boolean {
  if (!isPublicHttpsUrl(formUrl) || !isPublicHttpsUrl(actionUrl)) return false;
  return new URL(formUrl).origin === new URL(actionUrl).origin;
}

// A CAPTCHA provider name alone is not a challenge: ordinary pages say "protected by reCAPTCHA" in their footer.
// Only challenge wording (asking the visitor to complete, solve or verify) or a vendor challenge marker counts.
export const CHALLENGE_PHRASE = /(complete|solve|pass|prove)\s+(the\s+|this\s+|a\s+)?(captcha|recaptcha|hcaptcha|turnstile)|(captcha|recaptcha|hcaptcha|turnstile)[^.\n]{0,40}\b(to continue|to proceed|to submit|is required|required to)\b|verify you are human|security challenge|cf-chl-|cloudflare challenge/i;
export function isChallengeText(text: string): boolean {
  return CHALLENGE_PHRASE.test(text);
}

export function detectManualBarrier(input: {
  url: string;
  title?: string;
  bodyText?: string;
  html?: string;
  fields: Array<{ type?: string; name?: string; required?: boolean }>;
}): string | null {
  // Challenge detection is based on the live URL/title/visible text. Scanning all HTML scripts
  // produces false positives because ordinary sites often load CAPTCHA libraries without a challenge.
  const signal = [input.url, input.title || "", input.bodyText || ""].join(" ").toLowerCase();
  if (isChallengeText(signal)) {
    return "CAPTCHA or anti-bot protection detected";
  }
  if (/multi.?factor|one.?time password|verification code|sign in to continue/.test(signal)) {
    return "Authentication or verification is required";
  }
  if (input.fields.some(field => {
    const type = (field.type || "").toLowerCase();
    return type === "file" || type === "password" || (["checkbox", "radio"].includes(type) && field.required === true);
  })) {
    return "The form contains a required interactive control or sensitive field that requires manual review";
  }
  if (/multipart\/form-data/.test(input.html || "")) return "File upload or multipart form is not supported";
  return null;
}

export function classifySubmissionResult(input: {
  httpStatus?: number;
  finalUrl: string;
  title?: string;
  bodyText?: string;
  challengeDetected?: boolean;
}): { status: SubmissionStatus; evidence?: Record<string, unknown>; errorCode?: string; message?: string } {
  if (input.challengeDetected || /captcha|recaptcha|hcaptcha|turnstile|verify you are human|security challenge/i.test((input.title || "") + " " + (input.bodyText || ""))) {
    return { status: "manual_required", errorCode: "ANTI_BOT", message: "The site requires a human verification step." };
  }
  if (typeof input.httpStatus === "number" && input.httpStatus >= 400) {
    return { status: "failed", errorCode: "FORM_HTTP_ERROR", message: "The company form returned HTTP " + input.httpStatus + "." };
  }
  const text = (input.title || "") + " " + (input.bodyText || "");
  const match = text.match(/thank you|successfully submitted|submission (?:was )?received|message (?:has been )?(?:sent|received)|we have received your|we'll be in touch|we will be in touch|reference number/i);
  if (match) {
    return {
      status: "submitted",
      evidence: {
        type: "confirmation_text",
        matchedSignal: match[0].toLowerCase(),
        finalUrl: input.finalUrl,
        httpStatus: input.httpStatus ?? null,
        observedAt: new Date().toISOString()
      }
    };
  }
  return { status: "attempted", errorCode: "CONFIRMATION_UNCLEAR", message: "The form may have been sent, but the website did not provide a clear confirmation. Do not retry automatically." };
}

export function validateApprovedJob(job: ApprovedJob): string | null {
  if (!/^[0-9a-f-]{36}$/i.test(job.submissionId) || !/^[0-9a-f-]{36}$/i.test(job.workspaceId)) return "Invalid submission identity";
  if (!/^[0-9a-f]{64}$/.test(job.draftSha256)) return "Invalid draft fingerprint";
  if (!Number.isInteger(job.issuedAt) || Math.abs(Date.now() - job.issuedAt) > 60_000) return "Approval dispatch has expired";
  if (!isSameOriginHttps(job.formUrl, job.formActionUrl)) return "Form action must remain on the verified HTTPS origin";
  if (job.draftSnapshot.formUrl !== job.formUrl || job.draftSnapshot.formActionUrl !== job.formActionUrl) return "The approved draft target does not match the dispatched target";
  if (job.draftSnapshot.submissionMode !== "direct") return "This form is not approved for direct browser submission";
  if (!job.draftSnapshot.proposedValues || !Array.isArray(job.draftSnapshot.fieldHints)) return "The approved draft is incomplete";
  return null;
}

export async function claimOnce(storage: {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  transaction<T>(callback: (txn: { get<T>(key: string): Promise<T | undefined>; put(key: string, value: unknown): Promise<void> }) => Promise<T>): Promise<T>;
}, submissionId: string): Promise<boolean> {
  return storage.transaction(async txn => {
    const key = "submission:" + submissionId;
    const existing = await txn.get<{ claimed: boolean }>(key);
    if (existing?.claimed) return false;
    await txn.put(key, { claimed: true, claimedAt: Date.now() });
    return true;
  });
}

export async function hasPublicDns(hostname: string, resolver: typeof fetch = fetch): Promise<boolean> {
  const host = hostname.replace(/^\[|\]$/g, "");
  if (host.includes(":")) return false;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return isPublicHttpsUrl("https://" + host);
  try {
    const results = await Promise.all(["A", "AAAA"].map(async type => {
      const response = await resolver("https://cloudflare-dns.com/dns-query?name=" + encodeURIComponent(host) + "&type=" + type, {
        headers: { accept: "application/dns-json" },
        signal: AbortSignal.timeout(5000)
      });
      if (!response.ok) return [];
      const payload = await response.json() as { Answer?: Array<{ data?: string; type?: number }> };
      return (payload.Answer || []).filter(answer => answer.type === 1 || answer.type === 28)
        .map(answer => answer.data || "").filter(Boolean);
    }));
    const addresses = results.flat();
    if (!addresses.length) return false;
    return addresses.every(address => address.includes(":")
      ? !/^::|^f[cd]|^fe[89ab]|^ff/i.test(address)
      : !PRIVATE_V4.some(pattern => pattern.test(address)) && !/^2(?:2[4-9]|3\d)\./.test(address));
  } catch { return false; }
}
export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(stableJson).join(",") + "]";
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return "{" + Object.keys(record).sort().map(key => JSON.stringify(key) + ":" + stableJson(record[key])).join(",") + "}";
  }
  return JSON.stringify(value) ?? "null";
}

export async function verifyDraftFingerprint(job: ApprovedJob): Promise<boolean> {
  const canonical = stableJson(job.draftSnapshot);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical));
  const actual = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
  return actual === job.draftSha256;
}
