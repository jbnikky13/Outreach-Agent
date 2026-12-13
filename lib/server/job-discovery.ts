import { createHash } from "node:crypto";

export type NormalizedJob = {
  sourceKey: "remotive" | "arbeitnow";
  sourceName: string;
  sourceJobId: string;
  title: string;
  companyName: string;
  location: string;
  remote: boolean;
  employmentType: string;
  industry: string;
  salaryText: string;
  description: string;
  sourceUrl: string;
  applicationUrl: string;
  publishedAt: string | null;
  raw: Record<string, unknown>;
};

export type MatchResult = { score: number; status: "matched" | "review" | "excluded"; reasons: string[] };

function text(value: unknown, max = 6000): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

function htmlText(value: unknown): string {
  return text(value)
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;|&#34;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 12000);
}

function safeHttps(value: unknown, allowedHosts: string[]): string {
  if (typeof value !== "string") return "";
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || !allowedHosts.some(host => url.hostname === host || url.hostname.endsWith("." + host))) return "";
    return url.toString();
  } catch { return ""; }
}

function parseDate(value: unknown): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const date = typeof value === "number" ? new Date(value > 10_000_000_000 ? value : value * 1000) : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function normalizeRemotive(payload: unknown): NormalizedJob[] {
  const jobs = (payload as any)?.jobs;
  if (!Array.isArray(jobs)) return [];
  return jobs.slice(0, 500).flatMap((job: any) => {
    const url = safeHttps(job?.url, ["remotive.com"]);
    const id = job?.id == null ? "" : String(job.id);
    if (!url || !id || !text(job?.title) || !text(job?.company_name)) return [];
    return [{
      sourceKey: "remotive" as const, sourceName: "Remotive", sourceJobId: id,
      title: text(job.title, 300), companyName: text(job.company_name, 240),
      location: text(job.candidate_required_location || "Remote / location restrictions not specified", 300),
      remote: true, employmentType: text(job.job_type, 100), industry: text(job.category, 160),
      salaryText: text(job.salary, 200), description: htmlText(job.description),
      sourceUrl: url, applicationUrl: url, publishedAt: parseDate(job.publication_date),
      raw: { id, tags: Array.isArray(job.tags) ? job.tags.slice(0, 30) : [], category: text(job.category, 160) }
    }];
  });
}

export function normalizeArbeitnow(payload: unknown): NormalizedJob[] {
  const jobs = (payload as any)?.data;
  if (!Array.isArray(jobs)) return [];
  return jobs.slice(0, 600).flatMap((job: any) => {
    const url = safeHttps(job?.url, ["arbeitnow.com"]);
    const id = text(job?.slug || job?.id, 240);
    if (!url || !id || !text(job?.title) || !text(job?.company_name)) return [];
    const tags = Array.isArray(job.tags) ? job.tags.map((tag: unknown) => text(tag, 80)).filter(Boolean) : [];
    return [{
      sourceKey: "arbeitnow" as const, sourceName: "Arbeitnow", sourceJobId: id,
      title: text(job.title, 300), companyName: text(job.company_name, 240),
      location: text(job.location, 300), remote: job.remote === true,
      employmentType: Array.isArray(job.job_types) ? job.job_types.map((v: unknown) => text(v, 80)).filter(Boolean).join(", ") : "",
      industry: tags.join(", "), salaryText: "", description: htmlText(job.description),
      sourceUrl: url, applicationUrl: url, publishedAt: parseDate(job.created_at),
      raw: { slug: id, tags, remote: job.remote === true }
    }];
  });
}

function words(value: string): Set<string> {
  return new Set(value.toLowerCase().split(/[^a-z0-9+#.]+/).filter(word => word.length > 1));
}

function overlap(needles: string[], haystack: string): string[] {
  const hay = words(haystack);
  return needles.filter(needle => {
    const terms = [...words(needle)];
    return terms.length > 0 && terms.some(term => hay.has(term));
  });
}

export function scoreJob(job: NormalizedJob, candidate: any, preferences: any): MatchResult {
  const reasons: string[] = [];
  const haystack = [job.title, job.companyName, job.location, job.industry, job.description].join(" ");
  const excluded = overlap(Array.isArray(preferences?.exclude_keywords) ? preferences.exclude_keywords : [], haystack);
  if (excluded.length) return { score: 0, status: "excluded", reasons: ["Excluded keyword: " + excluded.slice(0, 5).join(", ")] };
  if (preferences?.remote_only === true && !job.remote) {
    return { score: 0, status: "excluded", reasons: ["Remote-only preference; this listing is not marked remote."] };
  }

  let score = 0;
  const titles = Array.isArray(preferences?.target_titles) ? preferences.target_titles : [];
  const titleHits = overlap(titles, job.title);
  if (titleHits.length) { score += 35; reasons.push("Target role match: " + titleHits.slice(0, 3).join(", ")); }

  const skills = Array.isArray(candidate?.skills) ? candidate.skills : [];
  const skillHits = overlap(skills, job.description + " " + job.title + " " + job.industry);
  if (skillHits.length) {
    score += Math.min(30, skillHits.length * 6);
    reasons.push("Skills mentioned: " + skillHits.slice(0, 5).join(", "));
  }

  const locations = Array.isArray(preferences?.preferred_locations) ? preferences.preferred_locations : [];
  const locationHits = overlap(locations, job.location);
  if (locationHits.length) { score += 20; reasons.push("Location preference match: " + locationHits.slice(0, 3).join(", ")); }
  else if (job.remote && /worldwide|anywhere|global|africa|nigeria/i.test(job.location)) {
    score += 18; reasons.push("Remote location appears compatible with broad/global eligibility.");
  } else if (locations.length) {
    score += 3; reasons.push("Location needs manual eligibility verification.");
  }

  const industries = Array.isArray(preferences?.industries) ? preferences.industries : [];
  const industryHits = overlap(industries, job.industry + " " + job.description.slice(0, 1200));
  if (industryHits.length) { score += 10; reasons.push("Industry match: " + industryHits.slice(0, 3).join(", ")); }

  const types = Array.isArray(preferences?.employment_types) ? preferences.employment_types : [];
  const typeHits = overlap(types, job.employmentType);
  if (typeHits.length) { score += 5; reasons.push("Employment type match: " + typeHits.slice(0, 2).join(", ")); }
  else if (types.length && job.employmentType) reasons.push("Employment type needs review.");

  const modes = Array.isArray(preferences?.work_modes) ? preferences.work_modes : [];
  if (modes.length) {
    const remotePreferred = overlap(modes, "remote");
    const hybridPreferred = overlap(modes, "hybrid");
    const onsitePreferred = overlap(modes, "onsite on site office");
    if (job.remote && remotePreferred.length) { score += 5; reasons.push("Remote work mode matches your preference."); }
    else if (!job.remote && onsitePreferred.length) { score += 5; reasons.push("On-site work mode matches your preference."); }
    else if (!job.remote && hybridPreferred.length) { reasons.push("Hybrid eligibility needs manual verification."); }
  }
  if (preferences?.salary_min !== null && preferences?.salary_min !== undefined) {
    reasons.push("Salary floor " + preferences.salary_min + " " + (preferences.salary_currency || "") + " is a preference; listing pay is not reliably comparable, so verify compensation.");
  }
  if (preferences?.sponsorship_required === true) {
    reasons.push("Visa sponsorship is not assumed; verify the employer's policy.");
  }
  if (!job.publishedAt) reasons.push("Publication date not supplied by source.");
  if (!reasons.length) reasons.push("No strong preference match found; review manually.");
  score = Math.max(0, Math.min(100, score));
  return { score, status: score >= 55 ? "matched" : "review", reasons };
}

export function opportunityDedupeKey(job: NormalizedJob): string {
  return createHash("sha256").update(job.sourceKey + "|" + job.sourceJobId + "|" + job.sourceUrl).digest("hex");
}

export function cleanDraftHtml(value: unknown): string {
  return htmlText(value);
}
