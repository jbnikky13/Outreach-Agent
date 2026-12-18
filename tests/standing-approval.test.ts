import test from "node:test";
import assert from "node:assert/strict";
import { clampDailyLimit, evaluateAutoDispatch } from "../lib/server/standing-approval";

const ready = { enabled: true, dailyLimit: 5, sentLast24h: 0, draftStatus: "pending_approval", formSubmissionMode: "direct", hasPlaceholders: false };

test("automatic submission needs the workspace to be enabled", () => {
  assert.equal(evaluateAutoDispatch({ ...ready, enabled: false }).allowed, false);
});

test("a ready direct form within the daily limit is allowed", () => {
  assert.equal(evaluateAutoDispatch(ready).allowed, true);
});

test("the daily limit stops further automatic submissions", () => {
  const decision = evaluateAutoDispatch({ ...ready, dailyLimit: 3, sentLast24h: 3 });
  assert.equal(decision.allowed, false);
  assert.match(decision.reason, /Daily limit of 3/);
});

test("CAPTCHA, anti-bot and manual forms are never sent automatically", () => {
  assert.equal(evaluateAutoDispatch({ ...ready, formSubmissionMode: "manual" }).allowed, false);
  assert.equal(evaluateAutoDispatch({ ...ready, formSubmissionMode: "no_form" }).allowed, false);
});

test("drafts with placeholders or a changed status are not sent", () => {
  assert.equal(evaluateAutoDispatch({ ...ready, hasPlaceholders: true }).allowed, false);
  assert.equal(evaluateAutoDispatch({ ...ready, draftStatus: "cancelled" }).allowed, false);
});

test("the daily limit is clamped to a safe range", () => {
  assert.equal(clampDailyLimit(0), 1);
  assert.equal(clampDailyLimit(500), 50);
  assert.equal(clampDailyLimit("7"), 7);
  assert.equal(clampDailyLimit("abc"), 5);
});
