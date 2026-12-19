import test from "node:test";
import assert from "node:assert/strict";
import { claimOnce, classifySubmissionResult, detectManualBarrier, hasPublicDns, isPublicHttpsUrl, isSameOriginHttps, stableJson, validateApprovedJob, verifyDraftFingerprint } from "../src/security";

test("accepts public HTTPS URLs and rejects unsafe targets", () => {
  assert.equal(isPublicHttpsUrl("https://supplier.example/contact"), true);
  assert.equal(isPublicHttpsUrl("http://supplier.example"), false);
  assert.equal(isPublicHttpsUrl("https://127.0.0.1/admin"), false);
  assert.equal(isPublicHttpsUrl("https://169.254.169.254/latest/meta-data"), false);
  assert.equal(isPublicHttpsUrl("https://localhost"), false);
});

test("requires the form action to stay on the verified origin", () => {
  assert.equal(isSameOriginHttps("https://supplier.example/contact", "https://supplier.example/send"), true);
  assert.equal(isSameOriginHttps("https://supplier.example/contact", "https://evil.example/collect"), false);
});

test("CAPTCHA and unsupported fields are routed to manual handling", () => {
  assert.match(detectManualBarrier({ url:"https://supplier.example/contact", bodyText:"Please complete the CAPTCHA", fields:[] }) || "", /CAPTCHA/);
  assert.match(detectManualBarrier({ url:"https://supplier.example/contact", fields:[{type:"file",name:"document"}] }) || "", /interactive control|sensitive field/);
});

test("site-managed hidden fields and optional checkboxes are allowed; required consent controls stay gated", () => {
  assert.equal(detectManualBarrier({ url: "https://supplier.example/contact", fields: [{ type: "hidden", name: "csrf_token" }] }), null);
  assert.equal(detectManualBarrier({ url: "https://supplier.example/contact", fields: [{ type: "checkbox", name: "newsletter_opt_in", required: false }] }), null);
  assert.match(detectManualBarrier({ url: "https://supplier.example/contact", fields: [{ type: "checkbox", name: "privacy_consent", required: true }] }) || "", /interactive control/);
  assert.match(detectManualBarrier({ url: "https://supplier.example/contact", fields: [{ type: "radio", name: "supplier_type", required: true }] }) || "", /interactive control/);
  assert.match(detectManualBarrier({ url: "https://supplier.example/contact", fields: [{ type: "password", name: "password", required: false }] }) || "", /interactive control/);
});

test("only explicit confirmation evidence counts as submitted", () => {
  assert.equal(classifySubmissionResult({ finalUrl:"https://supplier.example/contact", bodyText:"Thanks, your message has been received" }).status, "submitted");
  assert.equal(classifySubmissionResult({ finalUrl:"https://supplier.example/contact", bodyText:"Contact us" }).status, "attempted");
  assert.equal(classifySubmissionResult({ finalUrl:"https://supplier.example/contact", httpStatus:500 }).status, "failed");
});

test("one submission ID can only be claimed once", async () => {
  const map = new Map<string, unknown>();
  const storage = {
    get: async <T>(key:string) => map.get(key) as T | undefined,
    put: async (key:string,value:unknown) => { map.set(key,value); },
    transaction: async <T>(callback:(txn:{get<T>(key:string):Promise<T|undefined>;put(key:string,value:unknown):Promise<void>})=>Promise<T>) => callback({
      get: async <U>(key:string) => map.get(key) as U | undefined,
      put: async (key:string,value:unknown) => { map.set(key,value); }
    })
  };
  assert.equal(await claimOnce(storage,"11111111-1111-4111-8111-111111111111"),true);
  assert.equal(await claimOnce(storage,"11111111-1111-4111-8111-111111111111"),false);
});

test("DNS resolution rejects private and accepts public answers", async () => {
  const publicResolver = async () => new Response(JSON.stringify({Answer:[{type:1,data:"93.184.216.34"}]}),{status:200});
  const privateResolver = async () => new Response(JSON.stringify({Answer:[{type:1,data:"10.0.0.7"}]}),{status:200});
  assert.equal(await hasPublicDns("supplier.example",publicResolver as typeof fetch),true);
  assert.equal(await hasPublicDns("supplier.example",privateResolver as typeof fetch),false);
});

test("approved fingerprint matches only the exact snapshot", async () => {
  const snapshot = {companyName:"Supplier",formUrl:"https://supplier.example/contact",formActionUrl:"https://supplier.example/send",proposedValues:{name:"Test"},fieldHints:[{name:"name",valueKey:"name"}],submissionMode:"direct"};
  const canonical = stableJson(snapshot);
  const digest = await crypto.subtle.digest("SHA-256",new TextEncoder().encode(canonical));
  const hash = [...new Uint8Array(digest)].map(byte=>byte.toString(16).padStart(2,"0")).join("");
  const job = {submissionId:"11111111-1111-4111-8111-111111111111",workspaceId:"22222222-2222-4222-8222-222222222222",formUrl:snapshot.formUrl,formActionUrl:snapshot.formActionUrl,draftSha256:hash,draftSnapshot:snapshot,issuedAt:Date.now()};
  assert.equal(await verifyDraftFingerprint(job),true);
  assert.equal(await verifyDraftFingerprint({...job,draftSnapshot:{...snapshot,proposedValues:{name:"Changed"}}}),false);
});

test("rejects stale, non-direct, or cross-origin approval jobs", () => {
  const base = {
    submissionId:"11111111-1111-4111-8111-111111111111",
    workspaceId:"22222222-2222-4222-8222-222222222222",
    formUrl:"https://supplier.example/contact",
    formActionUrl:"https://supplier.example/send",
    draftSha256:"a".repeat(64),
    draftSnapshot:{ companyName:"Supplier", formUrl:"https://supplier.example/contact", formActionUrl:"https://supplier.example/send", proposedValues:{name:"Test"}, fieldHints:[{name:"name",valueKey:"name"}], submissionMode:"direct" },
    issuedAt:Date.now()
  };
  assert.equal(validateApprovedJob(base),null);
  assert.match(validateApprovedJob({...base,formActionUrl:"https://other.example/send"}) || "",/verified HTTPS origin/);
  assert.match(validateApprovedJob({...base,draftSnapshot:{...base.draftSnapshot,submissionMode:"manual"}}) || "",/not approved/);
  assert.match(validateApprovedJob({...base,issuedAt:Date.now()-120_000}) || "",/expired/);
});

test("stable fingerprint ignores JSONB object key ordering", () => {
  assert.equal(stableJson({z:1,a:{y:2,x:3}}),stableJson({a:{x:3,y:2},z:1}));
});

test("ordinary reCAPTCHA footer text does not pause a normal contact form", () => {
  assert.equal(detectManualBarrier({ url: "https://supplier.example/contact", title: "Contact us", bodyText: "Send us a message. This site is protected by reCAPTCHA and the Google Privacy Policy apply.", fields: [{ type: "text", name: "email" }] }), null);
});

test("real challenge wording still pauses for a human", () => {
  assert.match(detectManualBarrier({ url: "https://supplier.example/contact", bodyText: "Verify you are human to continue", fields: [] }) || "", /CAPTCHA/);
  assert.match(detectManualBarrier({ url: "https://supplier.example/contact", bodyText: "Please solve the captcha to submit", fields: [] }) || "", /CAPTCHA/);
});
