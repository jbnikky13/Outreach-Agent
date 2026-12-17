import { NextResponse } from "next/server";
import { createHash, createHmac } from "node:crypto";

export const runtime = "nodejs";
export const maxDuration = 60;

type WorkerResult = {
  status?: string;
  errorCode?: string;
  cleaned?: boolean;
  evidence?: { type?: string };
};

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(stableJson).join(",") + "]";
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return "{" + Object.keys(record).sort().map(key => JSON.stringify(key) + ":" + stableJson(record[key])).join(",") + "}";
  }
  return JSON.stringify(value) ?? "null";
}

function deploymentUuid(seed: string): string {
  const bytes = createHash("sha256").update(seed).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return hex.slice(0, 8) + "-" + hex.slice(8, 12) + "-" + hex.slice(12, 16) + "-" + hex.slice(16, 20) + "-" + hex.slice(20);
}

async function readResult(response: Response): Promise<WorkerResult> {
  return response.json().catch(() => ({})) as Promise<WorkerResult>;
}

export async function GET() {
  // This route is intentionally unavailable on local and production deployments.
  if (process.env.VERCEL_ENV !== "preview") {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const configuredWorker = process.env.PROJECT_BEZOS_WORKER_URL?.trim();
  const secret = process.env.PROJECT_BEZOS_WORKER_SECRET;
  if (!configuredWorker || !secret) {
    return NextResponse.json({ error: "Preview worker configuration is incomplete." }, { status: 503 });
  }

  let workerOrigin: URL;
  try {
    workerOrigin = new URL(configuredWorker);
  } catch {
    return NextResponse.json({ error: "Preview worker URL is invalid." }, { status: 503 });
  }
  if (workerOrigin.protocol !== "https:" || !workerOrigin.hostname.endsWith(".workers.dev") || workerOrigin.username || workerOrigin.password) {
    return NextResponse.json({ error: "The integration test only permits the configured HTTPS workers.dev endpoint." }, { status: 503 });
  }

  const deployment = process.env.VERCEL_DEPLOYMENT_ID || "preview";
  const submissionId = deploymentUuid("project-bezos-fixture:" + deployment);
  const workspaceId = deploymentUuid("project-bezos-test-workspace:" + deployment);
  const formUrl = new URL("/__test/fixture/" + submissionId, workerOrigin).toString();
  const formActionUrl = new URL("/__test/confirm/" + submissionId, workerOrigin).toString();
  const draftSnapshot = {
    formUrl,
    formActionUrl,
    submissionMode: "direct",
    companyName: "Project Bezos Disposable Fixture",
    proposedValues: {
      test_name: "Project Bezos Integration Test",
      test_email: "fixture@example.invalid",
      test_message: "Synthetic integration test only. Do not contact a real company."
    },
    fieldHints: [
      { name: "test_name", type: "text", required: true, valueKey: "test_name" },
      { name: "test_email", type: "email", required: true, valueKey: "test_email" },
      { name: "test_message", type: "textarea", required: true, valueKey: "test_message" }
    ]
  };
  const draftSha256 = createHash("sha256").update(stableJson(draftSnapshot)).digest("hex");
  const job = { submissionId, workspaceId, formUrl, formActionUrl, draftSha256, draftSnapshot, issuedAt: Date.now() };
  const body = JSON.stringify(job);
  const timestamp = String(Date.now());
  const signature = createHmac("sha256", secret).update(timestamp + "." + body).digest("hex");
  const endpoint = new URL("/jobs/submit", workerOrigin).toString();

  let invalidSignatureAccepted = false;
  let signatureAccepted = false;
  let formConfirmed = false;
  let duplicateBlocked = false;
  let fixtureCleaned = false;
  let fixtureCleanupHttpStatus: number | null = null;
  let workerStatus: number | null = null;
  let workerError: string | null = null;

  try {
    const invalid = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json", "x-pb-timestamp": timestamp, "x-pb-signature": "0".repeat(64) },
      body,
      signal: AbortSignal.timeout(15_000)
    });
    invalidSignatureAccepted = invalid.status === 401;
    if (!invalidSignatureAccepted) workerError = `Invalid-signature request returned HTTP ${invalid.status}; expected 401.`;

    const valid = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json", "x-pb-timestamp": timestamp, "x-pb-signature": signature },
      body,
      signal: AbortSignal.timeout(50_000)
    });
    workerStatus = valid.status;
    const validResult = await readResult(valid);
    signatureAccepted = valid.status === 200 && validResult.status === "submitted";
    formConfirmed = valid.status === 200 && validResult.status === "submitted" && validResult.evidence?.type === "confirmation_text";

    const duplicate = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json", "x-pb-timestamp": timestamp, "x-pb-signature": signature },
      body,
      signal: AbortSignal.timeout(15_000)
    });
    const duplicateResult = await readResult(duplicate);
    duplicateBlocked = duplicate.status === 409 && duplicateResult.errorCode === "DUPLICATE_JOB";
    if (!duplicateBlocked && !workerError) workerError = `Duplicate request returned HTTP ${duplicate.status} with ${duplicateResult.errorCode || "no duplicate error code"}; expected HTTP 409 / DUPLICATE_JOB.`;
    if (!formConfirmed && !workerError) workerError = validResult.errorCode || validResult.status || `Valid-signature request returned HTTP ${valid.status}; expected confirmed submission.`;
  } catch (error) {
    workerError = error instanceof Error ? error.message.slice(0, 200) : "Worker integration request failed.";
  } finally {
    try {
      const cleanup = await fetch(formUrl, { method: "DELETE", signal: AbortSignal.timeout(10_000) });
      fixtureCleanupHttpStatus = cleanup.status;
      const cleanupResult = await readResult(cleanup);
      fixtureCleaned = cleanup.status === 200 && cleanupResult.cleaned === true;
      if (!fixtureCleaned && !workerError) workerError = `Fixture cleanup returned HTTP ${cleanup.status}; expected HTTP 200 with cleaned=true.`;
    } catch {
      fixtureCleaned = false;
    }
  }

  const checks = {
    invalidSignatureRejected: invalidSignatureAccepted,
    validSignatureAccepted: signatureAccepted,
    fixtureConfirmationReceived: formConfirmed,
    duplicateSubmissionBlocked: duplicateBlocked,
    fixtureCleaned
  };
  const passed = Object.values(checks).every(Boolean);
  return NextResponse.json({
    test: "project-bezos-staging-worker-integration",
    environment: "preview",
    passed,
    checks,
    workerHttpStatus: workerStatus,
    fixtureCleanupHttpStatus,
    ...(workerError ? { workerError } : {}),
    note: "Synthetic fixture only. No supplier website or production database was contacted."
  }, { status: passed ? 200 : 502, headers: { "cache-control": "no-store" } });
}
