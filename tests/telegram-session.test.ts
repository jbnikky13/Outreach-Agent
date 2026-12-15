import test from "node:test";
import assert from "node:assert/strict";
import { telegramSessionMatchesAccount } from "../lib/server/workspace-auth";
import { createTelegramRateLimitKey, getTelegramRateLimitAddress } from "../lib/server/telegram-rate-limit";
import { shouldUseTelegramIdentityBridge } from "../lib/server/telegram-identity-bridge";

const session = {
  telegram_user_id: "987654321",
  user_id: "user-123",
  workspace_id: "workspace-456"
};

test("accepts the original active Telegram account link", () => {
  assert.equal(telegramSessionMatchesAccount(session, { ...session }), true);
});

test("rejects a removed Telegram account link", () => {
  assert.equal(telegramSessionMatchesAccount(session, null), false);
});

test("rejects a Telegram identity linked to a different user", () => {
  assert.equal(telegramSessionMatchesAccount(session, { ...session, user_id: "other-user" }), false);
});

test("rejects a Telegram identity linked to a different workspace", () => {
  assert.equal(telegramSessionMatchesAccount(session, { ...session, workspace_id: "other-workspace" }), false);
});

test("rejects a different Telegram identity", () => {
  assert.equal(telegramSessionMatchesAccount(session, { ...session, telegram_user_id: "987654322" }), false);
});

test("compares PostgreSQL bigint identifiers consistently across string and number forms", () => {
  assert.equal(telegramSessionMatchesAccount(
    { ...session, telegram_user_id: 987654321 },
    { ...session, telegram_user_id: "987654321" }
  ), true);
});

test("uses the rightmost forwarded address when a proxy chain is present", () => {
  const request = new Request("https://example.test", {
    headers: { "x-forwarded-for": "203.0.113.10, 10.0.0.2" }
  });
  assert.equal(getTelegramRateLimitAddress(request), "10.0.0.2");
});

test("falls back to the real-ip header", () => {
  const request = new Request("https://example.test", {
    headers: { "x-real-ip": "203.0.113.11" }
  });
  assert.equal(getTelegramRateLimitAddress(request), "203.0.113.11");
});

test("returns null when the deployment supplies no client address", () => {
  assert.equal(getTelegramRateLimitAddress(new Request("https://example.test")), null);
});

test("hashes rate-limit addresses with a pepper and does not expose the raw address", () => {
  const address = "203.0.113.12";
  const key = createTelegramRateLimitKey(address, "test-pepper");
  assert.match(key, /^[a-f0-9]{64}$/);
  assert.equal(key.includes(address), false);
  assert.notEqual(key, createTelegramRateLimitKey(address, "different-pepper"));
});

test("prefers the platform-normalized real-ip header", () => {
  const request = new Request("https://example.test", {
    headers: { "x-real-ip": "203.0.113.13", "x-forwarded-for": "198.51.100.1, 10.0.0.2" }
  });
  assert.equal(getTelegramRateLimitAddress(request), "203.0.113.13");
});

test("Production always verifies Telegram initData locally, even if a bridge URL is configured", () => {
  assert.equal(shouldUseTelegramIdentityBridge("production"), false);
});

test("Preview alone uses the protected remote identity bridge", () => {
  assert.equal(shouldUseTelegramIdentityBridge("preview"), true);
});

test("local development verifies Telegram initData locally", () => {
  assert.equal(shouldUseTelegramIdentityBridge(undefined), false);
  assert.equal(shouldUseTelegramIdentityBridge("development"), false);
});
