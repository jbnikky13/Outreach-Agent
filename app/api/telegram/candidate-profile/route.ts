import { NextResponse } from "next/server";
import { requireWorkspaceAccess } from "../../../../lib/server/workspace-auth";

export const runtime = "nodejs";

const ARRAY_FIELDS = ["skills", "certifications", "targetTitles", "industries", "preferredLocations", "workModes", "employmentTypes", "excludeKeywords", "preferredSources"] as const;

function cleanText(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function cleanList(value: unknown, maxItems = 40): string[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, maxItems).map((item) => cleanText(item, 160)).filter(Boolean);
}

function cleanEntries(value: unknown, maxItems: number): Record<string, string | string[]>[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, maxItems).map((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return {};
    const source = entry as Record<string, unknown>;
    const cleaned: Record<string, string | string[]> = {};
    for (const [rawKey, item] of Object.entries(source).slice(0, 12)) {
      const key = rawKey.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40);
      if (!key) continue;
      if (typeof item === "string") {
        const value = item.trim().slice(0, 1000);
        if (value) cleaned[key] = value;
      } else if (Array.isArray(item)) {
        const values = item.slice(0, 10)
          .filter((part): part is string => typeof part === "string")
          .map((part) => part.trim().slice(0, 500))
          .filter(Boolean);
        if (values.length) cleaned[key] = values;
      }
    }
    return cleaned;
  }).filter((entry) => Object.keys(entry).length > 0);
}

function isHttpUrl(value: string): boolean {
  if (!value) return true;
  try { return new URL(value).protocol === "https:"; } catch { return false; }
}

export async function GET(request: Request) {
  const access = await requireWorkspaceAccess(request);
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });
  const { supabase, workspaceId } = access.context;
  const [candidate, preferences] = await Promise.all([
    supabase.from("candidate_profiles").select("*").eq("workspace_id", workspaceId).maybeSingle(),
    supabase.from("job_preferences").select("*").eq("workspace_id", workspaceId).maybeSingle()
  ]);
  if (candidate.error || preferences.error) {
    console.error("candidate profile load failed", candidate.error ?? preferences.error);
    return NextResponse.json({ error: "Could not load candidate information." }, { status: 500 });
  }
  return NextResponse.json({ candidate: candidate.data, preferences: preferences.data }, {
    headers: { "Cache-Control": "no-store" }
  });
}

export async function PUT(request: Request) {
  const access = await requireWorkspaceAccess(request, ["owner", "admin", "member"]);
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });
  try {
    const body = await request.json();
    const c = body?.candidate ?? {};
    const p = body?.preferences ?? {};
    if (!c || typeof c !== "object" || !p || typeof p !== "object") {
      return NextResponse.json({ error: "Candidate and preference details must be objects." }, { status: 400 });
    }

    const candidate = {
      full_name: cleanText(c.fullName, 160),
      professional_title: cleanText(c.professionalTitle, 200),
      email: cleanText(c.email, 320).toLowerCase(),
      phone: cleanText(c.phone, 80),
      location: cleanText(c.location, 200),
      professional_summary: cleanText(c.professionalSummary, 5000),
      skills: cleanList(c.skills),
      work_history: cleanEntries(c.workHistory, 30),
      education: cleanEntries(c.education, 20),
      certifications: cleanList(c.certifications),
      portfolio_url: cleanText(c.portfolioUrl, 500),
      linkedin_url: cleanText(c.linkedinUrl, 500),
      github_url: cleanText(c.githubUrl, 500),
      work_authorization: cleanText(c.workAuthorization, 500)
    };
    if (![candidate.portfolio_url, candidate.linkedin_url, candidate.github_url].every(isHttpUrl)) {
      return NextResponse.json({ error: "Portfolio and professional profile links must use HTTPS." }, { status: 400 });
    }

    const salary = p.salaryMin === "" || p.salaryMin === null || p.salaryMin === undefined
      ? null : Number(p.salaryMin);
    if (salary !== null && (!Number.isFinite(salary) || salary < 0)) {
      return NextResponse.json({ error: "Minimum salary must be a non-negative number." }, { status: 400 });
    }
    const currency = cleanText(p.salaryCurrency || "USD", 3).toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) {
      return NextResponse.json({ error: "Salary currency must be a three-letter currency code." }, { status: 400 });
    }
    const preferences = {
      target_titles: cleanList(p.targetTitles),
      industries: cleanList(p.industries),
      preferred_locations: cleanList(p.preferredLocations),
      work_modes: cleanList(p.workModes, 10),
      employment_types: cleanList(p.employmentTypes, 10),
      salary_min: salary,
      salary_currency: currency,
      remote_only: p.remoteOnly === true,
      sponsorship_required: p.sponsorshipRequired === true,
      exclude_keywords: cleanList(p.excludeKeywords),
      preferred_sources: cleanList(p.preferredSources),
      notes: cleanText(p.notes, 3000)
    };

    const { supabase, user, workspaceId } = access.context;
    const [candidateResult, preferenceResult] = await Promise.all([
      supabase.from("candidate_profiles").upsert({
        ...candidate, workspace_id: workspaceId, created_by: user.id, updated_at: new Date().toISOString()
      }, { onConflict: "workspace_id" }).select("*").single(),
      supabase.from("job_preferences").upsert({
        ...preferences, workspace_id: workspaceId, created_by: user.id, updated_at: new Date().toISOString()
      }, { onConflict: "workspace_id" }).select("*").single()
    ]);
    if (candidateResult.error || preferenceResult.error) {
      console.error("candidate profile save failed", candidateResult.error ?? preferenceResult.error);
      return NextResponse.json({ error: "Could not save candidate information." }, { status: 500 });
    }
    await supabase.from("audit_logs").insert({
      workspace_id: workspaceId, actor_id: user.id, event_type: "project_bezos.candidate_profile.updated",
      entity_type: "candidate_profile", entity_id: candidateResult.data.id,
      metadata: { preference_id: preferenceResult.data.id }
    });
    return NextResponse.json({ candidate: candidateResult.data, preferences: preferenceResult.data });
  } catch (error) {
    console.error("candidate profile save failed", error);
    return NextResponse.json({ error: "Could not save candidate information." }, { status: 500 });
  }
}
