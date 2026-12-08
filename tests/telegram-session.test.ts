import test from "node:test";
import assert from "node:assert/strict";
import { telegramSessionMatchesAccount } from "../lib/server/workspace-auth";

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
