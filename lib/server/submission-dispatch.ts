import { createHmac } from "node:crypto";

export function validateWorkerUrl(value: string): URL {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password) throw new Error("Browser worker must use a trusted HTTPS endpoint.");
  return url;
}

// Builds the signed request the Cloudflare worker verifies: HMAC-SHA256 over "timestamp.body".
export function buildSignedWorkerRequest(input: { workerUrl: string; workerSecret: string; job: Record<string, unknown>; timestamp: string }) {
  const origin = validateWorkerUrl(input.workerUrl);
  const body = JSON.stringify(input.job);
  const signature = createHmac("sha256", input.workerSecret).update(input.timestamp + "." + body).digest("hex");
  return {
    url: new URL("/jobs/submit", origin).toString(),
    headers: { "content-type": "application/json", "x-pb-timestamp": input.timestamp, "x-pb-signature": signature },
    body
  };
}

export type WorkerOutcome = { status: "submitted" | "attempted" | "failed" | "manual_required" | "captcha_required"; errorCode?: string; message?: string; evidence?: Record<string, unknown>; liveViewUrl?: string };

// Maps the worker's answer to a stored status. Anything unclear stays "attempted" so it is never retried automatically.
export function interpretWorkerOutcome(httpStatus: number, payload: any): WorkerOutcome {
  if (["submitted", "attempted", "failed", "manual_required", "captcha_required"].includes(payload?.status)) return payload as WorkerOutcome;
  if (httpStatus === 409) return { status: "attempted", errorCode: "DUPLICATE_JOB", message: "The worker already claimed this submission; it was not sent again." };
  return { status: "attempted", errorCode: "WORKER_RESPONSE_UNCLEAR", message: "The browser worker response could not be confirmed." };
}


// Signed, read-only lookup for a result durably stored by the browser worker's Durable Object.
export function buildSignedWorkerResultRequest(input: { workerUrl: string; workerSecret: string; submissionId: string; timestamp: string }) {
  const origin = validateWorkerUrl(input.workerUrl);
  const body = JSON.stringify({ submissionId: input.submissionId });
  const signature = createHmac("sha256", input.workerSecret).update(input.timestamp + "." + body).digest("hex");
  return {
    url: new URL("/jobs/result", origin).toString(),
    headers: { "content-type": "application/json", "x-pb-timestamp": input.timestamp, "x-pb-signature": signature },
    body
  };
}


// Resume the same durable Browser Run session after the workspace owner completes a CAPTCHA.
// The worker verifies this request with the same timestamped HMAC as initial dispatch.
export function buildSignedWorkerResumeRequest(input: { workerUrl: string; workerSecret: string; job: Record<string, unknown>; timestamp: string }) {
  const origin = validateWorkerUrl(input.workerUrl);
  const body = JSON.stringify(input.job);
  const signature = createHmac("sha256", input.workerSecret).update(input.timestamp + "." + body).digest("hex");
  return {
    url: new URL("/jobs/resume", origin).toString(),
    headers: { "content-type": "application/json", "x-pb-timestamp": input.timestamp, "x-pb-signature": signature },
    body
  };
}


// Signed, read-only rendered-browser inspection. It never submits a form.
export function buildSignedWorkerInspectionRequest(input: { workerUrl: string; workerSecret: string; pageUrl: string; timestamp: string }) {
  const origin = validateWorkerUrl(input.workerUrl);
  const body = JSON.stringify({ url: input.pageUrl });
  const signature = createHmac("sha256", input.workerSecret).update(input.timestamp + "." + body).digest("hex");
  return {
    url: new URL("/jobs/inspect", origin).toString(),
    headers: { "content-type": "application/json", "x-pb-timestamp": input.timestamp, "x-pb-signature": signature },
    body
  };
}
