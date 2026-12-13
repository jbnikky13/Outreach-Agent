import test from "node:test";
import assert from "node:assert/strict";
import { normalizeArbeitnow, normalizeRemotive, opportunityDedupeKey, scoreJob } from "../lib/server/job-discovery";

test("normalizes Remotive remote listings and preserves source attribution", () => {
  const jobs = normalizeRemotive({ jobs: [{
    id: 77, title: "AI Automation Specialist", company_name: "Example Co",
    url: "https://remotive.com/remote-jobs/automation/ai-automation-specialist-77",
    candidate_required_location: "Worldwide", job_type: "full_time",
    publication_date: "2026-12-12T10:00:00Z",
    description: "<p>Build automation workflows with TypeScript and APIs.</p>",
    category: "Software Development", tags: ["AI", "automation"]
  }] });
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].sourceName, "Remotive");
  assert.equal(jobs[0].remote, true);
  assert.match(jobs[0].description, /TypeScript/);
  assert.equal(jobs[0].sourceUrl, jobs[0].applicationUrl);
});

test("rejects unsafe or non-source URLs from provider payloads", () => {
  const remotive = normalizeRemotive({ jobs: [{
    id: 1, title: "Role", company_name: "Company",
    url: "https://example.com/fake", description: "Description"
  }] });
  const arbeitnow = normalizeArbeitnow({ data: [{
    slug: "role", title: "Role", company_name: "Company",
    url: "http://www.arbeitnow.com/jobs/role", description: "Description"
  }] });
  assert.equal(remotive.length, 0);
  assert.equal(arbeitnow.length, 0);
});

test("matches roles and skills while excluding blocked keywords and non-remote roles", () => {
  const job = normalizeArbeitnow({ data: [{
    slug: "automation-specialist", title: "AI Automation Specialist",
    company_name: "Example", url: "https://www.arbeitnow.com/jobs/automation-specialist",
    remote: true, location: "Worldwide", tags: ["Technology"],
    description: "<p>Experience with TypeScript, APIs and workflow automation.</p>",
    created_at: 1797000000
  }] })[0];
  const candidate = { skills: ["TypeScript", "workflow automation"] };
  const preferences = {
    target_titles: ["Automation Specialist"], preferred_locations: ["Nigeria"],
    remote_only: true, industries: ["Technology"], employment_types: ["full time"],
    exclude_keywords: []
  };
  const match = scoreJob(job, candidate, preferences);
  assert.equal(match.status, "matched");
  assert.ok(match.score >= 55);
  assert.ok(match.reasons.some(reason => reason.includes("Target role")));
  assert.ok(match.reasons.some(reason => reason.includes("Skills")));
  const excluded = scoreJob(job, candidate, { ...preferences, exclude_keywords: ["automation"] });
  assert.equal(excluded.status, "excluded");
  const onsite = scoreJob({ ...job, remote: false }, candidate, preferences);
  assert.equal(onsite.status, "excluded");
});

test("dedupe key is stable for a source posting identity", () => {
  const job = normalizeRemotive({ jobs: [{
    id: 123, title: "Role", company_name: "Company",
    url: "https://remotive.com/remote-jobs/role-123", description: "Description"
  }] })[0];
  assert.equal(opportunityDedupeKey(job), opportunityDedupeKey(job));
  assert.equal(opportunityDedupeKey(job).length, 64);
});
