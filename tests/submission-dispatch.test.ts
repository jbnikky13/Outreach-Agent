import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { buildSignedWorkerRequest, buildSignedWorkerResultRequest, interpretWorkerOutcome, validateWorkerUrl } from "../lib/server/submission-dispatch";

test("worker requests are signed over timestamp and body", () => {
  const job = { submissionId: "s1", draftSha256: "a".repeat(64) };
  const req = buildSignedWorkerRequest({ workerUrl: "https://worker.example.dev", workerSecret: "secret", job, timestamp: "123" });
  assert.equal(req.url, "https://worker.example.dev/jobs/submit");
  const expected = createHmac("sha256", "secret").update("123." + JSON.stringify(job)).digest("hex");
  assert.equal(req.headers["x-pb-signature"], expected);
});

test("worker URL must be HTTPS without credentials", () => {
  assert.throws(() => validateWorkerUrl("http://worker.example.dev"));
  assert.throws(() => validateWorkerUrl("https://user:pass@worker.example.dev"));
  assert.equal(validateWorkerUrl("https://worker.example.dev").protocol, "https:");
});

test("unclear worker responses stay attempted and are not retried", () => {
  assert.equal(interpretWorkerOutcome(500, {}).status, "attempted");
  assert.equal(interpretWorkerOutcome(409, {}).errorCode, "DUPLICATE_JOB");
  assert.equal(interpretWorkerOutcome(200, { status: "submitted", evidence: { receipt: "R1" } }).status, "submitted");
});


test("durable result lookups are signed and use the read-only endpoint", () => {
  const req = buildSignedWorkerResultRequest({
    workerUrl: "https://worker.example.dev", workerSecret: "secret",
    submissionId: "11111111-1111-4111-8111-111111111111", timestamp: "456"
  });
  const body = JSON.stringify({ submissionId: "11111111-1111-4111-8111-111111111111" });
  const expected = createHmac("sha256", "secret").update("456." + body).digest("hex");
  assert.equal(req.url, "https://worker.example.dev/jobs/result");
  assert.equal(req.body, body);
  assert.equal(req.headers["x-pb-signature"], expected);
});
