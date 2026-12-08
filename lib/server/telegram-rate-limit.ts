import { createHash } from "node:crypto";

/** Prefer the platform-provided client address; never persist the raw address. */
export function getTelegramRateLimitAddress(request: Request): string | null {
  const forwarded = request.headers.get("x-forwarded-for");
  const candidate = forwarded?.split(",")[0]?.trim() || request.headers.get("x-real-ip")?.trim() || "";
  return candidate && candidate.length <= 128 ? candidate : null;
}

/** Pepper the address hash so stored rate-limit keys cannot be reversed easily. */
export function createTelegramRateLimitKey(address: string, pepper: string): string {
  return createHash("sha256").update(pepper).update(":").update(address).digest("hex");
}
