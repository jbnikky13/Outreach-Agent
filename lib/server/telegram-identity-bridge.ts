import { timingSafeEqual } from "node:crypto";

/** Constant-time comparison for the private Production-to-Preview identity bridge. */
export function isValidTelegramBridgeSecret(supplied: string, expected: string): boolean {
  if (expected.length < 32 || supplied.length !== expected.length) return false;
  const left = Buffer.from(supplied, "utf8");
  const right = Buffer.from(expected, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

/** Only a configured bridge URL selects remote verification; a shared secret alone does not. */
export function shouldUseTelegramIdentityBridge(bridgeUrl: string | undefined): boolean {
  return Boolean(bridgeUrl?.trim());
}
