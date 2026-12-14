import test from "node:test";
import assert from "node:assert/strict";
import { isValidTelegramBridgeSecret } from "../lib/server/telegram-identity-bridge";

const secret = "test-bridge-secret-that-is-long-enough-32";

test("accepts an exact shared bridge secret", () => {
  assert.equal(isValidTelegramBridgeSecret(secret, secret), true);
});

test("rejects a mismatched bridge secret", () => {
  assert.equal(isValidTelegramBridgeSecret("wrong-bridge-secret-that-is-long-enough", secret), false);
});

test("rejects secrets shorter than 32 characters", () => {
  assert.equal(isValidTelegramBridgeSecret("short", "short"), false);
});

test("rejects missing and length-mismatched secrets", () => {
  assert.equal(isValidTelegramBridgeSecret("", secret), false);
  assert.equal(isValidTelegramBridgeSecret(secret + "x", secret), false);
});
