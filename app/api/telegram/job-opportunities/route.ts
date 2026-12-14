import { NextResponse } from "next/server";
import { requireWorkspaceAccess } from "../../../../lib/server/workspace-auth";
import { normalizeArbeitnow, normalizeRemotive, opportunityDedupeKey, scoreJob } from "../../../../lib/server/job-discovery";

export const runtime = "nodejs";

async function providerPayload(supabase: any, providerKey: string, url: string): Promise<{ payload: unknown; cached: boolean }> {
  const { data: cached } = await supabase.from("job_source_cache").select("payload,fetched_at").eq("provider_key", providerKey).maybeSingle();
  if (cached?.payload && Date.now() - new Date(cached.fetched_at).getTime() < 6 * 60 * 60 * 1000) {
    return { payload: cached.payload, cached: true };
  }
  const response = await fetch(url, {
    headers: { Accept: "application/json", "User-Agent": "ProjectBezosJobResearch/1.0" },
    signal: AbortSignal.timeout(18000),
    cache: "no-store"
  });
  if (!response.ok) throw new Error(providerKey + " feed returned HTTP " + response.status);
  const payload = await response.json();
  await supabase.from("job_source_cache").upsert({
    provider_key: providerKey, payload, fetched_at: new Date().toISOString()
  }, { onConflict: "provider_key" });
  return { payload, cached: false };
}

export async function GET(request: Request) {
  const access = await requireWorkspaceAccess(request);
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });
  const url = new URL(request.url);
  const status = url.searchParams.get("status");
  let query = access.context.supabase.from("job_opportunities")
    .select("id,source_name,title,company_name,location,remote,employment_type,industry,salary_text,description,source_url,application_url,published_at,fetched_at,verification_status,match_score,match_reasons,match_status")
    .eq("workspace_id", access.context.workspaceId)
    .order("match_score", { ascending: false }).order("fetched_at", { ascending: false }).limit(100);
  if (status === "matched" || status === "review" || status === "excluded") query = query.eq("match_status", status);
  const { data, error } = await query;
  if (error) return NextResponse.json({ error: "Could not load job opportunities." }, { status: 500 });
  return NextResponse.json({ opportunities: data ?? [] }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  const access = await requireWorkspaceAccess(request, ["owner", "admin", "member"]);
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });
  const { supabase, workspaceId, user } = access.context;
  try {
    const [{ data: candidate }, { data: preferences }] = await Promise.all([
      supabase.from("candidate_profiles").select("*").eq("workspace_id", workspaceId).maybeSingle(),
      supabase.from("job_preferences").select("*").eq("workspace_id", workspaceId).maybeSingle()
    ]);
    if (!candidate?.full_name || !candidate?.email) {
      return NextResponse.json({ error: "Complete and save your candidate profile first." }, { status: 409 });
    }
    if (!preferences || !(preferences.target_titles ?? []).length) {
      return NextResponse.json({ error: "Add at least one target job title to your job preferences first." }, { status: 409 });
    }

    const preferred = Array.isArray(preferences.preferred_sources)
      ? preferences.preferred_sources.map((value: string) => value.trim().toLowerCase()).filter(Boolean) : [];
    // Older profiles defaulted to "company career pages", which is a source
    // category rather than a provider supported by this free-feed workflow.
    // Treat generic/legacy source choices as both enabled public feeds so a
    // previously saved profile never disables every provider by accident.
    const useBothFeeds = !preferred.length || preferred.some((value: string) =>
      ["company career pages", "career pages", "company websites", "all", "all sources", "job boards"].includes(value)
    );
    const useRemotive = useBothFeeds || preferred.some((value: string) => value.includes("remotive"));
    const useArbeitnow = useBothFeeds || preferred.some((value: string) => value.includes("arbeitnow"));
    const providerSpecs = [
      ...(useRemotive ? [{ key: "remotive", url: "https://remotive.com/api/remote-jobs?limit=500", name: "Remotive", normalize: normalizeRemotive }] : []),
      ...(useArbeitnow ? [{ key: "arbeitnow", url: "https://www.arbeitnow.com/api/job-board-api?page=1", name: "Arbeitnow", normalize: normalizeArbeitnow }] : [])
    ];
    if (!providerSpecs.length) return NextResponse.json({ error: "Your preferred job sources do not match an enabled free source. Add Remotive or Arbeitnow, or clear the preferred-sources field." }, { status: 409 });
    const results = await Promise.all(providerSpecs.map(spec => providerPayload(supabase, spec.key, spec.url).then(value => ({ status: "fulfilled" as const, value, spec })).catch(reason => ({ status: "rejected" as const, reason, spec }))));
    const normalizedBySource = results.map(result => ({
      result,
      jobs: result.status === "fulfilled" ? result.spec.normalize(result.value.payload) : []
    }));
    const jobs = normalizedBySource.flatMap(item => item.jobs);
    const sourceErrors = normalizedBySource.flatMap(item =>
      item.result.status === "rejected"
        ? [item.result.spec.name + ": " + (item.result.reason instanceof Error ? item.result.reason.message : "temporarily unavailable")]
        : item.jobs.length === 0
          ? [item.result.spec.name + ": no parseable active listings returned; existing records were left unchanged"]
          : []
    );
    if (!jobs.length) {
      return NextResponse.json({ error: "No job feeds are available right now.", sourceErrors }, { status: 503 });
    }

    const rows = jobs.map(job => {
      const match = scoreJob(job, candidate, preferences);
      return {
        workspace_id: workspaceId, source_key: job.sourceKey, source_name: job.sourceName,
        source_job_id: job.sourceJobId, title: job.title, company_name: job.companyName,
        location: job.location || null, remote: job.remote, employment_type: job.employmentType || null,
        industry: job.industry || null, salary_text: job.salaryText || null, description: job.description,
        source_url: job.sourceUrl, application_url: job.applicationUrl, published_at: job.publishedAt,
        fetched_at: new Date().toISOString(), provider_active: true, verification_status: "provider_active",
        match_score: match.score, match_reasons: match.reasons, match_status: match.status,
        dedupe_key: opportunityDedupeKey(job), raw_data: job.raw, created_by: user.id,
        updated_at: new Date().toISOString()
      };
    });
    // Expire listings omitted from a successfully parsed provider snapshot before reactivating current rows.
    for (const item of normalizedBySource) {
      if (item.result.status !== "fulfilled" || item.jobs.length === 0) continue;
      await supabase.from("job_opportunities").update({
        provider_active: false, verification_status: "expired", updated_at: new Date().toISOString()
      }).eq("workspace_id", workspaceId).eq("source_key", item.result.spec.key);
    }
    const { data: saved, error } = await supabase.from("job_opportunities")
      .upsert(rows, { onConflict: "workspace_id,dedupe_key" })
      .select("id,source_name,title,company_name,match_score,match_status,verification_status");
    if (error) {
      console.error("Project Bezos job discovery save failed", error);
      return NextResponse.json({ error: "Job listings were fetched but could not be saved." }, { status: 500 });
    }
    await supabase.from("audit_logs").insert({
      workspace_id: workspaceId, actor_id: user.id, event_type: "project_bezos.jobs.discovered",
      entity_type: "job_opportunity", entity_id: null,
      metadata: { count: saved?.length ?? rows.length, sources: ["Remotive", "Arbeitnow"], source_errors: sourceErrors }
    });
    return NextResponse.json({
      count: saved?.length ?? rows.length,
      matched: rows.filter(row => row.match_status === "matched").length,
      review: rows.filter(row => row.match_status === "review").length,
      excluded: rows.filter(row => row.match_status === "excluded").length,
      sourceErrors,
      opportunities: saved ?? []
    });
  } catch (error) {
    console.error("Project Bezos job discovery failed", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Job discovery failed." }, { status: 500 });
  }
}
