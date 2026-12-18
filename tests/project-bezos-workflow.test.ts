import test from "node:test";
import assert from "node:assert/strict";
import { checkpointForWorkerOutcome } from "../lib/server/project-bezos-workflow";

test("verified submission completes the durable workflow", () => {
  assert.deepEqual(checkpointForWorkerOutcome({ status: "submitted", evidence: { confirmationText: "Thanks" } }), {
    stage: "completed", status: "completed", pendingReason: null
  });
});

test("manual or protected form pauses for human intervention", () => {
  const result = checkpointForWorkerOutcome({ status: "manual_required", errorCode: "CAPTCHA", message: "Complete the CAPTCHA manually." });
  assert.equal(result.stage, "awaiting_human_intervention");
  assert.equal(result.status, "waiting_for_human");
  assert.match(result.pendingReason || "", /CAPTCHA/);
});

test("uncertain submission pauses for verification and is not retried", () => {
  const result = checkpointForWorkerOutcome({ status: "attempted", errorCode: "TIMEOUT" });
  assert.equal(result.stage, "submission_confirmation");
  assert.equal(result.status, "waiting_for_human");
  assert.match(result.pendingReason || "", /unclear/);
});

test("confirmed pre-submit failure is terminal", () => {
  assert.deepEqual(checkpointForWorkerOutcome({ status: "failed", errorCode: "REJECTED" }), {
    stage: "failed", status: "failed", pendingReason: null
  });
});

test("unverified submitted response pauses for human confirmation", () => {
  const result = checkpointForWorkerOutcome({ status: "submitted" });
  assert.equal(result.stage, "submission_confirmation");
  assert.equal(result.status, "waiting_for_human");
  assert.match(result.pendingReason || "", /no verifiable confirmation/);
});
