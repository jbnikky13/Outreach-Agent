import test from "node:test";
import assert from "node:assert/strict";
import { SubmissionLock } from "../src/index";

class MockStorage {
  private values = new Map<string, unknown>();
  async get<T>(key: string): Promise<T | undefined> { return this.values.get(key) as T | undefined; }
  async put(key: string, value: unknown): Promise<void> { this.values.set(key, value); }
  async delete(key: string): Promise<boolean> { return this.values.delete(key); }
  async transaction<T>(callback: (txn: { get<T>(key: string): Promise<T | undefined>; put(key: string, value: unknown): Promise<void> }) => Promise<T>): Promise<T> {
    return callback({ get: <U>(key: string) => this.get<U>(key), put: (key: string, value: unknown) => this.put(key, value) });
  }
}

const submissionId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const draftSha256 = "a".repeat(64);

test("Durable Object preserves a paused browser session and exposes waiting_human to recovery", async () => {
  const storage = new MockStorage();
  const lock = new SubmissionLock({ storage } as unknown as DurableObjectState, {} as never);

  const claim = await lock.fetch(new Request("https://lock/claim?submissionId=" + submissionId, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ submissionId })
  }));
  assert.equal(claim.status, 200);

  const saved = await lock.fetch(new Request("https://lock/session?submissionId=" + submissionId, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ submissionId, sessionId: "browser-session-1", phase: "before_submit", workspaceId, draftSha256 })
  }));
  assert.equal(saved.status, 200);

  const session = await lock.fetch(new Request("https://lock/session?submissionId=" + submissionId));
  assert.equal(session.status, 200);
  const sessionBody = await session.json() as { sessionId: string; phase: string; workspaceId: string; draftSha256: string; updatedAt: number };
  assert.equal(sessionBody.sessionId, "browser-session-1");
  assert.equal(sessionBody.phase, "before_submit");
  assert.equal(sessionBody.workspaceId, workspaceId);
  assert.equal(sessionBody.draftSha256, draftSha256);
  assert.ok(sessionBody.updatedAt > 0);

  const recovery = await lock.fetch(new Request("https://lock/result?submissionId=" + submissionId));
  assert.equal(recovery.status, 200);
  assert.equal((await recovery.json() as { state: string }).state, "waiting_human");

  const cleared = await lock.fetch(new Request("https://lock/clear-session?submissionId=" + submissionId, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ submissionId })
  }));
  assert.equal(cleared.status, 200);
  const afterClear = await lock.fetch(new Request("https://lock/result?submissionId=" + submissionId));
  assert.equal((await afterClear.json() as { state: string }).state, "indeterminate");
});
