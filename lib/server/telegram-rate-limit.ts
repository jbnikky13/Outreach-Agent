import { createHash } from "node:crypto";

/** Prefer platform-normalized headers over client-supplied proxy-chain prefixes. */
export function getTelegramRateLimitAddress(request: Request): string | null {
  const normalized = request.headers.get("x-real-ip")?.trim() || request.headers.get("cf-connecting-ip")?.trim();
  const forwarded = request.headers.get("x-forwarded-for");
  const candidate = normalized || forwarded?.split(",").at(-1)?.trim() || "";
  return candidate && candidate.length <= 128 ? candidate : null;
}

/** Pepper the address hash so stored rate-limit keys cannot be reversed easily. */
export function createTelegramRateLimitKey(address: string, pepper: string): string {
  return createHash("sha256").update(pepper).update(":").update(address).digest("hex");
}
