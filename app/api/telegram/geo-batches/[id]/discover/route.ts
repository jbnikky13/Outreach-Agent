import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { requireWorkspaceAccess } from "../../../../../../lib/server/workspace-auth";
import { inspectContactPage, normalizeWebsite } from "../../../../../../lib/server/project-bezos";
import { searchBusinessesWithFallback } from "../../../../../../lib/server/business-search";

export const runtime = "nodejs";

function errorDetails(error: unknown) {
  if (!(error instanceof Error)) return { message: "Unknown server error." };
  const withCode = error as Error & { code?: unknown; cause?: unknown };
  const code = typeof withCode.code === "string" ? withCode.code : undefined;
  const cause = withCode.cause instanceof Error ? withCode.cause.message.slice(0, 160) : undefined;
  return {
    name: error.name,
    message: error.message.replace(/Bearer\s+\S+/gi, "Bearer [redacted]").slice(0, 500),
    ...(code ? { code } : {}),
    ...(cause ? { cause } : {})
  };
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const requestId = randomUUID();
  let phase = "workspace_authentication";
  let batchId = "";
  let accessContext: Awaited<ReturnType<typeof requireWorkspaceAccess>> extends { ok: true; context: infer T } ? T | null : never = null;

  try {
    const access = await requireWorkspaceAccess(request, ["owner", "admin", "member"]);
    if (!access.ok) return NextResponse.json({ error: access.error, requestId }, { status: access.status });
    accessContext = access.context;

    phase = "validate_batch";
    const { id } = await context.params;
    batchId = id;
    if (!/^[0-9a-f-]{36}$/i.test(id)) {
      return NextResponse.json({ error: "Invalid batch ID.", requestId }, { status: 400 });
    }

    phase = "load_batch";
    const { supabase, user, workspaceId } = access.context;
    const { data: batch, error: batchError } = await supabase
      .from("geo_target_batches").select("*").eq("id", id).eq("workspace_id", workspaceId).maybeSingle();
    if (batchError) throw new Error("Could not load the geographic batch: " + batchError.message);
    if (!batch) return NextResponse.json({ error: "Geographic batch not found.", requestId }, { status: 404 });
    if (batch.status === "researching") {
      return NextResponse.json({ error: "This batch is already being processed.", requestId }, { status: 409 });
    }

    phase = "mark_batch_researching";
    const { error: statusError } = await supabase.from("geo_target_batches")
      .update({ status: "researching", updated_at: new Date().toISOString() })
      .eq("id", id).eq("workspace_id", workspaceId);
    if (statusError) throw new Error("Could not mark the batch as researching: " + statusError.message);

    phase = "provider_search";
    const query = [batch.industry, batch.city, batch.region, batch.country_name, "companies official website"]
      .filter(Boolean).join(" ");
    const search = await searchBusinessesWithFallback(query, batch.sample_limit, batch.country_code);

    phase = "save_business_results";
    const saved = [];
    for (const result of search.results) {
      const website = normalizeWebsite(result.website);
      if (!website) continue;
      const domain = new URL(website).hostname.replace(/^www\./, "").toLowerCase();
      const { data: existing, error: existingError } = await supabase.from("company_research")
        .select("id").eq("workspace_id", workspaceId).eq("normalized_domain", domain).maybeSingle();
      if (existingError) throw new Error("Could not check for an existing business: " + existingError.message);

      const form = await inspectContactPage(website);
      const values = {
        workspace_id: workspaceId,
        company_name: result.name,
        website,
        normalized_domain: domain,
        industry: batch.industry,
        headquarters: [batch.city, batch.region, batch.country_name].filter(Boolean).join(", "),
        description: result.snippet,
        research_query: query,
        source_urls: [result.sourceUrl],
        contact_page_url: form.contactPageUrl,
        contact_channels: { website: true, contact_form: !!form.contactPageUrl },
        research_status: "needs_review",
        geo_target_batch_id: id,
        last_discovered_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
      };

      let companyId: string;
      if (existing?.id) {
        const { data, error } = await supabase.from("company_research").update(values)
          .eq("id", existing.id).eq("workspace_id", workspaceId).select("id").single();
        if (error || !data) throw error ?? new Error("Company update failed.");
        companyId = data.id;
      } else {
        const { data, error } = await supabase.from("company_research")
          .insert({ ...values, created_by: user.id }).select("id").single();
        if (error || !data) throw error ?? new Error("Company insert failed.");
        companyId = data.id;
      }
      saved.push({ id: companyId, name: result.name, website, contactPageUrl: form.contactPageUrl, hasContactForm: !!form.contactPageUrl });
    }

    phase = "finalize_batch";
    const { error: completedError } = await supabase.from("geo_target_batches")
      .update({ status: "completed", updated_at: new Date().toISOString() })
      .eq("id", id).eq("workspace_id", workspaceId);
    if (completedError) throw new Error("Businesses were saved, but the batch status could not be finalized: " + completedError.message);

    const { error: auditError } = await supabase.from("audit_logs").insert({
      workspace_id: workspaceId,
      actor_id: user.id,
      event_type: "geo_target_batch.discovered",
      entity_type: "geo_target_batch",
      entity_id: id,
      metadata: { query, result_count: saved.length, search_provider: search.provider, attempted_providers: search.attemptedProviders, request_id: requestId }
    });
    if (auditError) console.error("[project-bezos-discovery] audit log write failed", { requestId, message: auditError.message });

    console.info("[project-bezos-discovery] completed", { requestId, batchId: id, provider: search.provider, attemptedProviders: search.attemptedProviders, savedCount: saved.length });
    return NextResponse.json({
      requestId,
      batchId: id,
      query,
      results: saved,
      count: saved.length,
      limit: batch.sample_limit,
      searchProvider: search.provider,
      attemptedProviders: search.attemptedProviders
    });
  } catch (error) {
    const details = errorDetails(error);
    console.error("[project-bezos-discovery] failed", { requestId, batchId: batchId || undefined, phase, ...details });
    if (batchId && accessContext) {
      try {
        await accessContext.supabase.from("geo_target_batches")
          .update({ status: "paused", updated_at: new Date().toISOString() })
          .eq("id", batchId).eq("workspace_id", accessContext.workspaceId);
      } catch (statusError) {
        console.error("[project-bezos-discovery] failed to pause batch", { requestId, ...errorDetails(statusError) });
      }
    }
    const detail = details.message || "Unknown server error.";
    return NextResponse.json({
      error: "Business discovery failed during " + phase + ": " + detail,
      phase,
      requestId
    }, { status: 502 });
  }
}
